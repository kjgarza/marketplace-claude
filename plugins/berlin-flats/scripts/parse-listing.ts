import * as cheerio from 'cheerio';
import type { Listing } from "./types.ts";
import { canonicalExternalId } from "./ids.ts";
import { cleanDistrict, extractPostcode, normalizePostcode } from "./districts.ts";
import { detectWbs } from "./extract.ts";

function parseEurDe(str: string): number | null {
  if (!str) return null;
  const clean = str.replace(/[€\s]/g, '').replace(/\./g, '').replace(',', '.');
  const num = parseFloat(clean);
  return isNaN(num) ? null : num;
}

// German numbers: "1.118" is 1118 (dot = thousands), "1.118,50" is 1118.5, "83,10" is 83.1.
// A lone dot followed by exactly three digits is a thousands separator, never a decimal point:
// the portals write decimals with a comma.
export function parseFloatDe(str: string): number | null {
  if (!str) return null;
  let s = str.trim().replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const num = parseFloat(s);
  return isNaN(num) ? null : num;
}

const BERLIN_TZ = "Europe/Berlin";

function berlinParts(d: Date): { y: number; m: number; d: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: BERLIN_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}

/** "+01:00" / "+02:00": Berlin's UTC offset at the given instant. */
function berlinOffset(at: Date): string {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: BERLIN_TZ, timeZoneName: "longOffset" });
  const name = f.formatToParts(at).find((x) => x.type === "timeZoneName")?.value ?? "GMT+01:00";
  const m = name.match(/GMT([+-]\d{2}):?(\d{2})?/);
  return m ? `${m[1]}:${m[2] ?? "00"}` : "+01:00";
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * "Heute, 09:04" / "Gestern, 18:30" become an ISO timestamp (Berlin offset) against `now`;
 * "17.12.2026" becomes the ISO date. Anything else is null.
 */
export function parseGermanDate(text: string, now: Date = new Date()): string | null {
  const rel = text.match(/(Heute|Gestern),?\s*(\d{1,2}):(\d{2})/i);
  if (rel) {
    const { y, m, d } = berlinParts(now);
    const day = new Date(Date.UTC(y, m - 1, d - (/gestern/i.test(rel[1]) ? 1 : 0), 12));
    const offset = berlinOffset(day);
    return `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}T${pad(Number(rel[2]))}:${rel[3]}:00${offset}`;
  }
  const abs = text.match(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/);
  if (abs) {
    const [d, m, y] = [Number(abs[1]), Number(abs[2]), Number(abs[3])];
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCMonth() === m - 1 && check.getUTCDate() === d) return `${y}-${pad(m)}-${pad(d)}`;
  }
  return null;
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#039;": "'",
};

