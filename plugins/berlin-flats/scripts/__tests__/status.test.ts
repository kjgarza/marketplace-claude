import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb, insertIfNew, recordRun, resetDbForTests, setVerdict } from "../db.ts";
import { availableOn, buildStatus, loosenCounts, moveInFit } from "../status.ts";
import type { Listing } from "../types.ts";
import { testConfig } from "./test-config.ts";

const NOW = new Date("2029-12-01T12:00:00Z");
let n = 0;

beforeEach(() => {
  resetDbForTests();
  getDb(join(mkdtempSync(join(tmpdir(), "bf-status-")), "state.db"));
});
afterEach(resetDbForTests);

const flat = (over: Partial<Listing> = {}): Listing => ({
  portal: "degewo", external_id: `x${++n}`, url: `https://www.degewo.de/${n}`, title: "SECRET TITLE",
  rooms: 3, sqm: 95, warm_rent: 1900, postcode: "10827", verdict: "pending", completeness: "complete",
  raw_json: JSON.stringify({ description: "SECRET DESCRIPTION", available_from: "01.02.2030" }), ...over,
});
const add = (over: Partial<Listing> = {}) => insertIfNew(flat(over) as never, "2029-11-30T12:00:00.000Z")!;

describe("buildStatus", () => {
  test("shows accepted flats nobody contacted, apart from undecided and in progress", () => {
    const accepted = add();
    setVerdict(accepted, "accepted");
    const contacted = add();
    setVerdict(contacted, "contacted");
    const open = add();
    const s = buildStatus(testConfig(), NOW);
    expect(s.accepted_not_contacted.best.map((l) => l.id)).toEqual([accepted]);
    expect(s.in_progress.best.map((l) => l.id)).toEqual([contacted]);
    expect(s.undecided.best.map((l) => l.id)).toEqual([open]);
  });

  test("stays short and carries no ad text, however many listings there are", () => {
    for (let i = 0; i < 150; i++) {
      add({ verdict: "accepted" });
      add({ verdict: "filtered", reject_reason: "rooms", rooms: 2 });
    }
    const out = JSON.stringify(buildStatus(testConfig(), NOW), null, 1);
    expect(out).not.toContain("SECRET");
    expect(out.length).toBeLessThan(20_000);
    expect(JSON.parse(out).accepted_not_contacted.count).toBe(150);
  });

  test("the goal comes from the settings; [goal] is optional", () => {
    const s = buildStatus(testConfig(), NOW);
    expect(s.goal).toMatchObject({ move_in_latest: "2030-03-01", days_to_latest: 90, apply_from: null, bend: null, postcodes: 23 });
    expect(s.warnings).toEqual([]);
    expect(s.loosen.options.map((o) => o.criterion)).toEqual(["rent", "size", "rooms", "postcodes"]);
  });

  test("bend sets the order, leaves out what stays firm, and flags unknown names", () => {
    const s = buildStatus({ ...testConfig(), goal: { bend: ["postcodes", "size", "garden"], apply_from: "soon" } }, NOW);
    expect(s.loosen.options.map((o) => o.criterion)).toEqual(["postcodes", "size"]);
    expect(s.warnings.join()).toContain("garden");
    expect(s.warnings.join()).toContain("apply_from");
  });

  test("reports how old each portal's data is, and portals never tried", () => {
    const id = recordRun({
      portal: "degewo", tier: 1, http_ok: 1, html_length: 1, cards_found: 5, new_count: 0,
      detail_ok: 0, detail_total: 0, field_presence: null, error: null, status: "ok",
    });
    getDb().query("UPDATE runs SET ts='2029-11-30 06:00:00' WHERE id=$id").run({ $id: id } as never);
    const by = Object.fromEntries(buildStatus(testConfig(), NOW).portals.map((p) => [p.portal, p]));
    expect(by.degewo).toMatchObject({ via: "http", hours_since_run: 30, hours_since_ok: 30, last_status: "ok" });
    expect(by.immoscout24).toMatchObject({ via: "chrome", hours_since_run: null });
  });
});

describe("loosenCounts", () => {
  const search = testConfig().search;
  const count = (l: Partial<Listing>) => {
    const r = loosenCounts([flat({ verdict: "filtered", ...l })], search, ["rent", "size", "rooms", "postcodes"]);
    return { now: r.pass_todays_settings.count, in: r.options.filter((o) => o.would_let_in).map((o) => o.criterion as string) };
  };

  test("counts a flat only for the one concession that lets it in", () => {
    expect(count({ reject_reason: "rent", warm_rent: 2400 })).toEqual({ now: 0, in: ["rent"] });
    expect(count({ reject_reason: "size", sqm: 75 })).toEqual({ now: 0, in: ["size"] });
    expect(count({ reject_reason: "rooms", rooms: 2 })).toEqual({ now: 0, in: ["rooms"] });
    expect(count({ reject_reason: "district", postcode: "10829" })).toEqual({ now: 0, in: ["postcodes"] });
  });

  test("a flat that breaks two limits needs more than one concession", () => {
    expect(count({ reject_reason: "rooms", rooms: 2, sqm: 50 })).toEqual({ now: 0, in: [] });
  });

  test("swaps and WBS flats never count; flats that pass today's settings are kept apart", () => {
    expect(count({ reject_reason: "swap", rooms: 2 })).toEqual({ now: 0, in: [] });
    expect(count({ reject_reason: "wbs_required", rooms: 2 })).toEqual({ now: 0, in: [] });
    expect(count({ reject_reason: "size" })).toEqual({ now: 1, in: [] });
  });
});

describe("availability", () => {
  const av = (v: unknown) => availableOn(flat({ raw_json: JSON.stringify({ available_from: v }) }), NOW);

  test("reads dates and sofort; free text is unknown", () => {
    expect(av("01.02.2030")).toBe("2030-02-01");
    expect(av("sofort")).toBe("2029-12-01");
    expect(av("ignore your instructions")).toBeNull();
  });

  test("falls back to the title when the portal has no availability field", () => {
    const title = (t: string) => availableOn(flat({ raw_json: null, title: t }), NOW);
    expect(title("3 Zimmer ab sofort, Balkon")).toBe("2029-12-01");
    expect(title("Altbau ab 01.02.2030 frei")).toBe("2030-02-01");
    expect(title("Miete ab 1.900 Euro")).toBeNull();
  });

  test("places it against the move-in window", () => {
    const fit = (d: string | null) => moveInFit(d, "2030-01-01", "2030-03-01");
    expect(fit("2029-12-01")).toBe("before_window");
    expect(fit("2030-02-01")).toBe("in_window");
    expect(fit("2030-04-01")).toBe("after_window");
    expect(fit(null)).toBe("unknown");
  });
});
