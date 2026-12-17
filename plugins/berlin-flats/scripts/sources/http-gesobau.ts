// sources/http-gesobau.ts — GESOBAU over plain HTTP (probe 2026-12-17: server-rendered, robots.txt
// allows /mieten/wohnungssuche/). Pages come from the pagination links in the page (`tx_solr[page]`).
import * as cheerio from "cheerio";
import type { PluginConfig } from "../types.ts";
import { canonicalExternalId } from "../ids.ts";
import { cleanDistrict, extractAddressPostcode } from "../districts.ts";
import { detectWbs, studentTagNote } from "../extract.ts";
import {
  MAX_SEARCH_PAGES, absoluteUrl, clean, collectListings, findNextPageLink, numberDe, resolveWbs,
  type HttpSourceSpec, type Parsed, type SourceDeps, type SourceResult,
} from "./common.ts";

const PORTAL = "gesobau";
const BASE = "https://www.gesobau.de";
export const SEARCH_URL = `${BASE}/mieten/wohnungssuche/`;

  // A site tag such as "Für Studierende" marks student-only housing; carry it as text so
  // classifyCategory rejects the card before a detail page is fetched.
export function parseCards(html: string): Parsed[] {
  const $ = cheerio.load(html);
  const out: Parsed[] = [];
  // `data-apartment-uid` marks result cards; the map's info-window template is also an <article> but has none.
  $("article.basicTeaser[data-apartment-uid]").each((_, el) => {
    const card = $(el);
    const a = card.find('h3.basicTeaser__title a[href*="/mieten/wohnungssuche/detailseite/"]').first();
    const href = a.attr("href");
    if (!href) return;
    const url = absoluteUrl(href, BASE);
    const title = clean(a.text());
    const address = clean(card.find(".basicTeaser__text").first().text());
    const tags = card.find(".tags__item").map((_, t) => clean($(t).text())).get();
    const facts = card.find(".apartment__info span").map((_, s) => clean($(s).text())).get();
    out.push({
      portal: PORTAL,
      external_id: canonicalExternalId(PORTAL, url),
      url,
      title,
      description: studentTagNote(tags),
      // The unlabelled card figure equals the detail page's "Miete inkl. NK": it is the Warmmiete.
      warm_rent: numberDe(facts.find((f) => /€/.test(f))),
      rooms: numberDe(facts.find((f) => /zimmer/i.test(f))),
      sqm: numberDe(facts.find((f) => /m²/.test(f))),
      district: cleanDistrict(card.find(".meta__region").first().text()),
      postcode: extractAddressPostcode(address),
      wbs: detectWbs(tags.join(" ")) || detectWbs(title) ? true : null,
    });
  });
  return out;
}

export function parseDetail(html: string, url: string): Parsed {
  const $ = cheerio.load(html);
  const title = clean($("h1.immoHero__title").first().text());

  // Key facts: "Anzahl Zimmer: 1,00", "Wohnfläche: 45,08 m²", "WBS: nein", "Frei ab 01.03.2027".
  const facts = $(".immoSidebar__keyfacts li").map((_, li) => clean($(li).text())).get();
  const fact = (re: RegExp): string | null => facts.find((f) => re.test(f)) ?? null;
  const wbsFact = fact(/^wbs\b/i);
  const wbsValue = wbsFact?.replace(/^wbs:?\s*/i, "") ?? "";
  const structured = /^(?:ja|erforderlich)\b/i.test(wbsValue) ? true : /^(?:nein|nicht)\b/i.test(wbsValue) ? false : null;

  // Cost table: "Kaltmiete:" and "Miete inkl. NK:" (the Warmmiete).
  const money: Record<string, number | null> = {};
  $(".immoDetailTable tr").each((_, tr) => {
    const label = clean($(tr).find("th").first().text()).toLowerCase();
    if (label) money[label] = numberDe($(tr).find("td").first().text());
  });

  // The listing's own text only: the page chrome carries "WBS-Schnell-Check" and "Mieten mit WBS" on every flat.
  const block = $(".immoMainContent").first().clone();
  block.find(".immoMainContent__table-grid, .immoMainContent__button-group").remove();
  const description = clean(block.text()) || null;
  const address = clean($(".immoHero__address").first().text());
  const availability = fact(/^frei ab/i)?.replace(/^frei ab\s*/i, "") ?? null;

  return {
    portal: PORTAL,
    url,
    external_id: canonicalExternalId(PORTAL, url),
    title,
    description,
    cold_rent: money["kaltmiete:"] ?? null,
    warm_rent: money["miete inkl. nk:"] ?? null,
    rooms: numberDe(fact(/zimmer/i)?.replace(/^.*zimmer:?/i, "")),
    sqm: numberDe(fact(/^wohnfläche/i)),
    district: cleanDistrict($(".immoHero__subtitle").first().text()),
    postcode: extractAddressPostcode(address),
    available_from: availability,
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
