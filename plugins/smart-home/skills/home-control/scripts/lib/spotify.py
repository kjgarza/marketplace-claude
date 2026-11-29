"""Spotify Web API control (Authorization Code + PKCE, standard library only).

Spotify plays on Cast speakers through Spotify Connect, so this module moves
playback between devices instead of streaming audio itself. Requires a
Spotify developer app (client ID only; PKCE needs no secret) and Premium for
playback control. Setup: references/spotify-setup.md.
"""

import base64
import hashlib
import http.server
import json
import os
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

CONFIG_FILE = os.path.expanduser("~/.config/home-control/spotify.json")
TOKEN_FILE = os.path.expanduser("~/.cache/home-control/spotify_token.json")
REDIRECT_URI = "http://127.0.0.1:8888/callback"
CALLBACK_PORT = 8888  # must match the redirect URI registered on the Spotify app
SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing"
API = "https://api.spotify.com/v1"
TOKEN_URL = "https://accounts.spotify.com/api/token"
# Refresh a minute early so a token never expires between check and request.
EXPIRY_MARGIN_S = 60
HTTP_TIMEOUT_S = 15


class SpotifyError(Exception):
    pass


def _load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def _save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(data, f)
    os.chmod(path, 0o600)  # holds a refresh token


def client_id():
    cid = os.environ.get("SPOTIFY_CLIENT_ID") or _load(CONFIG_FILE).get("client_id")
    if not cid:
        raise SpotifyError("no Spotify client ID: run `home.py spotify --action set-client-id --value <ID>`"
                           " (see references/spotify-setup.md)")
    return cid


def set_client_id(cid):
    _save(CONFIG_FILE, {"client_id": cid.strip()})
    return {"status": "ok", "config": CONFIG_FILE}


def _token_request(data):
    req = urllib.request.Request(TOKEN_URL, data=urllib.parse.urlencode(data).encode(),
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as r:
            tok = json.load(r)
    except urllib.error.HTTPError as e:
        raise SpotifyError(f"token request failed ({e.code}): {e.read().decode()[:200]}"
                           " — run `home.py spotify --action login`") from e
    tok["expires_at"] = time.time() + tok["expires_in"] - EXPIRY_MARGIN_S
    # Spotify may omit the refresh token on refresh; keep the old one.
    if "refresh_token" not in tok:
        tok["refresh_token"] = _load(TOKEN_FILE).get("refresh_token")
    _save(TOKEN_FILE, tok)
    return tok


def login(open_browser=True):
    """One-time browser login. Blocks until Spotify redirects back to the local callback."""
    cid = client_id()
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    url = "https://accounts.spotify.com/authorize?" + urllib.parse.urlencode({
        "client_id": cid, "response_type": "code", "redirect_uri": REDIRECT_URI, "scope": SCOPES,
        "code_challenge_method": "S256", "code_challenge": challenge, "state": state})
    result = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            result.update({k: v[0] for k, v in query.items()})
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"Spotify login done. You can close this tab.")

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", CALLBACK_PORT), Handler)
    print(json.dumps({"login_url": url}), flush=True)
    if open_browser:
        webbrowser.open(url)
    while "code" not in result and "error" not in result:
        server.handle_request()
    server.server_close()
    if "error" in result or result.get("state") != state:
        raise SpotifyError(f"login failed: {result.get('error', 'state mismatch')}")
    _token_request({"grant_type": "authorization_code", "code": result["code"],
                    "redirect_uri": REDIRECT_URI, "client_id": cid, "code_verifier": verifier})
    return {"status": "ok", "token": TOKEN_FILE}


def _access_token():
    tok = _load(TOKEN_FILE)
    if not tok.get("refresh_token"):
        raise SpotifyError("not logged in to Spotify: run `home.py spotify --action login`")
    if time.time() > tok.get("expires_at", 0):
        tok = _token_request({"grant_type": "refresh_token", "refresh_token": tok["refresh_token"],
                              "client_id": client_id()})
    return tok["access_token"]


