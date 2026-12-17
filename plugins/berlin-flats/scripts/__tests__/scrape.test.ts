import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as scrape from "../scrape.ts";
import { createPacer, detectBlock, fetchPage, USER_AGENT } from "../scrape.ts";

const pluginVersion = JSON.parse(readFileSync(join(import.meta.dir, "../../.claude-plugin/plugin.json"), "utf8")).version as string;

describe("client identity", () => {
  test("identifies itself with the plugin version and never as a browser", () => {
    expect(USER_AGENT).toBe(`berlin-flats/${pluginVersion} (personal flat search)`);
    expect(USER_AGENT).not.toContain("Mozilla");
  });

  test("the reader-proxy tier is gone", () => {
    expect("jinaHeaders" in scrape).toBe(false);
    expect("scrapeUrl" in scrape).toBe(false);
  });
});

describe("detectBlock", () => {
  test("401, 403 and 429 are blocked", () => {
    for (const status of [401, 403, 429]) expect(detectBlock(status, "<html>hello</html>")).toBe("blocked");
  });

  test("a 200 carrying a bot-wall marker is blocked", () => {
    for (const marker of ["Ich bin kein Roboter", "captcha-delivery", "Automated requests are not permitted"]) {
      expect(detectBlock(200, `<html><body>${marker}</body></html>`)).toBe("blocked");
    }
  });

  test("a normal 200 and a plain 500 are not a wall", () => {
    expect(detectBlock(200, "<html>Wohnungen</html>")).toBe("ok");
    expect(detectBlock(500, "oops")).toBe("ok");
  });
});

describe("pacing", () => {
  function fakeClock() {
    let t = 1_000_000;
    return { now: () => t, sleep: async (ms: number) => { t += ms; }, advance: (ms: number) => { t += ms; } };
  }

  test("waits at least 4 seconds between two requests to one host", async () => {
    const c = fakeClock();
    const pacer = createPacer({ now: c.now, sleep: c.sleep });
    const stamps: number[] = [];
    for (let i = 0; i < 3; i++) { await pacer.wait("www.kleinanzeigen.de"); stamps.push(c.now()); }
    expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(4000);
    expect(stamps[2] - stamps[1]).toBeGreaterThanOrEqual(4000);
  });

  test("does not delay a different host, nor a request that is already late", async () => {
    const c = fakeClock();
    const pacer = createPacer({ now: c.now, sleep: c.sleep });
    await pacer.wait("a.example");
    const t0 = c.now();
    await pacer.wait("b.example");
    expect(c.now()).toBe(t0);
    c.advance(10_000);
    const t1 = c.now();
    await pacer.wait("a.example");
    expect(c.now()).toBe(t1);
  });
});

describe("fetchPage", () => {
  const noPacing = { wait: async () => {} };
  const reply = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;

  test("sends the identifying User-Agent and asks for the page it was given, nothing else", async () => {
    const seen: Array<{ url: string; ua: string | null }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, ua: new Headers(init?.headers).get("user-agent") });
      return new Response("<html>" + "x".repeat(600) + "</html>", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await fetchPage("https://www.kleinanzeigen.de/s-wohnung-mieten/berlin/c203l3331", { fetchImpl, pacer: noPacing });
    expect(r.state).toBe("ok");
    expect(r.status).toBe(200);
    expect(seen).toEqual([{ url: "https://www.kleinanzeigen.de/s-wohnung-mieten/berlin/c203l3331", ua: USER_AGENT }]);
  });

  test("a captcha body is blocked, returns no html, and is not retried through another route", async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response("<html>Ich bin kein Roboter</html>", { status: 200 }); }) as unknown as typeof fetch;
    const r = await fetchPage("https://www.kleinanzeigen.de/x", { fetchImpl, pacer: noPacing });
    expect(r.state).toBe("blocked");
    expect(r.html).toBe("");
    expect(calls).toBe(1);
  });

  test("403 is blocked, 500 is an error, a thrown fetch is an error", async () => {
    expect((await fetchPage("https://a.example/", { fetchImpl: reply(403, "no"), pacer: noPacing })).state).toBe("blocked");
    const e500 = await fetchPage("https://a.example/", { fetchImpl: reply(500, "boom"), pacer: noPacing });
    expect(e500.state).toBe("error");
    expect(e500.status).toBe(500);
    const thrown = await fetchPage("https://a.example/", { fetchImpl: (async () => { throw new Error("offline"); }) as unknown as typeof fetch, pacer: noPacing });
    expect(thrown.state).toBe("error");
    expect(thrown.error).toContain("offline");
  });
});
