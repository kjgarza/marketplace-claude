---
name: home-control
description: "This skill should be used when the user wants to control smart home devices — lights, speakers, Spotify or radio playback, spoken announcements, or scenes. Triggers on phrases like 'turn on the lights', 'play some jazz', 'play Japanese jazz on Spotify in Motz', 'move the music to the kitchen', 'announce dinner is ready', 'say X on the speakers', 'dim the lights', 'stop the music', 'goodnight', 'movie mode', 'what's playing', or any reference to Yeelight bulbs, Google Cast / Google Home speakers, Spotify, or SomaFM radio."
argument-hint: "natural language command (e.g., 'play jazz in the living room')"
allowed-tools: ["Bash", "Read", "Bash(uv:*)", "Bash(python3:*)"]
model: "haiku"
---

# Home Control

Control Yeelight bulbs, Google Cast speakers (Google Home / Nest Minis and groups) and Spotify playback with the bundled `scripts/home.py`.

## Running the CLI

All commands print JSON. Run from the skill's scripts directory (the base directory is given above as "Base directory for this skill"):

```bash
cd <base-directory>/scripts
uv run home.py <command> ...
```

`uv run` installs `pychromecast` from the script's inline metadata, so it works whichever Python is active. If `uv` is missing, install it (`brew install uv`) or run `bash setup.sh` once and use `python3 home.py` instead.

## Commands

### Discover and status
```bash
uv run home.py discover            # full scan (10 s), refreshes the 30-min cache
uv run home.py status [--cached]
```
If `discover` returns an `errors` field, report it: an empty device list with errors means the scan failed, not that there are no devices.

### Lights
```bash
uv run home.py lights --device NAME --action {on,off,toggle,brightness,ct} [--value N]
```
- `--device`: fuzzy name or `all-lights`; `brightness` 1-100; `ct` 1700-6500 K (lower = warmer)

### Cast speakers (SomaFM radio, direct URLs)
```bash
uv run home.py cast --device NAME --action {play,stop,pause,volume,status} [--stream GENRE] [--url URL] [--volume N]
```
- `--device`: fuzzy name, a group name, or `all-speakers` (targets the groups)
- `--stream`: genre keyword mapped to a SomaFM AAC stream; `--url` must be HTTP, not HTTPS

### Spotify (Spotify Connect via the Web API)
```bash
uv run home.py spotify                                   # what's playing, on which device
uv run home.py spotify --action devices
uv run home.py spotify --action play --query "japanese jazz" --device motz
uv run home.py spotify --action play --uri spotify:playlist:ID [--device NAME]
uv run home.py spotify --action transfer --device kitchen  # move current playback
uv run home.py spotify --action {pause,resume,next,previous}
uv run home.py spotify --action volume --volume 30 [--device NAME]
```
- `--query` searches playlists and plays the top result; report the playlist name it returns.
- `--uri` takes `spotify:` URIs or `open.spotify.com` links.
- First-time setup (developer app, client ID, login): see `references/spotify-setup.md`. A `not logged in` or `no Spotify client ID` error means setup is incomplete; follow that file.
- `no Spotify device matching`: Spotify lists a Cast speaker or group only while it holds a Spotify session. It drops off once something else takes the speaker over (radio, `say`, another app) or it idles. Tell the user to wake it: pick it in Spotify's device menu, or say "Hey Google, play <music> on Spotify on <speaker>". Then retry. The error lists the devices that are available now.

### Spoken announcements
```bash
uv run home.py say --device NAME --text "Dinner is ready" [--voice Samantha]
```
Renders speech with macOS `say` and plays it on the speaker over the LAN. macOS only. It takes over the speaker: whatever was playing there stops, and a Spotify session on that speaker (or a group it belongs to) ends, so Spotify cannot simply resume there. Warn the user before announcing over music they are listening to.

## Known devices

| Name | Type | Notes |
|---|---|---|
| Kitchen speaker | Google Home Mini | Individual speaker |
| Living Room speaker | Google Nest Mini | Individual speaker |
| Master Room speaker old | Google Home Mini | Individual speaker |
| Living Room TV 2 | Chromecast | TV, may not play audio-only |
| **Motz** | **Cast Group** | Multi-room group — preferred for "play everywhere" |
| **SoundedX** | **Cast Group** | Multi-room group |

For "everywhere" or "all speakers", target a group (Motz) rather than each speaker in turn: groups keep rooms in sync. For one room, target that speaker by name.

## Workflow

1. **Parse intent** into one or more actions (lights, music, announcement, scene). Compound requests ("play jazz and dim the lights") become several CLI calls.
2. **Pick the music source.** Default to Spotify when the user says Spotify or names an artist, album, track or playlist. Use SomaFM (`cast --stream`) for generic radio requests ("play some ambient") when Spotify is not mentioned, or when Spotify setup is incomplete.
3. **Resolve genres autonomously.** If a SomaFM genre is unknown, pick the closest channel from `references/somafm-channels.md` (subgenre, then mood, then era), play it and say which one. Never ask the user to choose.
4. **Run the command** and read the JSON.
5. **Report briefly** ("Playing Tokyo Jazz Bar on Motz"). On an error, state it and the fix from Troubleshooting.

## Scene presets

| Phrase | Commands |
|---|---|
| "goodnight", "bedtime" | `lights --device all-lights --action off`; `spotify --action pause`; `cast --device all-speakers --action stop` |
| "movie mode" | `lights --device all-lights --action brightness --value 15`; `lights --device all-lights --action ct --value 2700` |
| "reading mode" | `lights --device all-lights --action brightness --value 80`; `lights --device all-lights --action ct --value 4000` |
| "focus", "work mode" | `lights --device all-lights --action brightness --value 100`; `lights --device all-lights --action ct --value 5000`; `spotify --action pause` |
| "relax", "chill" | `lights --device all-lights --action brightness --value 40`; `lights --device all-lights --action ct --value 2700`; `cast --device all-speakers --action play --stream ambient` |

## SomaFM genre keywords

Full list in `references/somafm-channels.md`. Common: jazz/lounge → Secret Agent; ambient/chill → Groove Salad; soul/funk → Sonic Universe; metal → Metal; electronic → cliqhop; folk → Folk Forward; 80s → Underground 80s; country → Boot Liquor; space → Space Station; drone → Drone Zone.

## Troubleshooting

- **`discover` finds no Cast devices**: check its `errors` field. `pychromecast not installed` → use `uv run` (or `bash setup.sh`). No errors but no devices → the Mac is not on the speakers' network.
- **Cast device not found**: run `discover` to refresh the cache, then retry. A device that is unplugged or asleep can take a second scan.
- **Radio or `say` plays nothing**: the command switches the speaker to Cast's default media app first, which ends a Spotify session on that speaker. Stream URLs must be HTTP AAC (built-in SomaFM URLs already are).
- **Spotify `403` on play/transfer**: playback control needs Spotify Premium.
- **Yeelight connection refused**: enable "LAN Control" for each bulb in the Yeelight app.