def api(method, path, body=None):
    req = urllib.request.Request(
        API + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {_access_token()}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as r:
            raw = r.read()
            return json.loads(raw) if raw else {"status": r.status}
    except urllib.error.HTTPError as e:
        return {"error": e.code, "detail": e.read().decode()[:300]}


# --- pure helpers (unit tested) -------------------------------------------

def pick_device(devices, name):
    """Exact (case-insensitive) name match first, then substring."""
    q = name.lower().strip()
    for d in devices:
        if d["name"].lower() == q:
            return d
    for d in devices:
        if q in d["name"].lower():
            return d
    return None


def to_uri(uri_or_url):
    """Accept spotify:… URIs or open.spotify.com links."""
    if uri_or_url.startswith("https://open.spotify.com/"):
        path = urllib.parse.urlparse(uri_or_url).path.strip("/").split("/")
        return f"spotify:{path[-2]}:{path[-1]}"
    return uri_or_url


def play_body(uri_or_url):
    uri = to_uri(uri_or_url)
    return {"uris": [uri]} if uri.startswith("spotify:track:") else {"context_uri": uri}


# --- commands -------------------------------------------------------------

def devices():
    r = api("GET", "/me/player/devices")
    if "error" in r:
        # Surface auth/API failures instead of reporting "no matching device".
        raise SpotifyError(f"device list failed ({r['error']}): {r['detail']}")
    return r.get("devices", [])


def _device_or_error(name):
    devs = devices()
    d = pick_device(devs, name)
    if d is None:
        return None, {"error": f"no Spotify device matching {name!r}",
                      "available": [x["name"] for x in devs],
                      "hint": "Cast speakers appear only after being picked once in a Spotify app"}
    return d, None


def search_playlist(query):
    r = api("GET", "/search?" + urllib.parse.urlencode({"q": query, "type": "playlist", "limit": 5}))
    if "error" in r:
        return None, r
    items = [i for i in r.get("playlists", {}).get("items", []) if i]  # Spotify returns nulls
    if not items:
        return None, {"error": f"no playlist found for {query!r}"}
    return items[0], None


def transfer(name):
    d, err = _device_or_error(name)
    if err:
        return err
    r = api("PUT", "/me/player", {"device_ids": [d["id"]], "play": True})
    return r if "error" in r else {"status": "ok", "device": d["name"]}


def play(uri=None, query=None, device=None):
    picked = None
    if query and not uri:
        picked, err = search_playlist(query)
        if err:
            return err
        uri = picked["uri"]
    if not uri:
        return {"error": "play needs --uri or --query"}
    path = "/me/player/play"
    target = None
    if device:
        target, err = _device_or_error(device)
        if err:
            return err
        path += "?device_id=" + target["id"]
    r = api("PUT", path, play_body(uri))
    if "error" in r:
        return r
    out = {"status": "ok", "uri": to_uri(uri)}
    if picked:
        out["playlist"] = picked["name"]
    if target:
        out["device"] = target["name"]
    return out


def simple(method, path):
    r = api(method, path)
    return r if "error" in r else {"status": "ok"}


def set_volume(level, device=None):
    path = f"/me/player/volume?volume_percent={int(level)}"
    if device:
        d, err = _device_or_error(device)
        if err:
            return err
        path += "&device_id=" + d["id"]
    r = api("PUT", path)
    return r if "error" in r else {"status": "ok", "volume": int(level)}


def now_playing():
    p = api("GET", "/me/player")
    if "error" in p:
        return p
    if not p.get("item"):
        return {"playing": False}
    return {"playing": p["is_playing"], "track": p["item"]["name"],
            "artist": ", ".join(a["name"] for a in p["item"]["artists"]),
            "device": p["device"]["name"], "volume": p["device"]["volume_percent"]}
