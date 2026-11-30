"""Google Cast device control via pychromecast."""

import time

from . import cache

try:
    import pychromecast
except ImportError:
    pychromecast = None

# Measured on a home LAN with 6 Cast devices (3 Minis, a Chromecast, 2 groups):
# a 5 s mDNS browse returned 0 devices, a 10 s browse returned all 6.
DISCOVERY_TIMEOUT = 10
# Seconds to wait for a device's socket after discovery finds it.
CONNECT_TIMEOUT = 15

SOMAFM_STREAMS = {
    "groovesalad": "http://ice2.somafm.com/groovesalad-128-aac",
    "dronezone": "http://ice2.somafm.com/dronezone-128-aac",
    "spacestation": "http://ice2.somafm.com/spacestation-128-aac",
    "secretagent": "http://ice2.somafm.com/secretagent-128-aac",
    "lush": "http://ice2.somafm.com/lush-128-aac",
    "defcon": "http://ice2.somafm.com/defcon-128-aac",
    "metal": "http://ice2.somafm.com/metal-128-aac",
    "deepspaceone": "http://ice2.somafm.com/deepspaceone-128-aac",
    "thistle": "http://ice2.somafm.com/thistle-128-aac",
    "bootliquor": "http://ice2.somafm.com/bootliquor-128-aac",
    "seventies": "http://ice2.somafm.com/seventies-128-aac",
    "poptron": "http://ice2.somafm.com/poptron-128-aac",
    "folkfwd": "http://ice2.somafm.com/folkfwd-128-aac",
    "bagel": "http://ice2.somafm.com/bagel-128-aac",
    "beatblender": "http://ice2.somafm.com/beatblender-128-aac",
    "cliqhop": "http://ice2.somafm.com/cliqhop-128-aac",
    "dubstep": "http://ice2.somafm.com/dubstep-128-aac",
    "fluid": "http://ice2.somafm.com/fluid-128-aac",
    "illinois": "http://ice2.somafm.com/illinois-128-aac",
    "indiepop": "http://ice2.somafm.com/indiepop-128-aac",
    "live": "http://ice2.somafm.com/live-128-aac",
    "missioncontrol": "http://ice2.somafm.com/missioncontrol-128-aac",
    "sonicuniverse": "http://ice2.somafm.com/sonicuniverse-128-aac",
    "suburbsofgoa": "http://ice2.somafm.com/suburbsofgoa-128-aac",
    "synphaera": "http://ice2.somafm.com/synphaera-128-aac",
    "thetrip": "http://ice2.somafm.com/thetrip-128-aac",
    "u80s": "http://ice2.somafm.com/u80s-128-aac",
    "vaporwaves": "http://ice2.somafm.com/vaporwaves-128-aac",
}

# Genre keyword → channel name mapping for fuzzy matching
GENRE_MAP = {
    "jazz": "secretagent",
    "spy": "secretagent",
    "lounge": "secretagent",
    "ambient": "groovesalad",
    "chill": "groovesalad",
    "chillout": "groovesalad",
    "drone": "dronezone",
    "space": "spacestation",
    "metal": "metal",
    "heavy": "metal",
    "country": "bootliquor",
    "americana": "bootliquor",
    "folk": "folkfwd",
    "indie": "indiepop",
    "electronic": "cliqhop",
    "electronica": "cliqhop",
    "dubstep": "dubstep",
    "bass": "dubstep",
    "techno": "beatblender",
    "house": "beatblender",
    "synthwave": "synphaera",
    "synth": "synphaera",
    "80s": "u80s",
    "eighties": "u80s",
    "70s": "seventies",
    "seventies": "seventies",
    "classical": "illinois",
    "lush": "lush",
    "hacker": "defcon",
    "trip": "thetrip",
    "psychedelic": "thetrip",
    "vaporwave": "vaporwaves",
    "deep": "deepspaceone",
    "soul": "sonicuniverse",
    "funk": "sonicuniverse",
    "bagel": "bagel",
    "pop": "poptron",
    "celtic": "thistle",
    "live": "live",
    "goa": "suburbsofgoa",
    "trance": "suburbsofgoa",
    "mission": "missioncontrol",
    "fluid": "fluid",
}


def _require_pychromecast():
    if pychromecast is None:
        raise RuntimeError(
            "pychromecast not installed. Run: pip3 install pychromecast"
        )


def resolve_stream(name_or_genre):
    """Resolve a stream name or genre keyword to a SomaFM URL. Returns (channel, url) or None."""
    key = name_or_genre.lower().strip()
    # Direct channel name match
    if key in SOMAFM_STREAMS:
        return key, SOMAFM_STREAMS[key]
    # Genre keyword match
    if key in GENRE_MAP:
        channel = GENRE_MAP[key]
        return channel, SOMAFM_STREAMS[channel]
    return None


def discover(timeout=DISCOVERY_TIMEOUT):
    """Discover Cast devices on the network. Returns list of dicts."""
    _require_pychromecast()
    services, browser = pychromecast.discovery.discover_chromecasts(timeout=timeout)
    browser.stop_discovery()
    devices = []
    for service in services:
        devices.append({
            "type": "cast",
            "name": service.friendly_name,
            "host": service.host,
            "port": service.port,
            "model": service.model_name,
            "uuid": str(service.uuid),
        })
    return devices


def resolve_name(devices, query):
    """Map a fuzzy query to an exact Cast friendly name: exact match first, then substring."""
    q = query.lower().strip()
    names = [d["name"] for d in devices if d.get("type") == "cast"]
    for n in names:
        if n.lower() == q:
            return n
    for n in names:
        if q in n.lower():
            return n
    return None


