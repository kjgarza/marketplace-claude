// sources/index.ts — the plain-HTTP sources `hunt.ts` iterates. inberlinwohnen, immowelt and
// the reliable ImmoScout24 route are browser-only (Part C): they are absent on purpose.
import type { PluginConfig } from "../types.ts";
import type { SourceDeps, SourceResult } from "./common.ts";
import { fetchListings as kleinanzeigen } from "./http-kleinanzeigen.ts";
import { fetchListings as immoscout24 } from "./http-immoscout24.ts";
import { fetchListings as degewo } from "./http-degewo.ts";
import { fetchListings as gesobau } from "./http-gesobau.ts";
import { fetchListings as wbm } from "./http-wbm.ts";

export type FetchListings = (cfg: PluginConfig, deps: SourceDeps) => Promise<SourceResult>;

export const SOURCES: Record<string, FetchListings> = { kleinanzeigen, immoscout24, degewo, gesobau, wbm };

/** Portals that moved to the interactive Chrome hunt (Part C). */
export const BROWSER_ONLY = new Set(["inberlinwohnen", "immowelt"]);
