"""Music requests: Spotify first (by default), SomaFM radio as the fallback."""

from . import cast, spotify

EVERYWHERE = ("everywhere", "all-speakers", "all-cast", "all")


def resolve_device(device, home):
    """Map "everywhere" to the home's configured group; leave other names as given."""
    if device and device.lower() in EVERYWHERE:
        return home["defaults"].get("everywhere")  # None when the home has none configured
    return device


def stream_for_query(query):
    """First word of the query that is a SomaFM channel or genre keyword, as a channel name."""
    for word in (query or "").lower().replace(",", " ").split():
        hit = cast.resolve_stream(word)
        if hit:
            return hit[0]
    return None


def _somafm(device, stream, query, reason=None):
    if stream:
        hit = cast.resolve_stream(stream)
        channel = hit[0] if hit else stream  # report the channel, not the genre keyword
    else:
        channel = stream_for_query(query)
    if channel is None:
        return {"error": f"no SomaFM channel matches {query!r}", "fallback_reason": reason,
                "hint": "pick the closest channel from references/somafm-channels.md and rerun with --stream"}
    result = cast.play_stream(device, stream=channel)
    result.update({"source": "somafm", "channel": channel})
    if reason:
        result["fallback_reason"] = reason
    return result


def play(query=None, uri=None, stream=None, device=None, home=None):
    """Play music on a device. Returns the result plus `source` and, after a fallback, why."""
    device = resolve_device(device, home)
    if not device:
        return {"error": "no device given and no `everywhere` default in home.toml:"
                         " set defaults.everywhere in home.toml or pass --device"}
    if stream or home["defaults"].get("music") == "somafm":
        return _somafm(device, stream, query)
    try:
        result = spotify.play(uri=uri, query=query, device=device)
    except spotify.SpotifyError as e:
        result = {"error": str(e)}
    if "error" not in result:
        result["source"] = "spotify"
        return result
    if uri and not query:
        return result  # a specific Spotify item has no radio equivalent
    reason = str(result["error"])
    if result.get("detail"):
        reason += f": {result['detail']}"
    return _somafm(device, None, query, reason=reason)
