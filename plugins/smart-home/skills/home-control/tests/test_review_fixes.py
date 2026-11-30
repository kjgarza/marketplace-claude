"""Regression tests for the PR #51 review findings. No network, speakers or real config."""

import inspect
import io
import json
import os
import stat
import sys
import urllib.error

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))

import home  # noqa: E402
from lib import cast, config, discovery, music, spotify, tts  # noqa: E402


# --- 1. everywhere without a default -----------------------------------------

def test_resolve_everywhere_without_default_is_none():
    assert music.resolve_device("everywhere", {"defaults": {}}) is None
    assert music.resolve_device("all", {"defaults": {}}) is None
    assert music.resolve_device("kitchen", {"defaults": {}}) == "kitchen"


def test_play_everywhere_without_default_errors_with_hint():
    r = music.play(query="jazz", device="everywhere", home={"defaults": {"music": "spotify"}})
    assert "error" in r and "everywhere" in r["error"] and "--device" in r["error"]


# --- 2. network failures become SpotifyError / JSON errors -----------------------

@pytest.mark.parametrize("exc", [urllib.error.URLError("down"), TimeoutError("slow"), OSError("reset")])
def test_api_wraps_network_errors(monkeypatch, exc):
    monkeypatch.setattr(spotify, "_access_token", lambda: "SECRET-TOKEN")

    def boom(*a, **k):
        raise exc
    monkeypatch.setattr(spotify.urllib.request, "urlopen", boom)
    with pytest.raises(spotify.SpotifyError) as e:
        spotify.api("GET", "/me/player")
    assert "SECRET-TOKEN" not in str(e.value)


def test_api_wraps_bad_json(monkeypatch):
    monkeypatch.setattr(spotify, "_access_token", lambda: "t")
    monkeypatch.setattr(spotify.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(b"<html>"))
    with pytest.raises(spotify.SpotifyError):
        spotify.api("GET", "/me/player")


def test_token_request_wraps_network_and_missing_expiry(monkeypatch, tmp_path):
    monkeypatch.setattr(spotify, "TOKEN_FILE", str(tmp_path / "tok.json"))

    def boom(*a, **k):
        raise urllib.error.URLError("down")
    monkeypatch.setattr(spotify.urllib.request, "urlopen", boom)
    with pytest.raises(spotify.SpotifyError):
        spotify._token_request({"grant_type": "refresh_token"})
    monkeypatch.setattr(spotify.urllib.request, "urlopen",
                        lambda *a, **k: io.BytesIO(b'{"access_token": "a"}'))
    with pytest.raises(spotify.SpotifyError):
        spotify._token_request({"grant_type": "refresh_token"})


HOME = {"defaults": {"music": "spotify", "everywhere": "Motz"}}


def _cast_ok(monkeypatch):
    monkeypatch.setattr(music.cast, "play_stream",
                        lambda d, url=None, stream=None: {"status": "ok", "device": d})


def test_play_falls_back_on_network_failure(monkeypatch):
    _cast_ok(monkeypatch)

    def boom(**k):
        raise spotify.SpotifyError("network error: down")
    monkeypatch.setattr(music.spotify, "play", boom)
    r = music.play(query="jazz", device="kitchen", home=HOME)
    assert r["source"] == "somafm" and "network error" in r["fallback_reason"]


def test_fallback_reason_includes_detail(monkeypatch):
    _cast_ok(monkeypatch)
    monkeypatch.setattr(music.spotify, "play",
                        lambda **k: {"error": 404, "detail": "Device not found"})
    r = music.play(query="jazz", device="kitchen", home=HOME)
    assert r["fallback_reason"] == "404: Device not found"


def _bad_home(tmp_path, monkeypatch, text="[defaults\nbroken"):
    p = tmp_path / "home.toml"
    p.write_text(text)
    monkeypatch.setattr(config, "HOME_FILE", str(p))
    return p


def _run_main(monkeypatch, capsys, *argv):
    monkeypatch.setattr(sys, "argv", ["home.py", *argv])
    home.main()
    return json.loads(capsys.readouterr().out)