// Single-pass decode: each entity is resolved exactly once, so an encoded
// ampersand followed by "quot;" (i.e. &amp;quot;) yields the literal text
// "&quot;" rather than being decoded a second time into a bare quote, which
// would corrupt the JSON payload.
function decodeHtmlEntities(str: string): string {
  return str.replace(/&(?:amp|lt|gt|quot|#0?39);/g, (m) => HTML_ENTITIES[m] ?? m);
}

interface InberlinwohnenAddress {
  street?: string;
  number?: string;
  zipCode?: string;
  district?: string;
}

interface InberlinwohnenItem {
  id: number;
  title?: string;
  deeplink: string;
  rooms?: string;
  area?: string;
  rentNet?: string;
  rentGross?: number | string;
  wbs?: unknown;
  wbsRequired?: unknown;
  createdAt?: string;
  address?: Array<InberlinwohnenAddress | { s: string }>;
}

// The Livewire component embeds one JSON blob per listing card in a
// `wire:snapshot="..."` HTML attribute (HTML-entity-encoded). Each blob's
// `data.item` array holds [realItemObject, {"s":"arr"}] — the second
// element is Livewire's array-type marker, not data; filter by `id`.
function extractInberlinwohnenItems(html: string): InberlinwohnenItem[] {
  const items: InberlinwohnenItem[] = [];
  const attrRe = /wire:snapshot="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(html)) !== null) {
    const raw = match[1];
    if (!raw.includes('&quot;item&quot;')) continue;
    let data: unknown;
    try {
      data = JSON.parse(decodeHtmlEntities(raw));
    } catch (err) {
      console.warn(`[parse-listing] inberlinwohnen: skipping unparseable wire:snapshot: ${(err as Error).message}`);
      continue;
    }
    const itemArray = (data as { data?: { item?: unknown } })?.data?.item;
    if (!Array.isArray(itemArray)) continue;
    for (const entry of itemArray) {
      if (entry && typeof entry === 'object' && 'id' in entry && 'deeplink' in entry) {
        items.push(entry as InberlinwohnenItem);
      }
    }
  }
  return items;
}

function findDistrictField(address: InberlinwohnenItem['address']): string | null {
  const entry = address?.find((a): a is InberlinwohnenAddress => 'district' in a);
  return entry?.district ?? null;
}

function findZipField(address: InberlinwohnenItem['address']): string | null {
  const entry = address?.find((a): a is InberlinwohnenAddress => 'zipCode' in a);
  return normalizePostcode(entry?.zipCode);
}

// The finder marks WBS flats in the title ("Ankommen mit WBS 220") or, if present, a wbs flag.
function wbsMarker(item: InberlinwohnenItem): boolean {
  const flag = item.wbs ?? item.wbsRequired;
  if (flag === true || flag === 1 || flag === '1' || flag === 'true') return true;
  return detectWbs(item.title);
}

interface LdFacts { title?: string; description?: string; cold_rent?: number; sqm?: number; rooms?: number }

const LD_NOISE = new Set(['ImageObject', 'WebSite', 'BreadcrumbList', 'Organization', 'WebPage']);

function numberFrom(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = typeof v === 'number' ? v : parseFloatDe(String(v));
  return n !== null && Number.isFinite(n) ? n : undefined;
}

function kleinanzeigenJsonLd($: cheerio.CheerioAPI): LdFacts {
  const out: LdFacts = {};
  $('script[type="application/ld+json"]').each((_, el) => {
    let data: unknown;
    try { data = JSON.parse($(el).text()); } catch { return; }
    const nodes = (Array.isArray(data) ? data : [data]).flatMap((n) => (n && typeof n === 'object' && Array.isArray((n as { '@graph'?: unknown })['@graph']) ? (n as { '@graph': unknown[] })['@graph'] : [n]));
    for (const n of nodes as Array<Record<string, unknown>>) {
      if (!n || typeof n !== 'object') continue;
      const types = ([] as unknown[]).concat(n['@type'] ?? []).map(String);
      if (types.length === 0 || types.every((t) => LD_NOISE.has(t))) continue;
      const offers = n.offers as Record<string, unknown> | undefined;
      const floor = n.floorSize as Record<string, unknown> | undefined;
      out.title ??= typeof n.name === 'string' ? n.name : undefined;
      out.description ??= typeof n.description === 'string' ? n.description : undefined;
      out.cold_rent ??= numberFrom(offers?.price ?? n.price);
      out.sqm ??= numberFrom(floor?.value);
      out.rooms ??= numberFrom(n.numberOfRooms);
    }
  });
  return out;
}

/** Astro serialises props as [0, value] (scalar/object) and [1, [...]] (array); strip the wrappers. */
function unwrapAstro(v: unknown): unknown {
  if (Array.isArray(v) && v.length === 2 && (v[0] === 0 || v[0] === 1)) {
    return v[0] === 1 ? (v[1] as unknown[]).map(unwrapAstro) : unwrapAstro(v[1]);
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unwrapAstro(x)]));
  return v;
}

