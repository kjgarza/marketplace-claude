import { copyFileSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import TOML from '@iarna/toml';
import type { PluginConfig } from "./types.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

/** The example shipped with the plugin: a template, never anyone's real settings. */
export const EXAMPLE_CONFIG_PATH = join(__dir, "../config/config.example.toml");

/** Per-user data (settings, database, inbox). Outside the plugin, so updates never touch it. */
export function resolveStateDir(): string {
  return process.env.BERLIN_FLATS_STATE_DIR || join(homedir(), '.claude', 'berlin-flats');
}

export function resolveConfigPath(): string {
  return join(resolveStateDir(), "config.toml");
}

/**
 * Reads the user's settings. A missing file is an error, not a fallback to the example: hunting
 * with example criteria would look like a normal run and store wrong verdicts.
 */
export function loadConfig(configPath = resolveConfigPath()): PluginConfig {
  if (!existsSync(configPath)) {
    throw new Error(`No berlin-flats settings at ${configPath}. Run /berlin-flats:init to create them.`);
  }
  return TOML.parse(readFileSync(configPath, "utf8")) as unknown as PluginConfig;
}

/** Creates the settings file from the example. Never overwrites an existing one. */
export function initConfig(configPath = resolveConfigPath()): "created" | "exists" {
  if (existsSync(configPath)) return "exists";
  mkdirSync(dirname(configPath), { recursive: true });
  copyFileSync(EXAMPLE_CONFIG_PATH, configPath, constants.COPYFILE_EXCL);
  return "created";
}

// CLI: `--path` prints the settings path (exit 1 when the file is missing); `--init` creates it.
if (import.meta.main) {
  const path = resolveConfigPath();
  if (process.argv[2] === "--init") {
    console.log(`${initConfig(path)} ${path}`);
  } else if (process.argv[2] === "--path") {
    console.log(path);
    if (!existsSync(path)) {
      console.error("MISSING: run /berlin-flats:init");
      process.exit(1);
    }
  } else {
    console.error("usage: config.ts --path | --init");
    process.exit(2);
  }
}
