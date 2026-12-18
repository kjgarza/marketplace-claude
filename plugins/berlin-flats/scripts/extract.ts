// extract.ts — fill sqm/rooms from ad text, classify junk (swap/wanted/furnished/room), detect WBS.

export type Category = "flat" | "swap" | "wanted" | "student" | "senior" | "furnished_temp" | "room" | "nachvermietung" | "deactivated" | "fixed_term";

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
  { category: "wanted", pattern: /\bsuche[nt]?\b(?!\s+(?:einen\s+|eine\s+)?nachmiet(?:er|erin|ende)\b(?!-))|\bgesuch\b/i, titleOnly: true },
  // Student-only housing (GESOBAU "Für Studierende" tag, "Nur für Studierende", Studierendenwohnheim). A plain
  // "für Studenten" can be an ad's "ideal für Studenten" sales line, so it needs nur/exklusiv/ausschließlich.
  { category: "student", pattern: /(?:\bnur|\bexklusiv|\bausschlie(?:ß|ss)lich)\s+(?:für|an)\s+(?:studierende|studenten|student\*innen|azubis)|studierendenwohn|studentenwohn|studierendenapartment|studentenapartment|\bstudierendenheim/i },
  // Age-restricted housing: "Seniorenresidenz … erst ab 60 Jahren", "für Menschen ab 65 Jahren",
  // "Wohnen mit Service für Senioren". "seniorengerecht" / "barrierefrei" describe an ordinary flat.
  { category: "senior", pattern: /seniorenresidenz|seniorenwohn|seniorenheim|betreutes wohnen|(?:nur|exklusiv|ausschlie(?:ß|ss)lich|service)\s+(?:für|an)\s+senior(?:en|innen)|(?:erst|nur|menschen|personen|senior(?:en|innen)|mieter(?:innen)?)\s+ab\s+[5-9]\d\s+jahren|für ältere menschen/i },
  { category: "room", pattern: /wg-?zimmer|zimmer in (?:einer |der )?wg|\bwg-?mitbewohner|\bmitbewohner/i },
  // ImmoScout24 cards: "Nachvermietung ab Aug. ... 1.187–1.313 €" is a price range for a flat that is not
  // a live advert yet; "deaktiviert vor 6 T." marks an advert that was taken down.
  { category: "nachvermietung", pattern: /nachvermietung ab\b[\s\S]{0,200}?\d[\d.,]*\s*[–—-]\s*\d[\d.,]*\s*€/i },
  { category: "deactivated", pattern: /\bdeaktiviert vor\b/i },
  // Fixed-term contract. Loose on purpose: ImmoScout24 titles carry the typo "Befristetet". "unbefristet" and
  // "keine Befristung" do not match. Skipped when the profile accepts fixed-term contracts.
  { category: "fixed_term", pattern: /(?<!un)(?<!keine )befrist/i },
  { category: "furnished_temp", pattern: /(?<!un)möbliert|(?<!un)moebliert|zwischenmiete|untermiete|auf zeit\b|zeitmietvertrag/i },
];

export interface CategoryOptions {
  /** True when the profile accepts fixed-term (befristet) contracts: the fixed_term rule is skipped. */
  allowFixedTerm?: boolean;
}

/** Category options from the profile: fixed-term is allowed only when contract_type lists "befristet". */
export function categoryOptions(profile: Record<string, unknown> | undefined): CategoryOptions {
  const ct = profile?.contract_type;
  return { allowFixedTerm: Array.isArray(ct) && ct.some((c) => String(c).toLowerCase() === "befristet") };
}

export function classifyCategory(title?: string | null, description?: string | null, opts: CategoryOptions = {}): Category {
  const t = title ?? "";
  const all = `${t} ${description ?? ""}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.category === "fixed_term" && opts.allowFixedTerm) continue;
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

/**
 * Card tags are a site's own labels. A student tag ("Für Studierende") becomes the text
 * "Nur für Studierende", which classifyCategory files as `student`. Other tags add nothing.
 */
export function studentTagNote(tags: string[]): string | null {
  return tags.some((t) => /studier|student|azubi/i.test(t)) ? "Nur für Studierende" : null;
}
