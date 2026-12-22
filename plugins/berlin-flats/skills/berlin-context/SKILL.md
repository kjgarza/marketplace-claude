---
name: Berlin Rental Context
description: This skill should be used when making any decision about Berlin rental listings — pricing, legality, district quality, Mietspiegel. Provides Berlin 2024 rental law essentials and market context for scam detection, scoring, and messaging.
user-invocable: false
---

## Rental Law Essentials

- **Kaution**: Max 3 months cold rent (§551 BGB). More = illegal. Hard scam signal.
- **Provision**: Since 2015 (Bestellerprinzip), broker fees go to whoever commissioned the broker. Landlord-commissioned brokers cannot legally pass fees to tenant.
- **Mietpreisbremse**: Active in Berlin. New rents must not exceed Mietspiegel + 10% (exceptions: new builds post-2014, major renovations).
- **Staffelmiete**: Annual steps must be in writing upfront. No legal cap on steps but Mietpreisbremse applies to the starting rent.
- **Indexmiete**: Rent tied to national CPI. Legal but protects against spike risk.
- **WBS**: Social housing permit. Not applicable to Kristian.

## Berlin 2024 Mietspiegel (cold rent €/sqm, approximate medians)

Same values as `scripts/mietspiegel.ts`, which computes the scores; a test keeps the two equal.

| District | Median |
|----------|--------|
| Mitte | 15.5 |
| Prenzlauer Berg | 14.8 |
| Friedrichshain | 14.2 |
| Kreuzberg | 13.9 |
| Neukölln | 11.8 |
| Charlottenburg | 14.0 |
| Schöneberg | 13.5 |
| Tempelhof | 11.2 |
| Any other district | 13.0 |

**Price >35% below median = suspicious. Price >50% below median = almost certainly scam.**

## District Character

| District | Character | Demand | Notes |
|----------|-----------|--------|-------|
| Mitte | Touristy, central, mixed | Very High | Best transport, expensive |
| Prenzlauer Berg | Family, Altbau-heavy, quiet | High | Most Altbau density in Berlin |
| Friedrichshain | Young, creative, nightlife | High | Good value vs PB |
| Kreuzberg | Multicultural, artist | High | Variable block-by-block |
| Neukölln-Nord | Up-and-coming, affordable | Medium-High | Good value, Schillerkiez area |

## Portal Scam Rates (approximate)

| Portal | Scam Rate | Notes |
|--------|-----------|-------|
| Kleinanzeigen | 15–20% | Highest; private landlords, no moderation |
| ImmoScout24 | 3–5% | Mostly agency premium scams |
| Immowelt | 5% | Similar to IS24 |
| Inberlin/Genossenschaften | <1% | Near-zero; managed housing |

## Timing

- Berlin listings for quality flats go in 2–4 hours. Speed matters.
- ImmoScout: continuous updates. Kleinanzeigen: continuous. Inberlin: weekday mornings.
- Contract type: always request unbefristet (unlimited). Avoid Zwischenmiete unless explicitly acceptable.
