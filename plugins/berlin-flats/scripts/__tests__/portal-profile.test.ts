import { describe, expect, test } from "bun:test";
import { loadPortalProfile } from "../portal-profile.ts";

describe("loadPortalProfile", () => {
  test("parses the real kleinanzeigen.yaml profile and exposes detail field baselines", () => {
    const profile = loadPortalProfile("kleinanzeigen");
    expect(profile.portal).toBe("kleinanzeigen");
    expect(profile.extraction.detail?.expected_field_count).toBe(7);
    expect(profile.extraction.detail?.fields?.title.presence_rate).toBe(1.0);
    expect(profile.extraction.detail?.fields?.sqm.presence_rate).toBe(0.70);
  });

  test("throws a clear error for a portal with no profile file", () => {
    expect(() => loadPortalProfile("not-a-real-portal")).toThrow();
  });
});

describe("municipal portal profiles", () => {
  for (const portal of ["degewo", "gesobau", "wbm"]) {
    test(`${portal}.yaml parses, is verified 2026-12-17 and declares its detail baselines`, () => {
      const profile = loadPortalProfile(portal) as ReturnType<typeof loadPortalProfile> & { last_verified?: unknown; legal?: { robots_allows_listings?: boolean } };
      expect(profile.portal).toBe(portal);
      expect(String(profile.last_verified).slice(0, 10)).toBe("2026-12-17");
      expect(profile.legal?.robots_allows_listings).toBe(true);
      const fields = profile.extraction.detail?.fields ?? {};
      for (const f of ["title", "cold_rent", "sqm", "rooms"]) expect(fields[f]?.presence_rate).toBeGreaterThan(0);
      expect(profile.extraction.detail?.expected_field_count).toBe(Object.keys(fields).length);
    });
  }
});
