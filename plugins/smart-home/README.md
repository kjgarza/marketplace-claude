# smart-home

Controls smart home devices — lights, Google Cast speakers, Spotify and radio playback, spoken announcements and scenes — from natural-language requests.

## Installation

```
/plugin install smart-home@marketplace-claude
```

## Skills

- `home-control` - Turn lights on/off, set scenes, play SomaFM radio or Spotify on Cast speakers and groups, move Spotify between speakers, and speak announcements on a speaker

## Per-home configuration

Nothing home-specific ships with the plugin. Each home keeps its own files in `~/.config/home-control/` (override with `HOME_CONTROL_CONFIG_DIR`):

| File | Holds | Create with |
|---|---|---|
| `home.toml` | speakers, lights, `room` names, `defaults.music` (`spotify` or `somafm`), `defaults.everywhere` | `uv run home.py config --init` (network scan), then edit |
| `.env` | `SPOTIFY_CLIENT_ID` (process environment wins) | `SPOTIFY_CLIENT_ID=…`, or `home.py spotify --action set-client-id` |

Music requests try Spotify first and fall back to SomaFM radio on the same speaker; set `defaults.music = "somafm"` to reverse that.

## Requirements

- [`uv`](https://docs.astral.sh/uv/) (recommended; installs `pychromecast` on demand) or `python3 -m pip install pychromecast`
- Spotify control: a Spotify developer app client ID and Spotify Premium. Setup: `skills/home-control/references/spotify-setup.md`
- Spoken announcements (`say`): macOS

## Tests

```
uv run --with pytest --with pychromecast --with tomli pytest plugins/smart-home/skills/home-control/tests
```

## License

MIT License
