#!/usr/bin/env bun
// board.ts — local web page to see the flats and triage them.
//
// Usage:
//   bun scripts/board.ts              # serve on http://127.0.0.1:4747 and open the browser
//   bun scripts/board.ts --port 5000
//   bun scripts/board.ts --no-open
//
// Listens on this machine only. The page can read listings, set
// stages and save message drafts. It never sends anything.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getByVerdicts, getDb, getLatestRuns, getListing, recordSent, restoreVerdict, saveDraft, setVerdict, stageOf, type StageSnapshot,
} from "./db.ts";
import { loadConfig } from "./config.ts";
import { berlinDay, byUrgency, isoDate, nextStep, SHORTLIST } from "./next-step.ts";
import { rankListings } from "./queue.ts";
import { ALLOWED_VERDICTS } from "./verdicts.ts";
import type { PluginConfig } from "./types.ts";

const APP = "berlin-flats-board";
// Arbitrary unprivileged port, fixed so the address stays bookmarkable.
const DEFAULT_PORT = 4747;
const PAGE = join(import.meta.dir, "board.html");
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

function snapshot(config: PluginConfig) {
  const ranked = (verdicts: string[]) => rankListings(getByVerdicts(verdicts), config);
  const rows = new Map(getByVerdicts(SHORTLIST).map((l) => [l.id, l]));
  const shortlist = ranked(SHORTLIST).map((flat) => {
    const l = rows.get(flat.id)!;
    return { ...flat, next: nextStep(l, config)!, draft: l.draft ?? null, viewing_at: l.viewing_at ?? null, nudged_at: l.nudged_at ?? null };
  });
  const filtered = getDb().query("SELECT count(*) AS n FROM listings WHERE verdict='filtered'").get() as { n: number };
  return {
    day: berlinDay(new Date()),
    today: shortlist.filter((f) => f.next.is_due).sort(byUrgency),
    open: ranked(["pending", "review"]),
    shortlist,
    snoozed: ranked(["snoozed"]),
    rejected: ranked(["rejected", "block", "dead"]),
    filtered_count: filtered.n,
    runs: getLatestRuns(),
  };
}

export function boardHandler(config: PluginConfig) {
  // What each flat looked like before its last change on this page, for undo.
  const previous = new Map<number, StageSnapshot>();

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // A website that points its own domain at 127.0.0.1 arrives with its own Host: refuse it.
    const host = req.headers.get("host") ?? url.host;
    if (!LOCAL_HOSTS.has(host.replace(/:\d+$/, ""))) return json({ error: "forbidden host" }, 403);

    if (req.method === "GET") {
      if (url.pathname === "/") {
        return new Response(readFileSync(PAGE, "utf8"), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            "referrer-policy": "no-referrer",
          },
        });
      }
      if (url.pathname === "/api/ping") return json({ app: APP });
      if (url.pathname === "/api/listings") return json(snapshot(config));
      return json({ error: "not found" }, 404);
    }

    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
    // Other websites can send simple requests to localhost; a same-origin JSON check stops them.
    const origin = req.headers.get("origin");
    if (origin && origin !== `http://${host}`) return json({ error: "forbidden origin" }, 403);
    if (!req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "expected JSON" }, 415);

    const body = (await req.json().catch(() => null)) as { id?: unknown; verdict?: unknown; reason?: unknown; viewing_at?: unknown; text?: unknown } | null;
    const id = Number(body?.id);
    const current = Number.isInteger(id) ? getListing(id) : null;
    if (!current) return json({ error: "unknown listing" }, 404);

    if (url.pathname === "/api/verdict") {
      const verdict = String(body?.verdict);
      if (!(ALLOWED_VERDICTS as readonly string[]).includes(verdict)) return json({ error: "invalid verdict" }, 400);
      const reason = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim() : null;
      const viewingAt = verdict === "viewing" ? isoDate(body?.viewing_at) : null;
      if (verdict === "viewing" && body?.viewing_at && !viewingAt) return json({ error: "invalid viewing date" }, 400);
      previous.set(id, stageOf(current));
      setVerdict(id, verdict, reason, viewingAt);
      return json({ id, verdict });
    }

    if (url.pathname === "/api/draft" || url.pathname === "/api/sent") {
      try {
        if (url.pathname === "/api/draft") {
          if (typeof body?.text !== "string") return json({ error: "expected text" }, 400);
          saveDraft(id, body.text);
          return json({ id });
        }
        const recorded = recordSent(id);
        previous.set(id, stageOf(current));
        return json({ id, recorded });
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }

    if (url.pathname === "/api/undo") {
      const before = previous.get(id);
      if (!before) return json({ error: "nothing to undo" }, 409);
      restoreVerdict(id, before);
      previous.delete(id);
      return json({ id, verdict: before.verdict });
    }

    return json({ error: "not found" }, 404);
  };
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    Bun.spawn([cmd, url], { stdout: "ignore", stderr: "ignore" });
  } catch {
    console.log(`Open ${url} in your browser.`);
  }
}

async function isBoardRunning(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/ping`, { signal: AbortSignal.timeout(1000) });
    return ((await res.json()) as { app?: string }).app === APP;
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const at = process.argv.indexOf("--port");
  const port = at >= 0 ? Number(process.argv[at + 1]) : DEFAULT_PORT;
  const url = `http://127.0.0.1:${port}`;
  const open = !process.argv.includes("--no-open");

  if (await isBoardRunning(url)) {
    console.log(`Board already running at ${url}`);
    if (open) openBrowser(url);
  } else {
    Bun.serve({ hostname: "127.0.0.1", port, fetch: boardHandler(loadConfig()) });
    console.log(`Board running at ${url} (Ctrl+C to stop)`);
    if (open) openBrowser(url);
  }
}