/**
 * Kleinanzeigen search cards render their date ("Heute, 20:08", "15.12.2026") only inside the
 * hydration props of the result list (`sortingDate`), not in the card text. Map ad id to that string.
 */
export function kleinanzeigenCardDates($: cheerio.CheerioAPI): Map<string, string> {
  return new Map([...kleinanzeigenCardMeta($)].filter(([, m]) => m.date).map(([id, m]) => [id, m.date]));
}

/** Paid placements: `topAd`/`highlight` flags, or one of these entries in `appliedFeatures`. */
const PROMOTED_FEATURES = new Set(['TOP_AD', 'PRIORITY_AD', 'HIGHLIGHT']);

/**
 * Per ad id, from the same hydration props: the date string and whether the card is a promoted
 * placement. Promoted cards (probe 2026-12-18: `topAd: true`, or `appliedFeatures` containing
 * TOP_AD, PRIORITY_AD or HIGHLIGHT) are pinned or boosted regardless of age, so paging must not
 * treat them as evidence of what is new or old.
 */
export function kleinanzeigenCardMeta($: cheerio.CheerioAPI): Map<string, { date: string; promoted: boolean }> {
  const out = new Map<string, { date: string; promoted: boolean }>();
  $('[props*="resultAds"]').each((_, el) => {
    try {
      const props = unwrapAstro(JSON.parse($(el).attr('props') ?? '')) as {
        resultAds?: Array<{ organicAdPreview?: { id?: number; sortingDate?: string; topAd?: boolean; highlight?: boolean; priorityAd?: boolean; appliedFeatures?: string[] } }>;
      };
      for (const ad of props.resultAds ?? []) {
        const p = ad.organicAdPreview;
        if (p?.id == null) continue;
        const promoted = p.topAd === true || p.highlight === true || p.priorityAd === true
          || (p.appliedFeatures ?? []).some((f) => PROMOTED_FEATURES.has(f));
        out.set(String(p.id), { date: p.sortingDate ?? '', promoted });
      }
    } catch { /* unparseable props: fall back to card text */ }
  });
  return out;
}

const IS24_MIN_CARD_TEXT = 60;
const IS24_SPILLOVER_HEADING = /Weitere Treffer in angrenzenden Regionen/i;

/**
 * ImmoScout24 district pages end with a "Weitere Treffer in angrenzenden Regionen" section: cards from
 * neighbouring areas. Returns the expose ids that appear only after that heading (document order).
 */
function immoscoutSpilloverIds($: cheerio.CheerioAPI): Set<string> {
  const inArea = new Set<string>();
  const after = new Set<string>();
  let past = false;
  $('*').each((_, el) => {
    if (!past) {
      const own = $(el).contents().filter((_, n) => n.type === 'text').text();
      if (IS24_SPILLOVER_HEADING.test(own)) { past = true; return; }
    }
    if ($(el).is('a')) {
      const id = ($(el).attr('href') || '').match(/\/expose\/(\d+)/)?.[1];
      if (id) (past ? after : inArea).add(id);
    }
  });
  return new Set([...after].filter((id) => !inArea.has(id)));
}

/** In-area hit count from the page title or h1 ("13 Wohnungen mieten in Schöneberg", "5 Mietwohnungen in Wilmersdorf"). */
export function parseImmoscoutAreaCount(html: string): number | null {
  const $ = cheerio.load(html);
  for (const text of [$('h1').first().text(), $('title').first().text()]) {
    const m = text.replace(/\s+/g, ' ').match(/(\d[\d.]*)\s+(?:Miet)?[Ww]ohnungen?(?:\s+mieten)?\s+in\b/);
    if (m) return parseInt(m[1].replace(/\./g, ''), 10);
  }
  return null;
}

/**
 * ImmoScout24 result cards: one per unique a[href*="/expose/<digits>"]. Walk up from the link until the
 * text holds the whole card (title, price, m², Zi., "Ortsteil, Berlin"). The full card
 * text goes into `description` so the category rules can see the noise markers (Tauschwohnung,
 * Nachvermietung ab ..., deaktiviert vor ..., Befristet).
 */