def test_load_home_bad_toml_names_file(tmp_path, monkeypatch):
    p = _bad_home(tmp_path, monkeypatch)
    with pytest.raises(config.ConfigError) as e:
        config.load_home()
    assert str(p) in str(e.value)


@pytest.mark.parametrize("argv", [("config",), ("play", "--query", "x"),
                                  ("cast", "--device", "everywhere", "--action", "stop")])
def test_bad_home_toml_gives_json_error(tmp_path, monkeypatch, capsys, argv):
    p = _bad_home(tmp_path, monkeypatch)
    out = _run_main(monkeypatch, capsys, *argv)
    assert str(p) in out["error"]


def test_main_catches_unexpected_exceptions(monkeypatch, capsys):
    def boom(device):
        raise RuntimeError("pychromecast not installed")
    monkeypatch.setattr(home.cast, "get_status", boom)
    out = _run_main(monkeypatch, capsys, "cast", "--device", "kitchen", "--action", "status")
    assert out == {"error": "RuntimeError: pychromecast not installed"}


# --- 3. no tomllib/tomli ---------------------------------------------------------

def test_missing_toml_parser_gives_clear_error(tmp_path, monkeypatch):
    _bad_home(tmp_path, monkeypatch, "[defaults]\n")
    monkeypatch.setattr(config, "_toml_parser", lambda: None)
    with pytest.raises(config.ConfigError) as e:
        config.load_home()
    assert "pip install tomli" in str(e.value)


def test_missing_toml_parser_ok_when_no_home_file(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "HOME_FILE", str(tmp_path / "nope.toml"))
    monkeypatch.setattr(config, "_toml_parser", lambda: None)
    assert config.load_home()["configured"] is False


# --- 4. login ----------------------------------------------------------------------

def test_callback_params_only_for_callback_with_code_or_error():
    assert spotify._callback_params("/callback?code=abc&state=s") == {"code": "abc", "state": "s"}
    assert spotify._callback_params("/callback?error=access_denied") == {"error": "access_denied"}
    assert spotify._callback_params("/favicon.ico") is None
    assert spotify._callback_params("/callback") is None
    assert spotify._callback_params("/other?code=abc") is None


class _FakeServer:
    closed = False
    timeout = None

    def __init__(self, *a, **k):
        type(self).closed = False

    def handle_request(self):
        pass

    def server_close(self):
        type(self).closed = True


def test_login_times_out_and_closes_server(monkeypatch, capsys):
    monkeypatch.setattr(spotify, "client_id", lambda: "cid")
    monkeypatch.setattr(spotify, "LOGIN_TIMEOUT_S", 0.05)
    monkeypatch.setattr(spotify.http.server, "HTTPServer", _FakeServer)
    with pytest.raises(spotify.SpotifyError, match="timed out"):
        spotify.login(open_browser=False)
    assert _FakeServer.closed


def test_login_port_in_use(monkeypatch, capsys):
    monkeypatch.setattr(spotify, "client_id", lambda: "cid")

    def busy(*a, **k):
        raise OSError(48, "Address already in use")
    monkeypatch.setattr(spotify.http.server, "HTTPServer", busy)
    with pytest.raises(spotify.SpotifyError, match=str(spotify.CALLBACK_PORT)):
        spotify.login(open_browser=False)


# --- 5. play_and_wait ----------------------------------------------------------------

class _St:
    def __init__(self, state, reason=None, sid=None):
        self.player_state, self.idle_reason, self.media_session_id = state, reason, sid


class _MC:
    def __init__(self, states):
        self.states, self.i = states, 0

    @property
    def status(self):
        return self.states[min(self.i, len(self.states) - 1)]

    def play_media(self, *a, **k):
        pass

    def block_until_active(self, timeout=None):
        pass


class _CC:
    name = "Kitchen"

    def __init__(self, mc):
        self.media_controller = mc


def _wait(monkeypatch, states, max_wait=0.2):
    mc = _MC(states)
    monkeypatch.setattr(cast, "_get_device", lambda name, timeout=None: _CC(mc))
    monkeypatch.setattr(cast, "_ensure_default_receiver", lambda cc: None)
    real_sleep = cast.time.sleep

    def tick(_):
        mc.i += 1
        real_sleep(0.001)
    monkeypatch.setattr(cast.time, "sleep", tick)
    return cast.play_and_wait("Kitchen", "http://x/a.wav", "audio/wav", max_wait=max_wait)


