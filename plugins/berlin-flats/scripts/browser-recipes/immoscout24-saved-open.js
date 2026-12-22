// Recipe: open one of the user's ImmoScout24 saved searches, from
// https://www.immobilienscout24.de/savedsearch/myscout/manage. Runs in the page via javascript_tool, unmodified.
//
// The search URL never leaves the page: the results control is a button, so the recipe clicks it
// in the page and returns only labels. (The Chrome extension redacts URLs with a query string in
// returned values; this keeps it that way.) Its one action is that click on a saved search's own
// "N Ergebnisse anzeigen" control, which loads the results in the same tab (checked live
// 2026-12-19). It never touches the notification toggle, edit or delete controls.
//
// An entry is the smallest ancestor of a results control that holds no other results control: a
// looser match would span two saved searches and open the wrong one.
//
// Protocol:
//   window.__bfOpen unset -> {"portal","kind":"saved-list","status":"ok|empty|blocked","reason","count","labels"}
//   window.__bfOpen = n   -> {"portal","kind":"saved-open","status":"navigating|error","reason","index","label"};
//                            the page then loads search n's results. __bfOpen is cleared.
(() => {
  const portal = "immoscout24";
  const out = (o) => JSON.stringify({ portal, ...o });
  const index = window.__bfOpen;
  delete window.__bfOpen;
  const RESULTS = /^\s*[\d.]+\s+Ergebnisse?\s+anzeigen\s*$/i;
  if (location.hostname !== "www.immobilienscout24.de" || !location.pathname.startsWith("/savedsearch/")) {
    return out({ kind: "saved-list", status: "blocked", reason: "login wall", count: 0, labels: [] });
  }
  const controls = Array.from(document.querySelectorAll("button, a")).filter((b) => RESULTS.test(b.innerText || ""));
  const isControl = (el) => controls.includes(el);
  const entries = controls.map((b) => {
    let node = b;
    while (node.parentElement && !["BODY", "HTML"].includes(node.parentElement.tagName) &&
           Array.from(node.parentElement.querySelectorAll("button, a")).filter(isControl).length === 1) {
      node = node.parentElement;
    }
    const lines = (node.innerText || "").split("\n").map((l) => l.trim()).filter(Boolean);
    const title = lines.find((l) => /^Mietwohnungen|^Wohnungen|^Häuser/i.test(l)) || lines[0] || "";
    return { control: b, label: title.replace(/\s+/g, " ").slice(0, 80) };
  });
  if (index === undefined || index === null) {
    if (!entries.length) {
      const bodyText = ((document.body && document.body.innerText) || "").slice(0, 3000);
      if (/Ich bin kein Roboter|captcha|Zugriff verweigert|Access denied/i.test(bodyText)) return out({ kind: "saved-list", status: "blocked", reason: "bot check", count: 0, labels: [] });
      if (/Anmelden|Einloggen/i.test(bodyText) && !/Abmelden|Mein Konto/i.test(bodyText)) return out({ kind: "saved-list", status: "blocked", reason: "login wall", count: 0, labels: [] });
      return out({ kind: "saved-list", status: "empty", reason: "no saved searches on the page", count: 0, labels: [] });
    }
    return out({ kind: "saved-list", status: "ok", reason: null, count: entries.length, labels: entries.map((e) => e.label) });
  }
  const e = entries[Number(index)];
  if (!e) return out({ kind: "saved-open", status: "error", reason: `no saved search ${index}`, index, label: null });
  // Return first, then click, so the result reaches the caller before the page unloads.
  setTimeout(() => e.control.click(), 50);
  return out({ kind: "saved-open", status: "navigating", reason: null, index: Number(index), label: e.label });
})()