function parseImmoscoutCardLinks($: cheerio.CheerioAPI): Listing[] {
  const out: Listing[] = [];
  const seen = new Set<string>();
  const spill = immoscoutSpilloverIds($);
  $('a[href*="/expose/"]').each((_, a) => {
    const id = ($(a).attr('href') || '').match(/\/expose\/(\d+)/)?.[1];
    if (!id || seen.has(id)) return;
    seen.add(id);
    let node = $(a);
    let text = node.text().replace(/\s+/g, ' ').trim();
    // Climb until the text holds the price too, but never into a parent that wraps another card.
    while ((text.length <= IS24_MIN_CARD_TEXT || !text.includes('€')) && node.parent().length
      && !node.parent().is('body, html') && node.parent().find('a[href*="/expose/"]').toArray().every((x) => ($(x).attr('href') || '').includes(id))) {
      node = node.parent();
      text = node.text().replace(/\s+/g, ' ').trim();
    }
    // First price is the rent; a range ("1.187–1.313 €") is not a rent.
    const priceM = text.match(/(\d[\d.]*(?:,\d+)?)(\s*[–—-]\s*\d[\d.]*(?:,\d+)?)?\s*€/);
    const sqmM = text.match(/(\d+(?:,\d+)?)\s*m²/);
    const roomsM = text.match(/(\d+(?:,\d+)?)\s*Zi\./);
    const locM = text.match(/Zi\.\s*(.+?),\s*Berlin/);
    out.push({
      portal: 'immoscout24',
      external_id: id,
      url: `https://www.immobilienscout24.de/expose/${id}`,
      title: (priceM ? text.slice(0, priceM.index) : text).trim() || text,
      // The search filters on pricetype=calculatedtotalrent, so the card price is taken as the warm rent.
      warm_rent: priceM && !priceM[2] ? parseEurDe(priceM[1]) : null,
      sqm: sqmM ? parseFloatDe(sqmM[1]) : null,
      rooms: roomsM ? parseFloatDe(roomsM[1]) : null,
      district: locM ? cleanDistrict(locM[1]) : '',
      description: text,
      posted_at: '',
      ...(spill.has(id) ? { spillover: true } : {}),
    });
  });
  return out;
}

