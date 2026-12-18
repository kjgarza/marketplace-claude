// Recipe: Immowelt search results. Runs in the page via javascript_tool, unmodified.
// Reads the DOM only: no network calls, no clicks, no changes to the page.
//
// Output protocol (javascript_tool truncates a return value at about 1000 characters):
//   1st call  -> {"portal","status":"ok|empty|blocked","reason","count"}   (rows are kept in window.__bf)
//   next calls of `window.__bfNext()` -> a JSON array of the next rows that fit in 900 characters,
//                                         "[]" once all rows were handed out.
// Rows are RawListing objects. The card states Kaltmiete or Warmmiete; it is stored as the rent it names.
// Cards labelled Tauschwohnung are dropped here (swap offers are never flats to rent).
(() => {
  const finish = (status, rows, reason) => {
    window.__bf = { rows, i: 0 };
    window.__bfNext = () => {
      const s = window.__bf; const pick = []; let size = 2;
      while (s.i < s.rows.length) {
        const len = JSON.stringify(s.rows[s.i]).length + 1;
        if (pick.length && size + len > 900) break;
        pick.push(s.rows[s.i++]); size += len;
      }
      return JSON.stringify(pick);
    };
    return JSON.stringify({ portal: "immowelt", status, reason: reason || null, count: rows.length });
  };
  const cards = Array.from(document.querySelectorAll('[data-testid="serp-core-classified-card-testid"]'));
  if (!cards.length) {
    const bodyText = ((document.body && document.body.innerText) || "").slice(0, 3000);
    if (/captcha|Ich bin kein Roboter|Zugriff verweigert|Access denied|Just a moment|Pardon Our Interruption/i.test(bodyText)) return finish("blocked", [], "bot check");
    if (/\/(login|anmelden)\b/i.test(location.pathname)) return finish("blocked", [], "login wall");
    return finish("empty", [], "no result cards on the page");
  }
  const num = (s) => parseFloat(String(s).replace(/\./g, "").replace(",", "."));
  const seen = new Set();
  const rows = [];
  for (const c of cards) {
    const a = c.querySelector('a[href*="/expose/"]');
    if (!a) continue;
    const path = (a.getAttribute("href") || "").split("?")[0].replace(/^https?:\/\/[^/]+/, "");
    const id = path.split("/").filter(Boolean).pop();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const text = (c.innerText || "").replace(/\s+/g, " ").trim();
    if (/Tauschwohnung/i.test(text)) continue;
    const priceEl = c.querySelector('[data-testid="cardmfe-price-testid"]');
    const priceText = ((priceEl && priceEl.innerText) || "").replace(/\s+/g, " ");
    const price = priceText.match(/(\d[\d.]*(?:,\d+)?)\s*€\s*(Kaltmiete|Warmmiete)?/);
    const rooms = text.match(/(\d+(?:,\d+)?)\s*Zimmer/);
    const sqm = text.match(/(\d+(?:,\d+)?)\s*m²/);
    const addr = text.match(/([^,·]+),\s*Berlin\s*\((\d{5})\)/);
    // The text before ", Berlin (zip)" can carry the floor ("Geschoss 2/2", "3. Geschoss") and an energy class letter.
    const district = addr ? addr[1].replace(/^.*(?:Geschoss\s*\d+\/\d+|\d+\.\s*Geschoss)\s*/, "").replace(/^\s*[A-H]\s+/, "").trim() : null;
    const rent = price ? num(price[1]) : null;
    rows.push({
      portal: "immowelt",
      external_id: id,
      url: "https://www.immowelt.de/expose/" + id,
      title: ((a.getAttribute("title") || "").trim() || "Wohnung zur Miete").slice(0, 140),
      cold_rent: rent !== null && !(price[2] === "Warmmiete") ? rent : null,
      warm_rent: rent !== null && price[2] === "Warmmiete" ? rent : null,
      rooms: rooms ? num(rooms[1]) : null,
      sqm: sqm ? num(sqm[1]) : null,
      district: district || null,
      postcode: addr ? addr[2] : null,
    });
  }
  return finish(rows.length ? "ok" : "empty", rows);
})()
