import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boardHandler } from "../board.ts";
import { draftTodo } from "../contact.ts";
import { getDb, getListing, insertIfNew, recordSent, resetDbForTests, saveDraft, setVerdict } from "../db.ts";
import { byUrgency, needsDraft, nextStep } from "../next-step.ts";
import { buildStatus } from "../status.ts";
import type { Listing, PluginConfig } from "../types.ts";
import { testConfig } from "./test-config.ts";

const NOW = new Date("2029-12-10T12:00:00Z");
const cfg = (apply_from?: string): PluginConfig => ({ ...testConfig(), goal: apply_from ? { apply_from } : undefined });
const at = (over: Partial<Listing>): Listing => ({ portal: "degewo", url: "https://www.degewo.de/1", ...over });
const step = (over: Partial<Listing>, c = cfg()) => {
  const s = nextStep(at(over), c, NOW);
  return s && [s.action, s.due, s.is_due];
};

describe("nextStep", () => {
  test.each([
    ["accepted yesterday", { verdict: "accepted", verdict_at: "2029-12-09 10:00:00" }, ["contact_or_drop", "2029-12-11", false]],
    ["accepted two days ago", { verdict: "accepted", verdict_at: "2029-12-08 10:00:00" }, ["contact_or_drop", "2029-12-10", true]],
    ["contacted four days ago", { verdict: "contacted", verdict_at: "2029-12-06 10:00:00" }, ["nudge", "2029-12-10", true]],
    ["nudged once: no second nudge", { verdict: "contacted", verdict_at: "2029-12-01 10:00:00", nudged_at: "2029-12-05 10:00:00" }, ["close_no_reply", "2029-12-09", true]],
    ["viewing without a date", { verdict: "viewing", verdict_at: "2029-12-10 10:00:00" }, ["set_viewing_date", "2029-12-10", true]],
    ["viewing still ahead", { verdict: "viewing", viewing_at: "2029-12-12" }, ["apply_or_drop", "2029-12-13", false]],
    ["applied and asked", { verdict: "applied", verdict_at: "2029-11-20 10:00:00", nudged_at: "2029-12-08 10:00:00" }, ["ask_status", "2029-12-15", false]],
    ["offer", { verdict: "offer", verdict_at: "2029-12-10 10:00:00" }, ["answer_offer", "2029-12-10", true]],
  ])("%s", (_name, listing, expected) => {
    expect(step(listing)).toEqual(expected as never);
  });

  test("flats outside the shortlist have no step", () => {
    for (const verdict of ["pending", "snoozed", "rejected", "dead", "filtered"]) expect(step({ verdict })).toBeNull();
  });

  test("contacting waits for apply_from, but never becomes earlier", () => {
    const l = { verdict: "accepted", verdict_at: "2029-12-01 10:00:00" };
    expect(step(l, cfg("2030-02-01"))).toEqual(["contact_or_drop", "2030-02-01", false]);
    expect(step(l, cfg("2029-11-01"))).toEqual(["contact_or_drop", "2029-12-03", true]);
  });

  test("days are Berlin days: 23:30 UTC is already tomorrow", () => {
    expect(step({ verdict: "accepted", verdict_at: "2029-12-07 23:30:00" })).toEqual(["contact_or_drop", "2029-12-10", true]);
  });

  test("closest to a lease comes first, then longest overdue", () => {
    const rows = [
      at({ id: 1, verdict: "accepted", verdict_at: "2029-12-01 10:00:00" }), at({ id: 2, verdict: "contacted", verdict_at: "2029-12-05 10:00:00" }),
      at({ id: 3, verdict: "offer" }), at({ id: 4, verdict: "contacted", verdict_at: "2029-12-02 10:00:00" }),
    ].map((l) => ({ id: l.id, verdict: l.verdict, next: nextStep(l, cfg(), NOW)! }));
    expect(rows.sort(byUrgency).map((r) => r.id)).toEqual([3, 4, 2, 1]);
  });
});

