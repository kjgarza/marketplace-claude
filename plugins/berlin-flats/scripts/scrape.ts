// scrape.ts — an honest HTTP client. It names itself, paces itself, and stops at a wall.
// No browser User-Agent, no reader proxy, no retry through another route: a refusal is a result.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ScrapeResult } from "./types.ts";

const __dir = dirname(fileURLToPath(import.meta.url));
const pluginVersion = (JSON.parse(readFileSync(join(__dir, "../.claude-plugin/plugin.json"), "utf8")) as { version: string }).version;

export const USER_AGENT = `berlin-flats/${pluginVersion} (personal flat search)`;

/** Minimum gap between two requests to one host (design: Part A pacing). */
export const MIN_GAP_MS = 4000;
const TIMEOUT_MS = 15000;

const BLOCK_STATUSES = new Set([401, 403, 429]);
const BLOCK_MARKERS = ["Ich bin kein Roboter", "captcha-delivery", "Automated requests"];

/** `blocked` on 401/403/429 or a bot-wall marker in the body. Anything else is not a wall. */
export function detectBlock(status: number, body: string): "blocked" | "ok" {
  if (BLOCK_STATUSES.has(status)) return "blocked";
  return BLOCK_MARKERS.some((m) => body.includes(m)) ? "blocked" : "ok";
}

export interface Pacer { wait(host: string): Promise<void> }

export function createPacer(opts: { minGapMs?: number; now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {}): Pacer {
  const gap = opts.minGapMs ?? MIN_GAP_MS;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  const last = new Map<string, number>();
  return {
    async wait(host: string) {
      const prev = last.get(host);
      if (prev !== undefined) {
        const delay = prev + gap - now();
        if (delay > 0) await sleep(delay);
      }
      last.set(host, now());
    },
  };
}

const defaultPacer = createPacer();

export interface FetchOptions { fetchImpl?: typeof fetch; pacer?: Pacer }

export async function fetchPage(url: string, opts: FetchOptions = {}): Promise<ScrapeResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const pacer = opts.pacer ?? defaultPacer;
  const started = Date.now();
  const done = (r: Omit<ScrapeResult, "url" | "ms">): ScrapeResult => ({ ...r, url, ms: Date.now() - started });
  try {
    await pacer.wait(new URL(url).hostname);
    const res = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT, "Accept-Language": "de-DE,de;q=0.9,en;q=0.8", Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.text();
    if (detectBlock(res.status, body) === "blocked") {
      return done({ html: "", tier: 0, state: "blocked", status: res.status, error: `blocked (HTTP ${res.status})` });
    }
    if (!res.ok) return done({ html: "", tier: 0, state: "error", status: res.status, error: `HTTP ${res.status}` });
    return done({ html: body, tier: 1, state: "ok", status: res.status });
  } catch (e) {
    return done({ html: "", tier: 0, state: "error", status: null, error: e instanceof Error ? e.message : String(e) });
  }
}
