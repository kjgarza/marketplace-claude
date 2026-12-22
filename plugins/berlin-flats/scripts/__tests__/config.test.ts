import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EXAMPLE_CONFIG_PATH, initConfig, loadConfig } from "../config.ts";

describe("loadConfig", () => {
  test("the shipped example loads", () => {
    const cfg = loadConfig(EXAMPLE_CONFIG_PATH);
    expect(cfg.search.max_warm_rent_eur).toBeGreaterThan(0);
    expect(cfg.portals.enabled.length).toBeGreaterThan(0);
    expect(cfg.profile.name.length).toBeGreaterThan(0);
  });

  test("throws clearly for missing config files", () => {
    expect(() => loadConfig("/no/such/config.toml")).toThrow("Run /berlin-flats:init");
  });

  test("reads the settings in the data folder and never falls back to the example", () => {
    const dir = mkdtempSync(join(tmpdir(), "berlin-flats-config-"));
    const before = process.env.BERLIN_FLATS_STATE_DIR;
    process.env.BERLIN_FLATS_STATE_DIR = dir;
    try {
      expect(() => loadConfig()).toThrow(join(dir, "config.toml"));
      expect(initConfig()).toBe("created");
      const mine = readFileSync(join(dir, "config.toml"), "utf8").replace("Alex Example", "Mine");
      writeFileSync(join(dir, "config.toml"), mine);
      expect(initConfig()).toBe("exists");
      expect(loadConfig().profile.name).toBe("Mine");
    } finally {
      if (before === undefined) delete process.env.BERLIN_FLATS_STATE_DIR;
      else process.env.BERLIN_FLATS_STATE_DIR = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("throws clearly for malformed TOML", () => {
    const dir = mkdtempSync(join(tmpdir(), "berlin-flats-config-"));
    try {
      const bad = join(dir, "bad.toml");
      writeFileSync(bad, "[search\nmax_warm_rent_eur = 1");
      expect(() => loadConfig(bad)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