def test_play_and_wait_ignores_stale_finished(monkeypatch):
    stale = _St("IDLE", "FINISHED", 1)
    r = _wait(monkeypatch, [stale, stale, stale], max_wait=0.05)
    assert r.get("status") != "ok" and "error" in r


def test_play_and_wait_ok_after_new_session(monkeypatch):
    stale = _St("IDLE", "FINISHED", 1)
    r = _wait(monkeypatch, [stale, stale, _St("PLAYING", None, 2), _St("IDLE", "FINISHED", 2)])
    assert r["status"] == "ok"


def test_play_and_wait_timeout_has_error(monkeypatch):
    r = _wait(monkeypatch, [_St("IDLE", "FINISHED", 1), _St("PLAYING", None, 2)], max_wait=0.05)
    assert r["status"] == "timeout" and "error" in r


# --- 6. timeouts ----------------------------------------------------------------------

@pytest.mark.parametrize("fn", [cast.play_stream, cast.stop, cast.pause, cast.set_volume, cast.get_status])
def test_cast_timeouts_default_to_discovery_timeout(fn):
    assert inspect.signature(fn).parameters["timeout"].default == cast.DISCOVERY_TIMEOUT


# --- 7. now_playing ------------------------------------------------------------------------

def test_now_playing_handles_episode(monkeypatch):
    monkeypatch.setattr(spotify, "api", lambda *a, **k: {
        "is_playing": True, "device": {"name": "Motz", "volume_percent": 30},
        "item": {"name": "Ep 1", "show": {"name": "The Show"}}})
    r = spotify.now_playing()
    assert r["track"] == "Ep 1" and r["artist"] == "The Show"


def test_now_playing_handles_missing_device(monkeypatch):
    monkeypatch.setattr(spotify, "api", lambda *a, **k: {
        "is_playing": False, "item": {"name": "T", "artists": [{"name": "A"}]}})
    assert spotify.now_playing()["artist"] == "A"


# --- 8. private secret files ---------------------------------------------------------------

def test_set_env_value_fixes_permissions_of_existing_file(tmp_path, monkeypatch):
    d = tmp_path / "cfg"
    d.mkdir()
    env = d / ".env"
    env.write_text("A=1\n")
    os.chmod(env, 0o644)
    monkeypatch.setattr(config, "ENV_FILE", str(env))
    config.set_env_value("B", "2")
    assert stat.S_IMODE(os.stat(env).st_mode) == 0o600


def test_new_secret_dirs_are_private(tmp_path, monkeypatch):
    env = tmp_path / "cfg" / ".env"
    monkeypatch.setattr(config, "ENV_FILE", str(env))
    config.set_env_value("A", "1")
    assert stat.S_IMODE(os.stat(env.parent).st_mode) == 0o700
    tok = tmp_path / "cache" / "tok.json"
    spotify._save(str(tok), {"refresh_token": "r"})
    assert stat.S_IMODE(os.stat(tok.parent).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(tok).st_mode) == 0o600
    os.chmod(tok, 0o644)
    spotify._save(str(tok), {"refresh_token": "r2"})
    assert stat.S_IMODE(os.stat(tok).st_mode) == 0o600


# --- 9. tts ---------------------------------------------------------------------------------

def test_tts_only_serves_say_wav():
    assert tts.is_say_path("/say.wav")
    assert tts.is_say_path("/say.wav?x=1")
    assert not tts.is_say_path("/")
    assert not tts.is_say_path("/..%2f")
    assert not tts.is_say_path("/other.wav")


def test_tts_binds_to_local_ip(monkeypatch):
    bound = {}

    class FakeServer:
        server_address = ("10.0.0.5", 4242)

        def __init__(self, addr, handler):
            bound["addr"] = addr

        def serve_forever(self):
            pass

        def shutdown(self):
            pass

        def server_close(self):
            pass

    monkeypatch.setattr(tts.http.server, "ThreadingHTTPServer", FakeServer)
    monkeypatch.setattr(tts.discovery, "local_ip", lambda: "10.0.0.5")
    monkeypatch.setattr(tts, "_render", lambda text, voice, path: open(path, "wb").close())
    monkeypatch.setattr(tts, "wav_duration", lambda p: 1.0)
    monkeypatch.setattr(tts.cast, "play_and_wait", lambda *a, **k: {"status": "ok"})
    tts.speak("Kitchen", "hi")
    assert bound["addr"][0] == "10.0.0.5"


