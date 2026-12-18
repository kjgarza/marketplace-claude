// Recipe: inberlinwohnen Wohnungsfinder (all seven Landeseigenen). Runs in the page via javascript_tool, unmodified.
// Reads the DOM only (the Livewire `wire:snapshot` attributes of the result cards): no network calls,
// no clicks, no changes to the page.
//
// Output protocol (javascript_tool truncates a return value at about 1000 characters):
//   1st call  -> {"portal","status":"ok|empty|blocked","reason","count"}   (rows are kept in window.__bf)
//   next calls of `window.__bfNext()` -> a JSON array of the next rows that fit in 900 characters,
//                                         "[]" once all rows were handed out.
// Rows are RawListing objects; `url` is the deeplink to the landlord's own expose (ingest checks the host).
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
    return JSON.stringify({ portal: "inberlinwohnen", status, reason: reason || null, count: rows.length });
  };
  const bodyText = (document.body && document.body.innerText) || "";
  const snaps = Array.from(document.querySelectorAll("[wire\\:snapshot]"));
  if (!snaps.length) {
    if (/Ich bin kein Roboter|captcha|Zugriff verweigert|Access denied|Just a moment/i.test(bodyText.slice(0, 3000))) return finish("blocked", [], "bot check");
    if (/\/(login|anmelden)\b/i.test(location.pathname)) return finish("blocked", [], "login wall");
    return finish("empty", [], "no result cards on the page");
  }
  const num = (s) => (s == null || s === "" ? null : parseFloat(String(s).replace(/\./g, "").replace(",", ".")));
  const seen = new Set();
  const rows = [];
  for (const el of snaps) {
    let data;
    try { data = JSON.parse(el.getAttribute("wire:snapshot")); } catch (e) { continue; }
    const items = data && data.data && Array.isArray(data.data.item) ? data.data.item : [];
    for (const it of items) {
      if (!it || typeof it !== "object" || !("id" in it) || !it.deeplink || seen.has(it.id)) continue;
      seen.add(it.id);
      const addr = Array.isArray(it.address) ? it.address : [];
      const pick = (k) => { const a = addr.find((x) => x && typeof x === "object" && k in x); return a ? a[k] : null; };
      rows.push({
        portal: "inberlinwohnen",
        external_id: String(it.id),
        url: it.deeplink,
        title: String(it.title || "").trim().slice(0, 140),
        rooms: num(it.rooms),
        sqm: num(it.area),
        cold_rent: num(it.rentNet),
        warm_rent: typeof it.rentGross === "number" ? it.rentGross : num(it.rentGross),
        district: pick("district"),
        postcode: pick("zipCode"),
        published_at: it.createdAt || null,
        available_from: it.occupationDate || null,
        ...((it.wbs === true || it.wbsRequired === true || /\bWBS\b/i.test(it.title || "")) ? { wbs: true } : {}),
      });
    }
  }
  return finish(rows.length ? "ok" : "empty", rows);
})()
