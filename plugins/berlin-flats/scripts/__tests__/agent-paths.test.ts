import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Regression for #64: agents named their skills/config by cwd-relative path, so
// from any other working directory the files were not found and the agent ran
// without them. Every file an agent needs must be addressed through the plugin
// root, and a missing file must be an explicit failure.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const AGENTS: Record<string, string[]> = {
  "agents/scam-judge.md": ["skills/scam-patterns/SKILL.md", "skills/berlin-context/SKILL.md"],
  "agents/scribe.md": ["skills/message-tone/SKILL.md", "skills/berlin-context/SKILL.md"],
  "agents/flat-hunter.md": ["agents/scam-judge.md", "commands/hunt-browser.md"],
  "agents/flat-owner.md": [],
  "agents/scout-recon.md": ["references/recon-checklist.md", "references/portal-profile-schema.md"],
};

describe("agent file references (#64)", () => {
  for (const [agent, files] of Object.entries(AGENTS)) {
    const body = read(agent);

    test(`${agent}: required files exist in the plugin`, () => {
      for (const f of files) expect(existsSync(join(ROOT, f))).toBe(true);
    });

    test(`${agent}: names each required file under <plugin_root>`, () => {
      for (const f of files) expect(body).toContain(`<plugin_root>/${f}`);
    });

    test(`${agent}: no cwd-relative skills/, config/ or references/ reads`, () => {
      // a path is relative when preceded by a backtick, space or line start, not by `/` or `>`
      const relative = body.match(/(?<![/>\w-])(?:skills|config|references)\/[\w.-]+/g) ?? [];
      expect(relative).toEqual([]);
    });

    test(`${agent}: takes plugin_root from caller, falls back to CLAUDE_PLUGIN_ROOT`, () => {
      expect(body).toContain("plugin_root");
      expect(body).toContain("${CLAUDE_PLUGIN_ROOT}");
    });
  }

  test("scam-judge fails closed with SKILL_MISSING", () => {
    const body = read("agents/scam-judge.md");
    expect(body).toContain('"verdict": "review"');
    expect(body).toContain("SKILL_MISSING");
  });

  test("scribe and scout-recon stop and name the missing file", () => {
    for (const a of ["agents/scribe.md", "agents/scout-recon.md"]) {
      expect(read(a)).toContain("MISSING FILE: <path>");
    }
  });

  test("every command that calls an agent passes plugin_root", () => {
    for (const c of ["triage", "follow-up", "prepare-application", "assess"]) {
      expect(read(`commands/${c}.md`)).toContain("plugin_root: $CLAUDE_PLUGIN_ROOT");
    }
  });

  test("scribe reads the user's settings, and every command that calls it passes config_path", () => {
    expect(read("agents/scribe.md")).toContain("`config_path`");
    // triage has its messages written by follow-up.
    expect(read("commands/triage.md")).toContain("$CLAUDE_PLUGIN_ROOT/commands/follow-up.md");
    for (const c of ["follow-up", "prepare-application", "assess"]) {
      const body = read(`commands/${c}.md`);
      expect(body).toContain("scripts/config.ts --path");
      expect(body).toContain("`config_path`");
    }
  });
});