# --- 10. .env edge cases ----------------------------------------------------------------------

def test_set_env_value_dedupes_key(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("K=1\nOTHER=x\nK=2\n")
    monkeypatch.setattr(config, "ENV_FILE", str(env))
    config.set_env_value("K", "3")
    assert env.read_text().count("K=") == 1
    assert config.parse_env(env.read_text()) == {"K": "3", "OTHER": "x"}


def test_parse_env_quoted_value_with_inline_comment():
    assert config.parse_env('A="x y" # c\nB=\'p q\'  # d\n') == {"A": "x y", "B": "p q"}


def test_set_env_value_quotes_spaces_and_hash(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(config, "ENV_FILE", str(env))
    config.set_env_value("A", "x y")
    config.set_env_value("B", "p#q")
    assert config.parse_env(env.read_text()) == {"A": "x y", "B": "p#q"}


def test_read_env_file_tolerates_oserror(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ENV_FILE", str(tmp_path))  # a directory: IsADirectoryError
    assert config._read_env_file() == {}


# --- 11. cast aliases ------------------------------------------------------------------------------

def test_cast_everywhere_alias_for_pause_volume_status(monkeypatch):
    monkeypatch.setattr(home, "_multi_room_targets", lambda: [{"name": "Motz"}])
    seen = []
    monkeypatch.setattr(home.cast, "pause", lambda d: seen.append(("pause", d)) or {"status": "ok"})
    monkeypatch.setattr(home.cast, "set_volume", lambda d, v: seen.append(("vol", d, v)) or {"status": "ok"})
    monkeypatch.setattr(home.cast, "get_status", lambda d: seen.append(("status", d)) or {"name": d})
    ns = type("A", (), {})()
    ns.device, ns.volume, ns.url, ns.stream = "all-speakers", 20, None, None
    for action in ("pause", "volume", "status"):
        ns.action = action
        r = home.cmd_cast(ns)
        assert r["results"] and isinstance(r["results"], list)
    assert seen == [("pause", "Motz"), ("vol", "Motz", 20), ("status", "Motz")]


# --- 12. small ---------------------------------------------------------------------------------------

def test_to_uri_malformed_link_raises_spotify_error():
    with pytest.raises(spotify.SpotifyError):
        spotify.to_uri("https://open.spotify.com/")
    with pytest.raises(spotify.SpotifyError):
        spotify.to_uri("https://open.spotify.com/track")
    assert spotify.to_uri("https://open.spotify.com/intl-de/track/abc?si=1") == "spotify:track:abc"


def test_somafm_reports_resolved_channel_for_genre(monkeypatch):
    monkeypatch.setattr(music.cast, "play_stream", lambda d, url=None, stream=None: {"status": "ok"})
    r = music.play(stream="jazz", device="kitchen", home=HOME)
    assert r["channel"] == "secretagent"


def test_render_home_tolerates_model_none():
    out = config.render_home([{"type": "cast", "name": "A", "model": None}])
    assert 'name = "A"' in out


def test_multi_room_targets_tolerates_model_none(monkeypatch):
    monkeypatch.setattr(home.config, "load_home", lambda: {"defaults": {}})
    monkeypatch.setattr(home.discovery, "discover_all", lambda: [
        {"type": "cast", "name": "A", "model": None}, {"type": "cast", "name": "G", "model": "Google Cast Group"}])
    assert [d["name"] for d in home._multi_room_targets()] == ["G"]


def test_spotify_set_volume_clamps(monkeypatch):
    calls = []
    monkeypatch.setattr(spotify, "api", lambda m, p, b=None: calls.append(p) or {"status": 204})
    assert spotify.set_volume(150)["volume"] == 100
    assert spotify.set_volume(-5)["volume"] == 0
    assert "volume_percent=100" in calls[0] and "volume_percent=0" in calls[1]
