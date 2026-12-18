// sources/http-degewo.ts — degewo over plain HTTP (probe 2026-12-17: server-rendered, robots.txt
// allows /immosuche). The search URL is fixed: filter and page URLs carry a TYPO3 cHash, so we
// follow the pagination links the page itself offers instead of composing any.
import * as cheerio from "cheerio";
import type { PluginConfig } from "../types.ts";
import { canonicalExternalId } from "../ids.ts";
import { cleanDistrict, extractAddressPostcode, extractPostcode } from "../districts.ts";
import { detectWbs, studentTagNote } from "../extract.ts";
import {
  MAX_SEARCH_PAGES, absoluteUrl, clean, collectListings, findNextPageLink, numberDe, resolveWbs,
  type HttpSourceSpec, type Parsed, type SourceDeps, type SourceResult,
} from "./common.ts";

const PORTAL = "degewo";
const BASE = "https://www.degewo.de";
export const SEARCH_URL = `${BASE}/immosuche`;

interface Pair { label: string; value: string }

/** Every definition-list item as label/value, in both directions: cards and the info box put the value in <dt>, detail sections the label. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pairs($: cheerio.CheerioAPI, scope: cheerio.Cheerio<any>): Pair[] {
  const out: Pair[] = [];
  scope.find(".c-definition-list__item").each((_, item) => {
    const dt = clean($(item).find(".c-definition-list__term").first().text());
    const dd = clean($(item).find(".c-definition-list__definition").first().text());
    out.push({ label: dt, value: dd }, { label: dd, value: dt });
  });
  return out;
}

const pick = (ps: Pair[], label: RegExp): string | null => ps.find((p) => label.test(p.label) && p.value)?.value ?? null;

  // A site tag such as "Für Studierende" marks student-only housing; carry it as text so
  // classifyCategory rejects the card before a detail page is fetched.
export function parseCards(html: string): Parsed[] {
  const $ = cheerio.load(html);
  const out: Parsed[] = [];
  $(".c-teaser--apartment").each((_, el) => {
    const card = $(el);
    const a = card.find('h3 a[href^="/immosuche/details/"]').first();
    const href = a.attr("href");
    if (!href) return;
    const url = absoluteUrl(href, BASE);
    const title = clean(a.text());
    // "Karl-Holtz-Straße 4 | Marzahn Mitte": street and Ortsteil, no postcode on the card.
    const place = clean(card.find(".c-copy > p").first().text());
    const district = place.includes("|") ? place.split("|").slice(1).join(" ").trim() : "";
    const tags = card.find(".c-tag__label").map((_, t) => clean($(t).text())).get();
    const ps = pairs($, card.find(".c-definition-list"));
    out.push({
      portal: PORTAL,
      external_id: canonicalExternalId(PORTAL, url),
      url,
      title,
      description: studentTagNote(tags),
      // The card figure is the Warmmiete; the Nettokaltmiete arrives with the detail page.
      warm_rent: numberDe(pick(ps, /^warmmiete$/i)),
      cold_rent: numberDe(pick(ps, /^(?:netto)?kaltmiete$/i)),
      rooms: numberDe(pick(ps, /^zimmer$/i)),
      sqm: numberDe(pick(ps, /^m²$/i)),
      district: cleanDistrict(district),
      postcode: extractPostcode(place),
      available_from: pick(ps, /^frei ab$/i),
      // Tags such as "Mit WBS" are the card's own marker; the site's filter form is not read.
      wbs: detectWbs(tags.join(" ")) || detectWbs(title) ? true : null,
    });
  });
  return out;
}

export function parseDetail(html: string, url: string): Parsed {
  const $ = cheerio.load(html);
  const title = clean($("h1").first().text());
  const ps = pairs($, $("body"));
  // The listing's own text only: the page chrome carries "WBS-Schnellcheck" on every flat.
  const block = $("#section-description .c-copy").first().clone();
  block.find("h1, h2, h3").remove();
  const description = clean(block.text()) || null;
  const address = clean($(".c-definition-list__item--address .c-definition-list__term").first().text());
  return {
    portal: PORTAL,
    url,
    external_id: canonicalExternalId(PORTAL, url),
    title,
    description,
    cold_rent: numberDe(pick(ps, /^nettokaltmiete$/i)),
    warm_rent: numberDe(pick(ps, /^(?:euro )?warmmiete$/i)),
    rooms: numberDe(pick(ps, /^zimmer$/i)),
    sqm: numberDe(pick(ps, /^wohnfläche$/i)),
    postcode: extractAddressPostcode(address),
    available_from: pick(ps, /^frei ab$/i),
    wbs: resolveWbs(null, title, description),
  };
}

const spec: HttpSourceSpec = {
  portal: PORTAL,
  searchUrls: (_cfg: PluginConfig) => [SEARCH_URL],
  parseCards: (html) => parseCards(html),
  parseDetail: (html, url) => parseDetail(html, url),
  nextPageUrl: (html, current, page) => findNextPageLink(cheerio.load(html), current, page),
  maxSearchPages: MAX_SEARCH_PAGES,
  stableOrderUrl: (html, current) => warmRentSortUrl(html, current),
  statedTotal: (html) => statedTotal(html),
};

/**
 * The page's own "Warmmiete" sort option (a signed URL, never composed). Warm rents are nearly
 * unique, so pages do not overlap: 104 of 104 flats in 11 pages on 2026-12-18, against 84 of 104
 * in the default rooms order.
 */
export function warmRentSortUrl(html: string, currentUrl: string): string | null {
  const $ = cheerio.load(html);
  const value = $("option[value]").map((_, o) => $(o).attr("value") ?? "").get()
    .find((v) => /sortBy(?:%5D|\])=immobilie_preise_warmmiete/.test(v));
  if (!value) return null;
  const u = new URL(value, currentUrl);
  u.hash = "";
  return u.toString();
}

/** "104 Ergebnisse" on the search page. */
export function statedTotal(html: string): number | null {
  const m = html.match(/(\d+)\s+Ergebnis(?:se)?\b/);
  return m ? Number(m[1]) : null;
}

export function fetchListings(cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  return collectListings(spec, cfg, deps);
}
