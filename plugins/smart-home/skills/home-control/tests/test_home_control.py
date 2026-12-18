"""Unit tests for the network-free parts of home-control.

Run: uv run --with pytest pytest plugins/smart-home/skills/home-control/tests
"""

import os
import struct
import sys
import wave

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))

from lib import cast, discovery, spotify, tts  # noqa: E402

SPEAKERS = [
    {"type": "cast", "name": "Kitchen speaker"},
    {"type": "cast", "name": "Living Room speaker"},
    {"type": "cast", "name": "Living Room TV 2"},
    {"type": "cast", "name": "Motz"},
    {"type": "yeelight", "name": "Desk lamp"},
]


# --- cast name resolution -------------------------------------------------

def test_resolve_name_prefers_exact_match():
    devices = SPEAKERS + [{"type": "cast", "name": "Motz extra"}]
    assert cast.resolve_name(devices, "motz") == "Motz"


def test_resolve_name_substring_match():
    assert cast.resolve_name(SPEAKERS, "kitchen") == "Kitchen speaker"


def test_resolve_name_ignores_non_cast_devices():
    assert cast.resolve_name(SPEAKERS, "desk") is None


def test_resolve_name_unknown_returns_none():
    assert cast.resolve_name(SPEAKERS, "garage") is None


# --- discovery error surfacing -------------------------------------------

def test_discover_all_reports_cast_failure_and_skips_cache(monkeypatch):
    writes = []

    def boom(timeout):
        raise RuntimeError("pychromecast not installed")

    monkeypatch.setattr(discovery.cast, "discover", boom)
    monkeypatch.setattr(discovery, "_scan_yeelight", lambda subnet, timeout: [])
    monkeypatch.setattr(discovery.cache, "write", lambda devices: writes.append(devices))

    devices = discovery.discover_all(use_cache=False)

    assert devices == []
    assert discovery.LAST_ERRORS == ["cast: pychromecast not installed"]
    assert writes == []  # an empty, failed scan must not be cached for 30 minutes


def test_discover_all_caches_successful_scan(monkeypatch):
    writes = []
    monkeypatch.setattr(discovery.cast, "discover", lambda timeout: [SPEAKERS[0]])
    monkeypatch.setattr(discovery, "_scan_yeelight", lambda subnet, timeout: [])
    monkeypatch.setattr(discovery.cache, "write", lambda devices: writes.append(devices))

    devices = discovery.discover_all(use_cache=False)

    assert devices == [SPEAKERS[0]]
    assert discovery.LAST_ERRORS == []
    assert writes == [[SPEAKERS[0]]]


# --- spotify helpers ------------------------------------------------------

SPOTIFY_DEVICES = [
    {"id": "a", "name": "inMediaRes Mac mini", "type": "Computer"},
    {"id": "b", "name": "Motz", "type": "CastAudio"},
    {"id": "c", "name": "Kitchen speaker", "type": "CastAudio"},
]


def test_spotify_pick_device_case_insensitive_substring():
    assert spotify.pick_device(SPOTIFY_DEVICES, "kitchen")["id"] == "c"


def test_spotify_pick_device_prefers_exact():
    devices = SPOTIFY_DEVICES + [{"id": "d", "name": "Motz 2", "type": "CastAudio"}]
    assert spotify.pick_device(devices, "motz")["id"] == "b"


def test_spotify_pick_device_missing_returns_none():
    assert spotify.pick_device(SPOTIFY_DEVICES, "garage") is None


def test_spotify_devices_raises_on_api_error(monkeypatch):
    monkeypatch.setattr(spotify, "api", lambda method, path, body=None: {"error": 401, "detail": "expired"})
    try:
        spotify.devices()
    except spotify.SpotifyError as e:
        assert "401" in str(e)
    else:
        raise AssertionError("devices() swallowed an API error")


def test_spotify_play_body_track_uses_uris():
    assert spotify.play_body("spotify:track:123") == {"uris": ["spotify:track:123"]}


def test_spotify_play_body_context_for_playlist_and_album():
    assert spotify.play_body("spotify:playlist:abc") == {"context_uri": "spotify:playlist:abc"}
    assert spotify.play_body("spotify:album:xyz") == {"context_uri": "spotify:album:xyz"}


def test_spotify_play_body_accepts_open_spotify_url():
    url = "https://open.spotify.com/playlist/abc?si=123"
    assert spotify.play_body(url) == {"context_uri": "spotify:playlist:abc"}


# --- tts ------------------------------------------------------------------

def test_wav_duration_seconds(tmp_path):
    path = tmp_path / "x.wav"
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(22050)
        w.writeframes(struct.pack("<h", 0) * 22050 * 2)  # 2 seconds of silence
    assert abs(tts.wav_duration(str(path)) - 2.0) < 0.01