export function parseSearchResults(html: string, portal: string, now: Date = new Date()): Listing[] {
  const $ = cheerio.load(html);
  const listings: Listing[] = [];

  if (portal === 'kleinanzeigen') {
    // Cards carry no stable class names: anchor on the ad link, then read the nearest <article>.
    const seen = new Set<string>();
    const cardMeta = kleinanzeigenCardMeta($);
    $('a[href*="/s-anzeige/"]').each((_, a) => {
      const href = $(a).attr('href') || '';
      // Only the apartment-rental category (-203-); skip anything else the page links to.
      if (!/-203-/.test(href)) return;
      const art = $(a).closest('article');
      if (!art.length) return;
      const url = href.startsWith('http') ? href : `https://www.kleinanzeigen.de${href}`;
      const external_id = canonicalExternalId(portal, url);
      if (seen.has(external_id)) return;
      seen.add(external_id);

      const texts = art.find('span, p, h3').map((_, e) => $(e).clone().children().remove().end().text().replace(/\s+/g, ' ').trim()).get();
      const title = art.find('h3 a').first().text().replace(/\s+/g, ' ').trim() || ($(a).attr('aria-label') ?? '').trim();
      const location = texts.find((t) => /^\d{5}\s+\S/.test(t)) ?? '';
      const specs = texts.find((t) => /\d\s*m²/.test(t) || /\d\s*Zi\./.test(t)) ?? '';
      const price = texts.find((t) => /^\d[\d.,]*\s*€(\s*VB)?$/.test(t)) ?? '';
      const sqmM = specs.match(/(\d[\d.,]*)\s*m²/);
      const roomsM = specs.match(/(\d+(?:,\d)?)\s*Zi\./);
      const description = art.find('h3').first().nextAll('p').map((_, e) => $(e).text().replace(/\s+/g, ' ').trim()).get()
        .find((t) => t && t !== specs && !/^\d[\d.,]*\s*€/.test(t)) ?? null;
      listings.push({
        portal,
        external_id,
        url,
        title,
        description,
        cold_rent: parseEurDe(price),
        sqm: sqmM ? parseFloatDe(sqmM[1]) : null,
        rooms: roomsM ? parseFloatDe(roomsM[1]) : null,
        district: cleanDistrict(location),
        postcode: extractPostcode(location),
        // Hydration date first: the card text can contain dates from the ad description ("ab dem 01.01.2027").
        promoted: cardMeta.get(external_id)?.promoted ?? false,
        posted_at: parseGermanDate(cardMeta.get(external_id)?.date ?? '', now) ?? parseGermanDate(art.text().replace(/\s+/g, ' '), now),
      });
    });
  }

  if (portal === 'immoscout24') {
    // ImmoScout search results — try hydration blob first
    const nextData = $('script#__NEXT_DATA__').text();
    if (nextData) {
      try {
        const data = JSON.parse(nextData);
        const results = data?.props?.pageProps?.searchResponse?.resultlist?.resultlistEntries?.[0]?.resultlistEntry || [];
        for (const entry of results) {
          const r = entry.resultlistRealEstate || entry;
          const id = String(r.id || r['@id'] || '');
          listings.push({
            portal,
            external_id: id,
            url: `https://www.immobilienscout24.de/expose/${id}`,
            title: r.title || r.address?.city || '',
            cold_rent: r.price?.value || null,
            warm_rent: r.calculatedTotalRent?.totalRent?.value || null,
            sqm: r.livingSpace || null,
            rooms: r.numberOfRooms || null,
            district: r.address?.quarter || r.address?.city || '',
            postcode: normalizePostcode(r.address?.postcode),
            posted_at: r.creationDate || '',
          });
        }
      } catch (_) { /* fall through to DOM */ }
    }

    // Card links: the live results page has no __NEXT_DATA__ or JSON-LD (Chrome check, 2026-12-18).
    if (listings.length === 0) listings.push(...parseImmoscoutCardLinks($));

    // Legacy DOM fallback
    if (listings.length === 0) {
      $('[data-id]').each((_, el) => {
        const $el = $(el);
        const id = $el.attr('data-id') || '';
        if (!id) return;
        listings.push({
          portal,
          external_id: id,
          url: `https://www.immobilienscout24.de/expose/${id}`,
          title: $el.find('h5, .result-list-entry__brand-title').first().text().trim(),
          cold_rent: parseEurDe($el.find('.result-list-entry__primary-criterion--price').first().text()),
          district: $el.find('.result-list-entry__address').first().text().trim(),
          posted_at: '',
        });
      });
    }
  }

  if (portal === 'inberlinwohnen') {
    for (const item of extractInberlinwohnenItems(html)) {
      listings.push({
        portal,
        external_id: String(item.id),
        url: item.deeplink,
        title: item.title || '',
        cold_rent: parseFloatDe(item.rentNet || ''),
        warm_rent: typeof item.rentGross === 'number' ? item.rentGross : parseFloatDe(String(item.rentGross ?? '')),
        sqm: parseFloatDe(item.area || ''),
        rooms: parseFloatDe(item.rooms || ''),
        district: findDistrictField(item.address),
        postcode: findZipField(item.address),
        description: wbsMarker(item) ? 'WBS erforderlich' : null,
        posted_at: item.createdAt || null,
      });
    }
  }

  return listings;
}

