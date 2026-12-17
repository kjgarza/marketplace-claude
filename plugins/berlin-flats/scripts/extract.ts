// extract.ts — fill sqm/rooms from ad text, classify junk (swap/wanted/furnished/room), detect WBS.

export type Category = "flat" | "swap" | "wanted" | "furnished_temp" | "room";

function num(s: string): number {
  return parseFloat(s.replace(",", "."));
}

export function extractFromText(title?: string | null, description?: string | null): { sqm: number | null; rooms: number | null } {
  const text = `${title ?? ""} ${description ?? ""}`;
  let sqm: number | null = null;
  const s = text.match(/(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:m²|m2|qm|quadratmeter)(?![a-zäöü])/i);
  if (s) {
    const v = num(s[1]);
    if (v >= 10 && v <= 500) sqm = v;
  }
  let rooms: number | null = null;
  const r = text.match(/(?<![\d.,])(\d(?:[.,]5)?)\s*-?\s*(?:zimmer|zi(?![a-zäöü]))/i);
  if (r) {
    const v = num(r[1]);
    if (v >= 1 && v <= 10) rooms = v;
  }
  return { sqm, rooms };
}

// Order matters: first match wins. Patterns are word-bounded so that
// "Heizungsaustausch" (…s|austausch) is not a swap and "unbefristet" is not temporary.
const CATEGORY_RULES: Array<{ category: Category; pattern: RegExp; titleOnly?: boolean }> = [
  { category: "swap", pattern: /\btausch|tauschwohnung|wohnungstausch|\btauschen\b/i },
  // "sucht Nachmieter" (degewo: "1 Zimmer sucht Nachmieter!") offers a flat; it is not a wanted ad.
  { category: "wanted", pattern: /\bsuche[nt]?\b(?!\s+(?:einen\s+|eine\s+)?nachmieter)|\bgesuch\b/i, titleOnly: true },
  { category: "room", pattern: /wg-?zimmer|zimmer in (?:einer |der )?wg|\bwg-?mitbewohner|\bmitbewohner/i },
  { category: "furnished_temp", pattern: /(?<!un)möbliert|(?<!un)moebliert|zwischenmiete|untermiete|\bbefristet|auf zeit\b|zeitmietvertrag/i },
];

export function classifyCategory(title?: string | null, description?: string | null): Category {
  const t = title ?? "";
  const all = `${t} ${description ?? ""}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(rule.titleOnly ? t : all)) return rule.category;
  }
  return "flat";
}

const WBS_NEGATED = /(?:ohne|kein(?:e|en)?|nicht)\s+(?:wbs|wohnberechtigungsschein)|(?:wbs|wohnberechtigungsschein)\s+(?:ist\s+)?(?:nicht|nicht mehr)\s+(?:erforderlich|nötig|notwendig)|wbs\s+nicht\s+nötig/i;

/** True when the ad says a WBS (Wohnberechtigungsschein) is required. */
export function detectWbs(title?: string | null, description?: string | null): boolean {
  const text = `${title ?? ""} ${description ?? ""}`;
  if (!/\bwbs\b|wohnberechtigungsschein/i.test(text)) return false;
  return !WBS_NEGATED.test(text);
}
