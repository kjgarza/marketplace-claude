"""Tests for per-home config (.env + home.toml) and the Spotify-first music command."""

import os
import stat
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))

from lib import config, music, spotify  # noqa: E402


# --- .env -------------------------------------------------------------------

def test_parse_env_handles_comments_quotes_and_export():
    text = '# comment\nexport SPOTIFY_CLIENT_ID="abc123"\nOTHER=plain # trailing\n\nBAD LINE\n'
    assert config.parse_env(text) == {"SPOTIFY_CLIENT_ID": "abc123", "OTHER": "plain"}


def test_get_prefers_process_env_over_file(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("SPOTIFY_CLIENT_ID=from-file\n")
    monkeypatch.setattr(config, "ENV_FILE", str(env))
    monkeypatch.delenv("SPOTIFY_CLIENT_ID", raising=False)
    assert config.get("SPOTIFY_CLIENT_ID") == "from-file"
    monkeypatch.setenv("SPOTIFY_CLIENT_ID", "from-env")
    assert config.get("SPOTIFY_CLIENT_ID") == "from-env"


def test_set_env_value_replaces_line_keeps_others_and_is_private(tmp_path, monkeypatch):
    env = tmp_path / "home-control" / ".env"
    monkeypatch.setattr(config, "ENV_FILE", str(env))
    config.set_env_value("OTHER", "x")
    config.set_env_value("SPOTIFY_CLIENT_ID", "one")
    config.set_env_value("SPOTIFY_CLIENT_ID", "two")
    assert config.parse_env(env.read_text()) == {"OTHER": "x", "SPOTIFY_CLIENT_ID": "two"}
    assert stat.S_IMODE(os.stat(env).st_mode) == 0o600


def test_spotify_client_id_comes_from_config(monkeypatch):
    monkeypatch.setattr(config, "get", lambda key, default=None: "cid" if key == "SPOTIFY_CLIENT_ID" else default)
    assert spotify.client_id() == "cid"


# --- home.toml --------------------------------------------------------------

def test_load_home_missing_file_gives_defaults(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "HOME_FILE", str(tmp_path / "nope.toml"))
    home = config.load_home()
    assert home["defaults"]["music"] == "spotify"
    assert home["speakers"] == []
    assert home["configured"] is False


def test_render_home_round_trips_and_picks_a_group_for_everywhere(tmp_path, monkeypatch):
    devices = [
        {"type": "cast", "name": "Kitchen speaker", "model": "Google Home Mini"},
        {"type": "cast", "name": "Motz", "model": "Google Cast Group"},
        {"type": "yeelight", "name": "Desk lamp", "model": "color"},
    ]
    path = tmp_path / "home.toml"
    path.write_text(config.render_home(devices))
    monkeypatch.setattr(config, "HOME_FILE", str(path))
    home = config.load_home()
    assert home["configured"] is True
    assert home["defaults"] == {"music": "spotify", "everywhere": "Motz"}
    assert [s["name"] for s in home["speakers"]] == ["Kitchen speaker", "Motz"]
    assert [l["name"] for l in home["lights"]] == ["Desk lamp"]


def test_resolve_everywhere_uses_configured_group():
    home = {"defaults": {"everywhere": "Motz"}}
    assert music.resolve_device("everywhere", home) == "Motz"
    assert music.resolve_device("all-speakers", home) == "Motz"
    assert music.resolve_device("kitchen", home) == "kitchen"


# --- SomaFM fallback mapping ---------------------------------------------------

def test_stream_for_query_matches_any_genre_word():
    assert music.stream_for_query("japanese jazz") == "secretagent"
    assert music.stream_for_query("some chill ambient") == "groovesalad"


def test_stream_for_query_unknown_returns_none():
    assert music.stream_for_query("japanese enka") is None


# --- Spotify first, SomaFM fallback ------------------------------------------

def _patch(monkeypatch, spotify_result, cast_calls):
    def fake_spotify_play(uri=None, query=None, device=None):
        if isinstance(spotify_result, Exception):
            raise spotify_result
        return spotify_result

    def fake_cast_play(device_name, url=None, stream=None):
        cast_calls.append((device_name, stream))
        return {"status": "ok", "device": device_name, "url": "http://x"}

    monkeypatch.setattr(music.spotify, "play", fake_spotify_play)
    monkeypatch.setattr(music.cast, "play_stream", fake_cast_play)


HOME = {"defaults": {"music": "spotify", "everywhere": "Motz"}}


def test_play_uses_spotify_when_it_works(monkeypatch):
    calls = []
    _patch(monkeypatch, {"status": "ok", "playlist": "Tokyo Jazz Bar", "device": "Motz"}, calls)
    r = music.play(query="japanese jazz", device="everywhere", home=HOME)
    assert r["source"] == "spotify" and r["playlist"] == "Tokyo Jazz Bar"
    assert calls == []


def test_play_falls_back_when_spotify_cannot_see_device(monkeypatch):
    calls = []
    _patch(monkeypatch, {"error": "no Spotify device matching 'Motz'", "available": []}, calls)
    r = music.play(query="japanese jazz", device="everywhere", home=HOME)
    assert r["source"] == "somafm"
    assert "no Spotify device matching" in r["fallback_reason"]
    assert calls == [("Motz", "secretagent")]


def test_play_falls_back_when_spotify_not_set_up(monkeypatch):
    calls = []
    _patch(monkeypatch, spotify.SpotifyError("no Spotify client ID"), calls)
    r = music.play(query="ambient", device="kitchen", home=HOME)
    assert r["source"] == "somafm" and calls == [("kitchen", "groovesalad")]


def test_play_fallback_without_matching_genre_reports_error(monkeypatch):
    calls = []
    _patch(monkeypatch, spotify.SpotifyError("not logged in"), calls)
    r = music.play(query="japanese enka", device="kitchen", home=HOME)
    assert "error" in r and "somafm-channels.md" in r["hint"]
    assert calls == []


def test_play_respects_somafm_default(monkeypatch):
    calls = []
    _patch(monkeypatch, AssertionError("spotify must not be called"), calls)
    home = {"defaults": {"music": "somafm"}}
    r = music.play(query="jazz", device="kitchen", home=home)
    assert r["source"] == "somafm" and calls == [("kitchen", "secretagent")]


def test_play_explicit_stream_skips_spotify(monkeypatch):
    calls = []
    _patch(monkeypatch, AssertionError("spotify must not be called"), calls)
    r = music.play(stream="metal", device="kitchen", home=HOME)
    assert r["source"] == "somafm" and calls == [("kitchen", "metal")]