export function parseDetail(html: string, portal: string, url: string, now: Date = new Date()): Listing {
  const $ = cheerio.load(html);
  const listing: Listing = { portal, url };

  if (portal === 'kleinanzeigen') {
    // JSON-LD first: offer/residence blocks (the page also carries ImageObject and WebSite noise).
    const ld = kleinanzeigenJsonLd($);
    listing.title = ld.title ?? ($('h1#viewad-title').text().trim() || $('h1').first().text().trim());
    listing.cold_rent = ld.cold_rent ?? parseEurDe($('h2#viewad-price').first().text());
    listing.warm_rent = null;
    listing.description = $('#viewad-description-text').text().trim() || ld.description || '';
    // The page repeats #viewad-locality (header and map block): read the first one only.
    const locality = $('#viewad-locality').first().text().replace(/\s+/g, ' ').trim();
    listing.district = cleanDistrict(locality);
    listing.postcode = extractPostcode(locality);

    // Detail list: each <li> holds the label as its own text and the value in --value.
    let sqm: number | null = null;
    let rooms: number | null = null;
    $('.addetailslist--detail').each((_, row) => {
      const value = $(row).find('.addetailslist--detail--value').text();
      const label = $(row).clone().find('.addetailslist--detail--value').remove().end().text().replace(/\s+/g, ' ').trim();
      if (/^wohnfl/i.test(label)) sqm = parseFloatDe(value);
      else if (/^zimmer$/i.test(label)) rooms = parseFloatDe(value);
      else if (/^warmmiete|^gesamtmiete/i.test(label)) listing.warm_rent = parseEurDe(value);
    });
    listing.sqm = ld.sqm ?? sqm;
    listing.rooms = ld.rooms ?? rooms;

    const dateText = $('#viewad-extra-info span').map((_, e) => $(e).text()).get().join(' ');
    listing.posted_at = parseGermanDate(dateText, now);
    listing.external_id = canonicalExternalId(portal, $('meta[property="og:url"]').attr('content') || url);

    const imageUrls: string[] = [];
    $('.galleryimage-element img, #viewad-image img').each((_, img) => {
      const src = $(img).attr('src') || $(img).attr('data-src');
      if (src && !src.includes('placeholder')) imageUrls.push(src);
    });
    listing.image_urls = imageUrls;
  }

  if (portal === 'immoscout24') {
    // Try hydration blob
    const nextData = $('script#__NEXT_DATA__').text();
    if (nextData) {
      try {
        const data = JSON.parse(nextData);
        const expose = data?.props?.pageProps?.expose || data?.props?.pageProps?.listingData;
        if (expose) {
          listing.title = expose.title || '';
          listing.cold_rent = expose.price?.value || null;
          listing.warm_rent = expose.totalRent?.value || null;
          listing.sqm = expose.livingSpace || null;
          listing.rooms = expose.numberOfRooms || null;
          listing.district = expose.address?.quarter || expose.address?.city || '';
          listing.postcode = normalizePostcode(expose.address?.postcode);
          listing.description = expose.descriptionNote || '';
          const idMatch = url.match(/\/expose\/(\d+)/);
          listing.external_id = idMatch ? idMatch[1] : url.split('/').pop();
          return listing;
        }
      } catch (_) { /* fall through */ }
    }

    // DOM fallback
    listing.title = $('h1').first().text().trim();
    listing.cold_rent = parseEurDe($('[data-qa="is24qa-kaltmiete"] dd').text());
    listing.warm_rent = parseEurDe($('[data-qa="is24qa-warmmiete"] dd').text());
    listing.sqm = parseFloatDe($('[data-qa="is24qa-wohnflaeche"] dd').text());
    listing.rooms = parseFloatDe($('[data-qa="is24qa-zimmer"] dd').text());
    listing.district = $('[data-qa="is24qa-ort"] span').first().text().trim();
    listing.description = $('.is24qa-objektbeschreibung').text().trim();
    const idMatch = url.match(/\/expose\/(\d+)/);
    listing.external_id = idMatch ? idMatch[1] : url.split('/').pop();
  }

  return listing;
}
