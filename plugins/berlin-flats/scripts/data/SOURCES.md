# Data sources

## berlin-postcodes.json

Berlin postcode outlines used by `scripts/is24-shape.ts` to build ImmoScout24 drawn-area searches.

- **Source:** "Postleitzahlen", Berlin geodata infrastructure (gdi.berlin.de), record `e866ac77-5d1b-33a4-b8e9-b1d20692a72b`. Record page: https://gdi.berlin.de/geonetwork/srv/api/records/e866ac77-5d1b-33a4-b8e9-b1d20692a72b
- **Download used (2026-12-19):** WFS, 193 features, GeoJSON in EPSG:4326: https://gdi.berlin.de/services/wfs/postleitzahlen?service=WFS&version=2.0.0&request=GetFeature&typeNames=postleitzahlen:postleitzahlen&outputFormat=application/json&srsName=EPSG:4326
- **Licence:** Creative Commons Attribution 3.0 Germany (CC BY 3.0 DE): https://creativecommons.org/licenses/by/3.0/de/
- **Attribution (verbatim):** Amt für Statistik Berlin-Brandenburg 2026 / Postleitzahlen

### Changes made to the data

- Reduced to one outline per postcode: the outer ring of the largest polygon (islands and holes dropped).
- Simplified with Douglas-Peucker at a tolerance of 0.001° (about 70-110 m in Berlin).
- Coordinates stored as `[lat, lng]`, rounded to 5 decimals; the ring is open (closing point dropped).
- Properties reduced to the postcode (the object key); the `finhalt` area attribute is dropped.

Regenerate with `scripts/data/build-postcodes.ts` (a one-off tool, not run by tests).
