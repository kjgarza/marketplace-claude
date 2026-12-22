import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config.ts";

/** Fixed settings for tests, so results never depend on the settings of whoever runs them. */
export const TEST_CONFIG_PATH = join(import.meta.dir, "fixtures/config.toml");
export const testConfig = () => loadConfig(TEST_CONFIG_PATH);
/** Puts the test settings into a temporary data folder, for tests that spawn the scripts. */
export const installTestConfig = (dir: string) => copyFileSync(TEST_CONFIG_PATH, join(dir, "config.toml"));