describe("needsDraft", () => {
  test("a flat accepted today gets its message right away; one parked until apply_from does not", () => {
    const l = at({ verdict: "accepted", verdict_at: "2029-12-10 10:00:00" });
    expect(needsDraft(l, cfg(), NOW)?.message).toBe("inquiry");
    expect(needsDraft(l, cfg("2030-02-01"), NOW)).toBeNull();
    expect(needsDraft({ ...l, draft: "Hallo" }, cfg(), NOW)).toBeNull();
  });
});

describe("with a database", () => {
  let id: number;
  beforeEach(() => {
    resetDbForTests();
    getDb(join(mkdtempSync(join(tmpdir(), "bf-contact-")), "state.db"));
    id = insertIfNew({ portal: "degewo", external_id: "a1", url: "https://www.degewo.de/a1", title: "Altbau", warm_rent: 1800, sqm: 95, rooms: 3, verdict: "pending" }, "2029-12-01T10:00:00.000Z")!;
    setVerdict(id, "accepted");
  });
  afterEach(resetDbForTests);

  test("first message moves the flat to contacted, the second is a nudge that keeps the clock", () => {
    saveDraft(id, "  Guten Tag  ");
    expect(getListing(id)!.draft).toBe("Guten Tag");
    expect(recordSent(id)).toBe("contacted");
    expect(getListing(id)).toMatchObject({ verdict: "contacted", draft: null, nudged_at: null });
    const since = getListing(id)!.verdict_at;
    expect(recordSent(id)).toBe("nudged");
    expect(getListing(id)).toMatchObject({ verdict: "contacted", verdict_at: since });
    expect(getListing(id)!.nudged_at).toBeTruthy();
  });

  test("a new stage drops the old draft and nudge", () => {
    recordSent(id);
    recordSent(id);
    saveDraft(id, "old");
    setVerdict(id, "viewing", null, "2029-12-20");
    expect(getListing(id)).toMatchObject({ verdict: "viewing", viewing_at: "2029-12-20", nudged_at: null, draft: null });
    expect(() => recordSent(id)).toThrow("viewing");
  });

  test("todo lists what needs a message and leaves out drafted flats", () => {
    expect(draftTodo(cfg(), new Date())).toEqual({ count: 1, todo: [{ id, verdict: "accepted", mode: "inquiry", since: null }] });
    saveDraft(id, "Guten Tag");
    expect(draftTodo(cfg(), new Date()).count).toBe(0);
  });

  test("status and the board's Today tab name the same flats", async () => {
    getDb().query("UPDATE listings SET verdict_at='2020-01-01 10:00:00'").run();
    const res = await boardHandler(cfg())(new Request("http://127.0.0.1:4747/api/listings"));
    const board = (await res.json()) as { today: Array<{ id: number }>; shortlist: unknown[] };
    const { due } = buildStatus(cfg());
    expect(board.today.map((f) => f.id)).toEqual([id]);
    expect(due).toMatchObject({ count: 1, first: [{ id, action: "contact_or_drop", needs_message: true, has_draft: false }] });
  });

  test("the board saves a draft, records it as sent, and undo brings both back", async () => {
    const handle = boardHandler(cfg());
    const post = (path: string, body: unknown) => handle(new Request("http://127.0.0.1:4747" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    expect((await post("/api/draft", { id, text: "Guten Tag" })).status).toBe(200);
    expect(await (await post("/api/sent", { id })).json()).toEqual({ id, recorded: "contacted" });
    expect((await post("/api/undo", { id })).status).toBe(200);
    expect(getListing(id)).toMatchObject({ verdict: "accepted", draft: "Guten Tag" });
    expect((await post("/api/verdict", { id, verdict: "viewing", viewing_at: "tomorrow" })).status).toBe(400);
    expect((await post("/api/verdict", { id, verdict: "viewing", viewing_at: "2029-12-20" })).status).toBe(200);
    expect(getListing(id)!.viewing_at).toBe("2029-12-20");
    expect((await post("/api/sent", { id })).status).toBe(400);
    expect((await post("/api/draft", { id, text: "x".repeat(5001) })).status).toBe(400);
  });
});
