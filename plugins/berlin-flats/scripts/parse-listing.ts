import * as cheerio from 'cheerio';
import type { Listing } from "./types.ts";
import { canonicalExternalId } from "./ids.ts";
import { cleanDistrict, extractPostcode } from "./districts.ts";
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
function parseFloatDe(str: string): number | null {
  if (!str) return null;
  let s = str.trim().replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const num = parseFloat(s);
  return isNaN(num) ? null : num;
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
  return entry?.zipCode ?? null;
}

// The finder marks WBS flats in the title ("Ankommen mit WBS 220") or, if present, a wbs flag.
function wbsMarker(item: InberlinwohnenItem): boolean {
  const flag = item.wbs ?? item.wbsRequired;
  if (flag === true || flag === 1 || flag === '1' || flag === 'true') return true;
  return detectWbs(item.title);
}

export function parseSearchResults(html: string, portal: string): Listing[] {
  const $ = cheerio.load(html);
  const listings: Listing[] = [];

  if (portal === 'kleinanzeigen') {
    $('article.aditem').each((_, el) => {
      const $el = $(el);
      const anchor = $el.find('a.ellipsis').first();
      const href = anchor.attr('href') || '';
      const url = href.startsWith('http') ? href : `https://www.kleinanzeigen.de${href}`;

      // Filter to apartment rental category (-203-) only; skip jobs, products, etc.
      // Note: when using categoryId=203 in URL, all results should be -203-, but guard anyway
      if (href && href.includes('/s-anzeige/') && !/-203-/.test(href)) return;

      const external_id = canonicalExternalId(portal, url) || $el.attr('data-adid') || url;
      const priceText = $el.find('.aditem-main--middle--price-shipping--price').first().text().trim();
      listings.push({
        portal,
        external_id,
        url,
        title: anchor.text().trim(),
        cold_rent: parseEurDe(priceText),
        district: cleanDistrict($el.find('.aditem-main--top--left').text().trim()),
        postcode: extractPostcode($el.find('.aditem-main--top--left').text()),
        posted_at: $el.find('.aditem-main--top--right').text().trim(),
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
            postcode: r.address?.postcode ? String(r.address.postcode) : null,
            posted_at: r.creationDate || '',
          });
        }
      } catch (_) { /* fall through to DOM */ }
    }

    // DOM fallback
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

export function parseDetail(html: string, portal: string, url: string): Listing {
  const $ = cheerio.load(html);
  const listing: Listing = { portal, url };

  if (portal === 'kleinanzeigen') {
    listing.title = $('h1#viewad-title').text().trim() || $('h1').first().text().trim();
    listing.cold_rent = parseEurDe($('h2#viewad-price').text());
    listing.warm_rent = null;
    listing.description = $('#viewad-description-text').text().trim();
    const locality = $('#viewad-locality').text().trim();
    listing.district = cleanDistrict(locality);
    listing.postcode = extractPostcode(locality);

    let sqmText = '';
    let roomsText = '';
    $('.addetailslist--detail').each((_, row) => {
      const label = $(row).find('.addetailslist--detail--title').text();
      const value = $(row).find('.addetailslist--detail--value').text();
      if (/wohnfl/i.test(label)) sqmText = value;
      if (/zimmer/i.test(label)) roomsText = value;
    });
    listing.sqm = parseFloatDe(sqmText);
    listing.rooms = parseFloatDe(roomsText);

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
          listing.postcode = expose.address?.postcode ? String(expose.address.postcode) : null;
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
