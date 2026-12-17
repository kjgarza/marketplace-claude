// sources/http-wbm.ts — WBM over plain HTTP (probe 2026-12-17: server-rendered, robots.txt allows
// /wohnungen-berlin/angebote/). The list was one card that day; if the site paginates, the pagination
// links in the page are followed the same way as for degewo.
import * as cheerio from "cheerio";
import type { PluginConfig } from "../types.ts";
import { canonicalExternalId } from "../ids.ts";
import { cleanDistrict, extractAddressPostcode } from "../districts.ts";
import { detectWbs } from "../extract.ts";
import {
  MAX_SEARCH_PAGES, absoluteUrl, clean, collectListings, findNextPageLink, numberDe, resolveWbs,
  type HttpSourceSpec, type Parsed, type SourceDeps, type SourceResult,
} from "./common.ts";

const PORTAL = "wbm";
const BASE = "https://www.wbm.de";
export const SEARCH_URL = `${BASE}/wohnungen-berlin/angebote/`;

export function parseCards(html: string): Parsed[] {
  const $ = cheerio.load(html);
  const out: Parsed[] = [];
  $(".openimmo-search-list-item").each((_, el) => {
    const card = $(el);
    const href = card.find('a.immo-button-cta[href*="/angebote/details/"], a.btn.sign[href*="/angebote/details/"]').first().attr("href");
    if (!href) return;
    const url = absoluteUrl(href, BASE);
    const title = clean(card.find("h2.imageTitle").first().text());
    const address = clean(card.find(".address").first().text());
    const prop: Record<string, string> = {};
    card.find(".main-property").each((_, li) => {
      prop[clean($(li).find(".main-property-label").text()).toLowerCase()] = clean($(li).find(".main-property-value").text());
    });
    out.push({
      portal: PORTAL,
      external_id: canonicalExternalId(PORTAL, url),
      url,
      title,
      description: null,
      warm_rent: numberDe(prop["warmmiete"]),
      cold_rent: numberDe(prop["kaltmiete"] ?? prop["nettokaltmiete"]),
      sqm: numberDe(prop["größe"] ?? prop["wohnfläche"]),
      rooms: numberDe(prop["zimmer"]),
      district: cleanDistrict(card.find(".area").first().text()),
      postcode: extractAddressPostcode(address),
      wbs: detectWbs(title) ? true : null,
    });
  });
  return out;
}

export function parseDetail(html: string, url: string): Parsed {
  const $ = cheerio.load(html);
  const title = clean($("h1.openimmo-detail__title").first().text());

  const costs: Record<string, number | null> = {};
  $(".openimmo-detail__rental-costs-list-item").each((_, li) => {
    costs[clean($(li).find(".openimmo-detail__rental-costs-list-item-title").text()).toLowerCase()] =
      numberDe($(li).find(".openimmo-detail__rental-costs-list-item-value").text());
  });

  // Object details: <li><span>Label:</span> value</li>.
  const details: Record<string, string> = {};
  $(".openimmo-detail__object-list-item").each((_, li) => {
    const label = clean($(li).find("span").first().text()).replace(/:$/, "").toLowerCase();
    const value = clean($(li).clone().children("span").remove().end().text());
    details[label] = value;
  });
  const wbsField = details["wbs erforderlich"];
  const structured = wbsField === undefined ? null : /^ja\b/i.test(wbsField) ? true : /^nein\b/i.test(wbsField) ? false : null;

  // The listing's own text only (the intro block), never the page chrome.
  const description = clean($(".openimmo-detail__intro-text").first().text()) || null;

  return {
    portal: PORTAL,
    url,
    external_id: canonicalExternalId(PORTAL, url),
    title,
    description,
    cold_rent: costs["nettokaltmiete"] ?? null,
    warm_rent: costs["warmmiete"] ?? null,
    rooms: numberDe(details["anzahl der zimmer"]),
    sqm: numberDe(details["größe"]),
    postcode: extractAddressPostcode($(".openimmo-detail__intro-address").first().text()),
    available_from: details["bezugsfertig ab"] ?? null,
    wbs: resolveWbs(structured, title, description),
  };
}

const spec: HttpSourceSpec = {
  portal: PORTAL,
  searchUrls: (_cfg: PluginConfig) => [SEARCH_URL],
  parseCards: (html) => parseCards(html),
  parseDetail: (html, url) => parseDetail(html, url),
  nextPageUrl: (html, current, page) => findNextPageLink(cheerio.load(html), current, page),
  maxSearchPages: MAX_SEARCH_PAGES,
};

export function fetchListings(cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  return collectListings(spec, cfg, deps);
}