def _known_devices(refresh=False):
    devices = None if refresh else cache.read()
    if devices is None or not any(d.get("type") == "cast" for d in devices):
        devices = discover()
    return devices


def _get_device(name, timeout=DISCOVERY_TIMEOUT):
    """Connect to a Cast device by fuzzy name.

    Resolves the name against the cached device list (one full scan at most),
    then waits only for that exact device, which returns as soon as it answers
    instead of re-scanning the whole network for every command.
    """
    _require_pychromecast()
    exact = resolve_name(_known_devices(), name) or resolve_name(_known_devices(refresh=True), name)
    if exact is None:
        return None
    chromecasts, browser = pychromecast.get_listed_chromecasts(
        friendly_names=[exact], discovery_timeout=timeout)
    if not chromecasts:
        browser.stop_discovery()
        return None
    cc = chromecasts[0]
    cc.wait(timeout=CONNECT_TIMEOUT)
    # Stop discovery only after the device has connected
    browser.stop_discovery()
    return cc


def play_stream(device_name, url=None, stream=None, timeout=DISCOVERY_TIMEOUT):
    """Play a URL or SomaFM stream on a Cast device."""
    if stream and not url:
        result = resolve_stream(stream)
        if result is None:
            return {"error": f"unknown stream/genre: {stream}"}
        channel, url = result
    if not url:
        return {"error": "no url or stream specified"}

    cc = _get_device(device_name, timeout)
    if cc is None:
        return {"error": f"device not found: {device_name}"}
    _ensure_default_receiver(cc)
    mc = cc.media_controller
    content_type = "audio/aac" if url.endswith("-aac") else "audio/mpeg"
    mc.play_media(url, content_type, stream_type="LIVE")
    mc.block_until_active(timeout=10)
    return {"status": "ok", "device": cc.name, "url": url}


DEFAULT_MEDIA_RECEIVER = "CC1AD845"


def _ensure_default_receiver(cc):
    """Switch the device to Cast's Default Media Receiver before playing a URL.

    A speaker still holding another app's session (e.g. Spotify after a
    Spotify Connect group session) silently ignores play_media: the URL is
    never fetched and the state stays UNKNOWN. Launching the default receiver
    first takes over the session (measured: ~0.5 s).
    """
    if cc.status.app_id == DEFAULT_MEDIA_RECEIVER:
        return
    cc.start_app(DEFAULT_MEDIA_RECEIVER)
    deadline = time.time() + CONNECT_TIMEOUT
    while cc.status.app_id != DEFAULT_MEDIA_RECEIVER and time.time() < deadline:
        time.sleep(0.25)


def play_and_wait(device_name, url, content_type, max_wait):
    """Play a finite clip and block until it finishes (or max_wait seconds pass)."""
    cc = _get_device(device_name)
    if cc is None:
        return {"error": f"device not found: {device_name}"}
    _ensure_default_receiver(cc)
    mc = cc.media_controller
    # The previous clip's IDLE/FINISHED status can still be cached; only a new
    # media session (or having seen PLAYING) proves a FINISHED belongs to this clip.
    previous_session = getattr(mc.status, "media_session_id", None)
    mc.play_media(url, content_type)
    mc.block_until_active(timeout=CONNECT_TIMEOUT)
    deadline = time.time() + max_wait
    started = finished = ended_early = False
    status = mc.status
    while time.time() < deadline:
        status = mc.status
        session_changed = getattr(status, "media_session_id", None) != previous_session
        if status.player_state in ("PLAYING", "BUFFERING"):
            started = True
        # A short clip can go PLAYING -> IDLE/FINISHED between two polls.
        elif status.player_state == "IDLE":
            if status.idle_reason == "FINISHED" and (started or session_changed):
                finished = True
                break
            if started:
                ended_early = True
                break
        time.sleep(0.5)  # status updates arrive over the socket; poll cheaply
    base = {"device": cc.name, "player_state": status.player_state, "idle_reason": status.idle_reason}
    if finished:
        return {"status": "ok", "device": cc.name}
    if ended_early:
        return {"status": "error", "error": f"playback stopped early ({status.idle_reason})", **base}
    if not started:
        return {"status": "error", "error": "playback did not start", **base}
    return {"status": "timeout", "error": f"playback did not finish within {max_wait:.0f}s", **base}


def stop(device_name, timeout=DISCOVERY_TIMEOUT):
    """Stop playback on a Cast device."""
    cc = _get_device(device_name, timeout)
    if cc is None:
        return {"error": f"device not found: {device_name}"}
    cc.media_controller.stop()
    time.sleep(0.5)
    return {"status": "ok", "device": cc.name}


def pause(device_name, timeout=DISCOVERY_TIMEOUT):
    """Pause playback on a Cast device."""
    cc = _get_device(device_name, timeout)
    if cc is None:
        return {"error": f"device not found: {device_name}"}
    cc.media_controller.pause()
    return {"status": "ok", "device": cc.name}


def set_volume(device_name, level, timeout=DISCOVERY_TIMEOUT):
    """Set volume on a Cast device (0-100)."""
    cc = _get_device(device_name, timeout)
    if cc is None:
        return {"error": f"device not found: {device_name}"}
    cc.set_volume(int(level) / 100.0)
    return {"status": "ok", "device": cc.name, "volume": int(level)}


def get_status(device_name, timeout=DISCOVERY_TIMEOUT):
    """Get status of a Cast device."""
    cc = _get_device(device_name, timeout)
    if cc is None:
        return {"error": f"device not found: {device_name}"}
    status = cc.status
    media = cc.media_controller.status
    return {
        "name": cc.name,
        "model": cc.model_name,
        "volume": round(status.volume_level * 100),
        "app": status.display_name,
        "media_title": media.title if media else None,
        "player_state": media.player_state if media else None,
    }
