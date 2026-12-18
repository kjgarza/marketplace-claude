---
name: home-control
description: "This skill should be used when the user wants to control smart home devices — lights, speakers, Spotify or radio playback, spoken announcements, or scenes. Triggers on phrases like 'turn on the lights', 'play some jazz', 'play Japanese jazz on Spotify in the living room', 'move the music to the kitchen', 'announce dinner is ready', 'say X on the speakers', 'dim the lights', 'stop the music', 'goodnight', 'movie mode', 'what's playing', or any reference to Yeelight bulbs, Google Cast / Google Home speakers, Spotify, or SomaFM radio."
argument-hint: "natural language command (e.g., 'play jazz in the living room')"
allowed-tools: ["Bash", "Read", "Bash(uv:*)", "Bash(python3:*)"]
model: "haiku"
---

# Home Control

Control Yeelight bulbs, Google Cast speakers (Google Home / Nest Minis and speaker groups) and Spotify with the bundled `scripts/home.py`. Device names and defaults are per home and live outside the plugin, in `~/.config/home-control/`.

## Running the CLI

All commands print JSON. Run from the skill's scripts directory (the base directory is given above as "Base directory for this skill"):

```bash
cd <base-directory>/scripts
uv run home.py <command> ...
```

`uv run` installs the dependencies declared in the script, whichever Python is active. Without `uv`, run `bash setup.sh` once and use `python3 home.py`.

## Step 1: learn this home

Always start with:

```bash
uv run home.py config
```

It returns the home's speakers (`speakers[].name`, optional `room`), lights, `defaults.music` (`spotify` or `somafm`), `defaults.everywhere` (the speaker or group for "everywhere"), and whether `SPOTIFY_CLIENT_ID` is set. Map the user's words ("the kitchen", "everywhere") to these names; `room` holds what the user calls a speaker.

If `configured` is false, run `uv run home.py config --init`: it scans the network and writes `~/.config/home-control/home.toml`. Tell the user it was created and that they can add `room` names and change `everywhere` there.

## Step 2: run the request

### Music — use `play`
```bash
uv run home.py play --query "japanese jazz" [--device NAME]
uv run home.py play --uri spotify:playlist:ID [--device NAME]
uv run home.py play --stream ambient [--device NAME]        # force SomaFM radio
```
- Without `--device`, plays on the home's `everywhere` device. `--device everywhere` / `all-speakers` does the same. If `home.toml` has no `defaults.everywhere`, `play` returns an error: set it in `home.toml` or pass `--device`.
- `play` tries the home's default source first (Spotify unless `defaults.music = "somafm"`). If Spotify is not set up, not logged in, or cannot see the speaker, it (or a network failure reaching Spotify) falls back to SomaFM on the same speaker and returns `fallback_reason` with the detail. Tell the user which source played and, after a fallback, the reason in a few words.
- `--query` matches a Spotify playlist; on fallback, the first genre word of the query picks the SomaFM channel. If the result says no channel matches, pick the closest from `references/somafm-channels.md` (subgenre, then mood, then era) and rerun with `--stream`. Never ask the user to choose.
- A `--uri` has no radio equivalent: its errors are returned without fallback.

### Spotify control
```bash
uv run home.py spotify                                    # what's playing, where
uv run home.py spotify --action devices
uv run home.py spotify --action transfer --device NAME    # move current playback
uv run home.py spotify --action {pause,resume,next,previous}
uv run home.py spotify --action volume --volume 30 [--device NAME]
```
- Setup (developer app, `SPOTIFY_CLIENT_ID` in `~/.config/home-control/.env`, one-time login): `references/spotify-setup.md`. Follow it when an error says the client ID is missing or not logged in.
- `no Spotify device matching`: Spotify lists a Cast speaker only while it holds a Spotify session; it drops off when something else takes the speaker (radio, `say`) or it idles. To move Spotify there, the user wakes it: pick it in Spotify's device menu, or "Hey Google, play <music> on Spotify on <speaker>".

### Radio and speaker control (Cast)
```bash
uv run home.py cast --device NAME --action {play,stop,pause,volume,status} [--stream GENRE] [--url URL] [--volume N]
```
`--device everywhere` (or `all-speakers`) works for every action (play, stop, pause, volume, status): it targets the home's `everywhere` device and returns `{"results": [...]}`. Without `defaults.everywhere` it falls back to speaker groups. `--url` must be HTTP, not HTTPS.

### Spoken announcements
```bash
uv run home.py say --device NAME --text "Dinner is ready" [--voice Samantha]
```
macOS only. It takes over the speaker: what was playing stops, and a Spotify session there (or on a group the speaker belongs to) ends. Warn the user before announcing over music they are listening to.

### Lights
```bash
uv run home.py lights --device NAME --action {on,off,toggle,brightness,ct} [--value N]
```
`--device`: a name or `all-lights`; `brightness` 1-100; `ct` 1700-6500 K (lower = warmer).

### Discovery and status
```bash
uv run home.py discover        # full network scan (10 s); refreshes the 30-min cache
uv run home.py status [--cached]
```
If `discover` returns an `errors` field, report it: an empty list with errors means the scan failed, not that there are no devices.

## Workflow

1. Run `config` (Step 1) and map the user's words to device names.
2. Split compound requests ("play jazz and dim the lights") into separate commands.
3. Music goes through `play`. Use `spotify --action …` only for controlling what is already playing.
4. Report briefly: what played, where, and from which source ("Playing Tokyo Jazz Bar on Spotify in the living room"). On an error, state it and the fix from Troubleshooting.

## Scene presets

| Phrase | Commands |
|---|---|
| "goodnight", "bedtime" | `lights --device all-lights --action off`; `spotify --action pause`; `cast --device everywhere --action stop` |
| "movie mode" | `lights --device all-lights --action brightness --value 15`; `lights --device all-lights --action ct --value 2700` |
| "reading mode" | `lights --device all-lights --action brightness --value 80`; `lights --device all-lights --action ct --value 4000` |
| "focus", "work mode" | `lights --device all-lights --action brightness --value 100`; `lights --device all-lights --action ct --value 5000`; `spotify --action pause` |
| "relax", "chill" | `lights --device all-lights --action brightness --value 40`; `lights --device all-lights --action ct --value 2700`; `play --query "chill ambient"` |

## Troubleshooting

- **`discover` finds no Cast devices**: check `errors`. `pychromecast not installed` → use `uv run` (or `bash setup.sh`). No errors and no devices → this machine is not on the speakers' network.
- **Cast device not found**: run `discover` to refresh the cache and retry; check the name against `config`. An unplugged or asleep device can need a second scan.
- **Radio or `say` plays nothing**: stream URLs must be HTTP AAC (built-in SomaFM URLs already are).
- **`invalid TOML` / `no TOML parser`**: fix the named `home.toml`, or on Python < 3.11 use `uv run` or `python3 -m pip install tomli`.
- **Spotify login `port 8888` or `timed out`**: free the port and rerun login; the consent page must be approved within 5 minutes.
- **Spotify `403` on play or transfer**: playback control needs Spotify Premium.
- **Yeelight connection refused**: enable "LAN Control" for each bulb in the Yeelight app.
