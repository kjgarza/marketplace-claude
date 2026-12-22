import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb, insertIfNew, recordRun, resetDbForTests } from "../db.ts";
import { boardHandler } from "../board.ts";
import { testConfig } from "./test-config.ts";

const BASE = "http://127.0.0.1:4747";
let dir: string;
let handle: (req: Request) => Promise<Response>;
let id: number;

const get = async (path: string) => handle(new Request(BASE + path));
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  handle(new Request(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, ...headers },
    body: JSON.stringify(body),
  }));
const row = () => getDb().query("SELECT verdict, reject_reason, verdict_at FROM listings WHERE id=$id").get({ $id: id });
const listings = async () => (await get("/api/listings")).json() as Promise<any>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "bf-board-"));
  resetDbForTests();
  getDb(join(dir, "state.db"));
  id = insertIfNew({
    portal: "degewo", external_id: "a1", url: "https://example.org/a1", title: "<b>Altbau</b>",
    warm_rent: 1500, sqm: 80, rooms: 3, district: "Mitte", verdict: "pending",
    reject_reason: "near_miss:size", raw_json: JSON.stringify({ description: "Balkon" }),
  }, "2026-12-01 10:00:00")!;
  insertIfNew({ portal: "wbm", external_id: "f1", url: "https://example.org/f1", verdict: "filtered" }, "2026-12-01 10:00:00");
  recordRun({
    portal: "degewo", tier: 1, http_ok: 1, html_length: 1, cards_found: 1, new_count: 1,
    detail_ok: 0, detail_total: 0, field_presence: null, error: null, status: "ok",
  });
  handle = boardHandler(testConfig());
});

afterAll(() => {
  resetDbForTests();
  rmSync(dir, { recursive: true, force: true });
});

describe("board", () => {
  test("serves the page", async () => {
    const res = await get("/");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await res.text()).toContain("Berlin flats");
  });

  test("lists open flats with fit score and group, without filtered ones", async () => {
    const data = await listings();
    expect(data.open).toHaveLength(1);
    expect(data.open[0]).toMatchObject({ id, group: "near_misses", description: "Balkon" });
    expect(data.open[0].fit.score).toBeGreaterThan(0);
    expect(data.filtered_count).toBe(1);
    expect(data.runs).toContainEqual(expect.objectContaining({ portal: "degewo", status: "ok" }));
  });

  test("saves a verdict with its reason and moves the flat", async () => {
    const res = await post("/api/verdict", { id, verdict: "rejected", reason: "too small" });
    expect(res.status).toBe(200);
    expect(row()).toMatchObject({ verdict: "rejected", reject_reason: "too small" });
    const data = await listings();
    expect(data.open).toHaveLength(0);
    expect(data.rejected[0].id).toBe(id);
  });

  test("undo restores verdict, reason and timestamp", async () => {
    expect((await post("/api/undo", { id })).status).toBe(200);
    expect(row()).toEqual({ verdict: "pending", reject_reason: "near_miss:size", verdict_at: null });
    expect((await post("/api/undo", { id })).status).toBe(409);
  });

  test.each([
    ["unknown verdict", { id: 1, verdict: "filtered" }, {}, 400],
    ["unknown id", { id: 999999, verdict: "accepted" }, {}, 404],
    ["foreign origin", { id: 1, verdict: "accepted" }, { origin: "https://evil.example" }, 403],
    ["opaque origin", { id: 1, verdict: "accepted" }, { origin: "null" }, 403],
    ["form content type", { id: 1, verdict: "accepted" }, { "content-type": "text/plain" }, 415],
    ["rebound host", { id: 1, verdict: "accepted" }, { host: "evil.example:4747" }, 403],
  ])("refuses %s", async (_name, body, headers, status) => {
    expect((await post("/api/verdict", body, headers)).status).toBe(status);
    expect(row()).toMatchObject({ verdict: "pending" });
  });
});
