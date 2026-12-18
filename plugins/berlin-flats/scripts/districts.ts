// districts.ts — maps Ortsteil names and postcodes to the districts named in config,
// so the district filter does not depend on substring luck.

interface DistrictDef { names: string[]; ranges: Array<[number, number]> }

const DISTRICTS: Record<string, DistrictDef> = {
  "Schöneberg": { names: ["schöneberg", "schoeneberg", "friedenau", "bayerisches viertel", "rote insel"], ranges: [[10777, 10829], [12157, 12161]] },
  "Prenzlauer Berg": { names: ["prenzlauer berg"], ranges: [[10405, 10439]] },
  "Kreuzberg": { names: ["kreuzberg"], ranges: [[10961, 10999]] },
};

// A Bezirk names no Ortsteil. If it could contain a configured district the answer is
// unknown (flag incomplete), never a substring match: "Tempelhof-Schöneberg" is not Schöneberg.
const BEZIRK_CHILDREN: Record<string, string[]> = {
  "mitte": ["Mitte", "Wedding", "Tiergarten", "Moabit"],
  "pankow": ["Prenzlauer Berg", "Pankow", "Weißensee"],
  "friedrichshain-kreuzberg": ["Friedrichshain", "Kreuzberg"],
  "tempelhof-schöneberg": ["Schöneberg", "Friedenau", "Tempelhof", "Mariendorf"],
  "charlottenburg-wilmersdorf": ["Charlottenburg", "Wilmersdorf"],
  "neukölln": ["Neukölln"],
  "treptow-köpenick": ["Treptow", "Köpenick"],
  "steglitz-zehlendorf": ["Steglitz", "Zehlendorf"],
  "reinickendorf": [], "spandau": [], "lichtenberg": [], "marzahn-hellersdorf": [],
};

export type DistrictMatch = "match" | "mismatch" | "unknown";

export function extractPostcode(text: string | null | undefined): string | null {
  const m = (text ?? "").match(/(?<!\d)(1[0-4]\d{3})(?!\d)/);
  return m ? m[1] : null;
}

/** A structured postcode field (string, number, padded, "10827 Berlin") as "10827", else null. */
export function normalizePostcode(value: unknown): string | null {
  return value === null || value === undefined ? null : extractPostcode(String(value));
}

/**
 * A postcode from free ad text, only when written as part of an address ("10827 Berlin").
 * A bare 5-digit number in a description is often a deposit or another area's postcode,
 * and with a postcode list a wrong postcode rejects the listing.
 */
export function extractAddressPostcode(text: string | null | undefined): string | null {
  const m = (text ?? "").match(/(?<!\d)(1[0-4]\d{3})\s+Berlin\b/i);
  return m ? m[1] : null;
}

/** Strip postcode and "Berlin" noise and collapse a doubled name ("Schöneberg Schöneberg"). */
export function cleanDistrict(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.replace(/\d{5}/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/^berlin\b[\s,-]*/i, "").replace(/[\s,-]*\bberlin$/i, "").trim() || "Berlin";
  const words = s.split(" ");
  if (words.length % 2 === 0) {
    const h = words.length / 2;
    if (words.slice(0, h).join(" ").toLowerCase() === words.slice(h).join(" ").toLowerCase()) s = words.slice(0, h).join(" ");
  }
  return s;
}

/**
 * The location text a Chrome recipe reads off a search card (the text before ", Berlin") carries
 * more than the district: a street ("Hauptstr. 158, Schöneberg"), the floor ("Geschoss EG/1",
 * "3. Geschoss", "5 Geschosse"), availability ("frei ab sofort") and an energy class ("C", "A+").
 * Returns the district alone. Only for card text: HTTP sources give a clean district field.
 */
export function cleanCardLocation(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.split(",").pop()!.trim();
  // Greedy prefix: strips through the last floor or availability token on the card.
  s = s.replace(/^.*(?:Geschoss\s*(?:EG|UG|DG|-?\d+)\s*\/\s*\d+|\d+\.\s*Geschoss|\d+\s*Geschosse|frei ab (?:sofort|\d{1,2}\.\d{1,2}\.\d{2,4})|\d+(?:,\d+)?\s*(?:m²|Zimmer))\s*/i, "");
  s = s.replace(/^(?:[A-H]\+{0,3}|EG)\s+/, "");
  return s.trim() || null;
}

function inRange(pc: number, def: DistrictDef): boolean {
  return def.ranges.some(([a, b]) => pc >= a && pc <= b);
}

/**
 * With a postcode list, the listing's postcode decides. A listing without one can still be
 * rejected by its district name, but never confirmed: a district holds both target and
 * excluded postcodes, so a name match becomes "unknown" (kept, flagged incomplete).
 */
export function matchDistrict(
  configured: string[] | undefined,
  l: { district?: string | null; postcode?: string | null },
  postcodes?: string[],
): DistrictMatch {
  if (postcodes?.length) {
    const pc = normalizePostcode(l.postcode);
    if (pc) return postcodes.includes(pc) ? "match" : "mismatch";
    return matchDistrict(configured, l) === "mismatch" ? "mismatch" : "unknown";
  }
  if (!configured?.length) return "match";
  const pc = l.postcode ? parseInt(l.postcode, 10) : NaN;
  const known = configured.filter((d) => DISTRICTS[d]);
  if (!isNaN(pc) && known.length === configured.length) {
    return known.some((d) => inRange(pc, DISTRICTS[d])) ? "match" : "mismatch";
  }
  const text = (l.district ?? "").trim().toLowerCase();
  if (!text || text === "berlin") return "unknown";
  const children = BEZIRK_CHILDREN[text];
  if (children) {
    const cfg = configured.map((d) => d.toLowerCase());
    if (cfg.includes(text)) return "match";
    return children.some((c) => configured.some((d) => d.toLowerCase() === c.toLowerCase())) ? "unknown" : "mismatch";
  }
  const hit = configured.some((d) => {
    const names = DISTRICTS[d]?.names ?? [d.toLowerCase()];
    return names.some((n) => text.includes(n));
  });
  return hit ? "match" : "mismatch";
}
