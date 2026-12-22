// Recipe: open one of the user's Immowelt saved searches, from
// https://www.immowelt.de/nutzerportal/gespeicherte-suchen. Runs in the page via javascript_tool, unmodified.
//
// The search URL never leaves the page: the recipe navigates to it itself and returns only labels.
// (The Chrome extension redacts URLs with a query string in returned values; this keeps it that way.)
// Its one action is following a saved search's own results link (/classified-search on this host).
// It never clicks, types, saves, edits or deletes anything.
//
// Cards: elements with data-testid exactly "av-ssap-AlertPage-WLAlert[n]" (checked live 2026-12-19);
// each holds one /classified-search link; the label is the card's locations summary ("10963 (+5)").
//
// Protocol:
//   window.__bfOpen unset -> {"portal","kind":"saved-list","status":"ok|empty|blocked","reason","count","labels"}
//   window.__bfOpen = n   -> {"portal","kind":"saved-open","status":"navigating|error","reason","index","label"};
//                            the page then loads search n's results. __bfOpen is cleared.
(() => {
  const portal = "immowelt";
  const out = (o) => JSON.stringify({ portal, ...o });
  const index = window.__bfOpen;
  delete window.__bfOpen;
  if (location.hostname !== "www.immowelt.de" || /\/(login|anmelden)\b/i.test(location.pathname)) {
    return out({ kind: "saved-list", status: "blocked", reason: "login wall", count: 0, labels: [] });
  }
  const cards = Array.from(document.querySelectorAll('[data-testid^="av-ssap-AlertPage-WLAlert["]'))
    .filter((e) => /^av-ssap-AlertPage-WLAlert\[\d+\]$/.test(e.getAttribute("data-testid") || ""));
  const entries = [];
  for (const c of cards) {
    const a = c.querySelector('a[href*="/classified-search"]');
    if (!a) continue;
    const u = new URL(a.getAttribute("href"), location.href);
    if (u.hostname !== "www.immowelt.de" || u.pathname !== "/classified-search") continue;
    const locEl = c.querySelector('[data-testid$="-SavedSearchCard-Description-Locations"]');
    const titleEl = c.querySelector('[data-testid$="-SavedSearchCard-Header-Title"]');
    const label = ((locEl && locEl.innerText) || (titleEl && titleEl.innerText) || "").replace(/\s+/g, " ").trim().slice(0, 80);
    entries.push({ label, href: u.href });
  }
  if (index === undefined || index === null) {
    if (!entries.length) {
      const bodyText = ((document.body && document.body.innerText) || "").slice(0, 3000);
      if (/captcha|Ich bin kein Roboter|Zugriff verweigert|Access denied|Just a moment/i.test(bodyText)) return out({ kind: "saved-list", status: "blocked", reason: "bot check", count: 0, labels: [] });
      if (/Anmelden|Einloggen/i.test(bodyText) && !/Abmelden/i.test(bodyText)) return out({ kind: "saved-list", status: "blocked", reason: "login wall", count: 0, labels: [] });
      return out({ kind: "saved-list", status: "empty", reason: "no saved searches on the page", count: 0, labels: [] });
    }
    return out({ kind: "saved-list", status: "ok", reason: null, count: entries.length, labels: entries.map((e) => e.label) });
  }
  const e = entries[Number(index)];
  if (!e) return out({ kind: "saved-open", status: "error", reason: `no saved search ${index}`, index, label: null });
  // Return first, then navigate, so the result reaches the caller before the page unloads.
  setTimeout(() => location.assign(e.href), 50);
  return out({ kind: "saved-open", status: "navigating", reason: null, index: Number(index), label: e.label });
})()
