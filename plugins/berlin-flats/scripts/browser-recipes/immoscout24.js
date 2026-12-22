// Recipe: ImmoScout24 search results. Runs in the page via javascript_tool, unmodified.
// Reads the DOM only: no network calls, no clicks, no changes to the page.
//
// Output protocol (javascript_tool truncates a return value at about 1000 characters):
//   1st call  -> {"portal","status":"ok|empty|blocked","reason","count"}   (rows are kept in window.__bf)
//   next calls of `window.__bfNext()` -> a JSON array of the next rows that fit in 900 characters,
//                                         "[]" once all rows were handed out.
// Rows are RawListing objects. The card text sits in `description` so the shared category
// filters apply; `spillover` marks cards under "Weitere Treffer in angrenzenden Regionen"
// (ingest drops them). The URL is rebuilt from the expose id and carries no query string.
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
    return JSON.stringify({ portal: "immoscout24", status, reason: reason || null, count: rows.length });
  };
  const bodyText = (document.body && document.body.innerText) || "";
  if (!document.querySelector('a[href*="/expose/"]')) {
    if (/Ich bin kein Roboter|captcha|Zugriff verweigert|Access denied/i.test(bodyText.slice(0, 3000))) return finish("blocked", [], "bot check");
    if (/\/(anmelden|login)\b/i.test(location.pathname)) return finish("blocked", [], "login wall");
  }

  const num = (s) => parseFloat(String(s).replace(/\./g, "").replace(",", "."));
  const headingRe = /Weitere Treffer in angrenzenden Regionen/i;
  const links = Array.from(document.querySelectorAll('a[href*="/expose/"]'));
  const heading = Array.from(document.querySelectorAll("h1,h2,h3,h4,div,span,p"))
    .find((el) => headingRe.test(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ")));
  const after = (a) => !!heading && !!(heading.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
  const idOf = (a) => { const m = (a.getAttribute("href") || "").match(/\/expose\/(\d+)/); return m ? m[1] : null; };
  const inArea = new Set(links.filter((a) => !after(a)).map(idOf));
  const seen = new Set();
  const coldPrice = new URLSearchParams(location.search).get("pricetype") === "rentpermonth";
  const rows = [];
  for (const a of links) {
    const id = idOf(a);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    let node = a;
    let text = (node.innerText || "").replace(/\s+/g, " ").trim();
    // Climb until the text holds the price, never into a parent that wraps another card.
    while ((text.length <= 60 || !text.includes("€")) && node.parentElement &&
           !["BODY", "HTML"].includes(node.parentElement.tagName) &&
           Array.from(node.parentElement.querySelectorAll('a[href*="/expose/"]')).every((x) => (x.getAttribute("href") || "").includes(id))) {
      node = node.parentElement;
      text = (node.innerText || "").replace(/\s+/g, " ").trim();
    }
    text = text.replace(/Folie \d+ von \d+\s*/g, "");
    const price = text.match(/(\d[\d.]*(?:,\d+)?)(\s*[–—-]\s*\d[\d.]*(?:,\d+)?)?\s*€/);
    const sqm = text.match(/(\d+(?:,\d+)?)\s*m²/);
    const rooms = text.match(/(\d+(?:,\d+)?)\s*Zi\./);
    const loc = text.match(/Zi\.\s*(.+?),\s*Berlin/);
    const head = (price ? text.slice(0, price.index) : text).trim() || text;
    rows.push({
      portal: "immoscout24",
      external_id: id,
      url: "https://www.immobilienscout24.de/expose/" + id,
      title: head.slice(0, 160),
      // Built searches filter on pricetype=calculatedtotalrent (card price = warm rent); saved
      // searches use pricetype=rentpermonth (card price = Kaltmiete).
      ...(coldPrice
        ? { cold_rent: price && !price[2] ? num(price[1]) : null }
        : { warm_rent: price && !price[2] ? num(price[1]) : null }),
      sqm: sqm ? num(sqm[1]) : null,
      rooms: rooms ? num(rooms[1]) : null,
      district: loc ? loc[1].trim() : null,
      // The card text after the title: price (or range), size, rooms, location.
      description: text.slice(head.length).trim().slice(0, 160),
      ...(after(a) && !inArea.has(id) ? { spillover: true } : {}),
    });
  }
  return finish(rows.length ? "ok" : "empty", rows);
})()
