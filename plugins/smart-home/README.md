# smart-home

Controls smart home devices — lights, Google Cast speakers, Spotify and radio playback, spoken announcements and scenes — from natural-language requests.

## Installation

```
/plugin install smart-home@marketplace-claude
```

## Skills

- `home-control` - Turn lights on/off, set scenes, play SomaFM radio or Spotify on Cast speakers and groups, move Spotify between speakers, and speak announcements on a speaker

## Requirements

- [`uv`](https://docs.astral.sh/uv/) (recommended; installs `pychromecast` on demand) or `python3 -m pip install pychromecast`
- Spotify control: a Spotify developer app client ID and Spotify Premium. Setup: `skills/home-control/references/spotify-setup.md`
- Spoken announcements (`say`): macOS

## Tests

```
uv run --with pytest --with pychromecast pytest plugins/smart-home/skills/home-control/tests
```

## License

MIT License
