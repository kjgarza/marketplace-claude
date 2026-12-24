# berlin-flats

Finds Berlin rental flats, filters out scams and mismatches, ranks the rest against your criteria,
and helps you contact landlords and apply. You review every flat and send every message yourself.

## Which one do I use?

| I want to... | Use |
|---|---|
| Set or change my search criteria | `/berlin-flats:init` |
| Search every portal, while I'm at the computer | the `flat-hunter` agent: "find me flats on all portals" |
| Search only the portals that don't need Chrome | `/berlin-flats:hunt` |
| Search with my ImmoScout24 and Immowelt alerts | `/berlin-flats:hunt-browser` |
| Review the flats that were found | `/berlin-flats:triage` |
| Get a full opinion on one flat | `/berlin-flats:assess <id or url>` |
| Write to landlords, or record what they answered | `/berlin-flats:follow-up [id]` |
| Check my documents and draft a cover letter | `/berlin-flats:prepare-application <id>` |
| Know how the search is going and what to do next | the `flat-owner` agent: "how is the flat search going?" |

You never pick a skill yourself. The plugin's five skills are background knowledge (rental law, scam
patterns, tone) that the commands and agents load when they need it.

### The three ways to search

| | `hunt` | `hunt-browser` | `flat-hunter` |
|---|---|---|---|
| Portals | Kleinanzeigen, degewo, GESOBAU, WBM | ImmoScout24, Immowelt, inberlinwohnen | All of them |
| Uses your saved searches (alerts) | No | Yes, on ImmoScout24 and Immowelt | Yes, through the Chrome sweep |
| Needs you at the computer, with Chrome | No | Yes | Yes |
| Gives doubtful listings a second scam check | Yes | No, `triage` does it | Yes |
| Afterwards | Opens the triage board | Run `/berlin-flats:triage` | Reports the best flats and how to open the board |

`hunt-browser` opens the saved searches in your logged-in Chrome. If they are missing, blocked or
empty, it rebuilds the search from your postcodes, then from your districts. It does not read alert
e-mails.

## Getting started

You need [Bun](https://bun.sh). The Chrome sweep also needs the Claude in Chrome extension, allowed on
`immobilienscout24.de`, `immowelt.de` and `inberlinwohnen.de`, and you logged in to the first two.

```
/plugin marketplace add kjgarza/marketplace-claude
/plugin install berlin-flats@marketplace-claude
/berlin-flats:init
```

Then the usual round is:

1. **Search** with `flat-hunter`, or with `/berlin-flats:hunt` for a quick one.
2. **Decide** on the board (`/berlin-flats:triage`): accept, reject or snooze each flat.
3. **Contact** the accepted ones. `/berlin-flats:follow-up` drafts the messages; you send them.
4. **Apply** after a viewing with `/berlin-flats:prepare-application <id>`.

Your settings and data live in `~/.claude/berlin-flats/`, so plugin updates never touch them.

## Limits

- **Nothing is sent for you.** No messages, forms, uploads, new accounts or CAPTCHA solving.
- **Nothing runs on its own.** New flats appear only when you start a search. A scheduled job exists in
  the repository but is not installed.
- **Failures are only shown, not announced.** Check the footer after a search for portals that failed.
- **Rent comparisons are approximate.** One median per district, labelled 2024.

## More

- [docs/reference.md](docs/reference.md): all settings, scripts, the board, contact deadlines, how it works
- [CLAUDE.md](CLAUDE.md): for changing the plugin's code
- [PRFAQ.md](PRFAQ.md): where the plugin is heading, not what it does today

Postcode outlines: Amt für Statistik Berlin-Brandenburg 2026 / Postleitzahlen,
[CC BY 3.0 DE](https://creativecommons.org/licenses/by/3.0/de/). Details and changes:
`scripts/data/SOURCES.md`.
