#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["pychromecast", "tomli; python_version < '3.11'"]
# ///
"""Unified home control CLI. All output is JSON.

Run with `uv run home.py …` so pychromecast is always available, whichever
Python is active.
"""

import argparse
import json

from lib import cast, config, discovery, music, spotify, tts, yeelight


def cmd_discover(args):
    devices = discovery.discover_all(timeout=args.timeout, use_cache=False)
    out = {"devices": devices, "count": len(devices)}
    if discovery.LAST_ERRORS:
        out["errors"] = discovery.LAST_ERRORS
    return out


def cmd_status(args):
    devices = discovery.discover_all(use_cache=args.cached)
    results = []
    for d in devices:
        if d["type"] == "yeelight":
            try:
                status = yeelight.get_status(d["host"])
                status["name"] = d["name"]
                status["type"] = "yeelight"
                status["host"] = d["host"]
                results.append(status)
            except Exception as e:
                results.append({"name": d["name"], "type": "yeelight", "error": str(e)})
        elif d["type"] == "cast":
            try:
                status = cast.get_status(d["name"])
                status["type"] = "cast"
                results.append(status)
            except Exception as e:
                results.append({"name": d["name"], "type": "cast", "error": str(e)})
    return {"devices": results}


def cmd_lights(args):
    devices = discovery.discover_all()
    matches = discovery.match_device(devices, args.device)
    lights = [d for d in matches if d["type"] == "yeelight"]

    if not lights:
        return {"error": f"no lights matching '{args.device}'"}

    results = []
    for light in lights:
        ip = light["host"]
        try:
            if args.action == "on":
                resp = yeelight.set_power(ip, "on")
            elif args.action == "off":
                resp = yeelight.set_power(ip, "off")
            elif args.action == "toggle":
                resp = yeelight.toggle(ip)
            elif args.action == "brightness":
                if args.value is None:
                    results.append({"name": light["name"], "error": "brightness requires --value (1-100)"})
                    continue
                resp = yeelight.set_brightness(ip, args.value)
            elif args.action == "ct":
                if args.value is None:
                    results.append({"name": light["name"], "error": "ct requires --value (1700-6500)"})
                    continue
                resp = yeelight.set_ct(ip, args.value)
            else:
                results.append({"name": light["name"], "error": f"unknown action: {args.action}"})
                continue

            results.append({"name": light["name"], "status": "ok", "response": resp})
        except Exception as e:
            results.append({"name": light["name"], "error": str(e)})

    return {"results": results}


def _multi_room_targets():
    """The home's `everywhere` device; else speaker groups; else every speaker."""
    everywhere = config.load_home()["defaults"].get("everywhere")
    if everywhere:
        return [{"name": everywhere}]
    devices = discovery.discover_all()
    groups = [d for d in devices if d["type"] == "cast" and "group" in d.get("model", "").lower()]
    return groups if groups else discovery.match_device(devices, "all-speakers")


def _is_all_speakers(device):
    return device.lower() in music.EVERYWHERE


def cmd_cast(args):
    if args.action == "play":
        if _is_all_speakers(args.device):
            return {"results": [cast.play_stream(d["name"], url=args.url, stream=args.stream)
                                for d in _multi_room_targets()]}
        return cast.play_stream(args.device, url=args.url, stream=args.stream)

    elif args.action == "stop":
        if _is_all_speakers(args.device):
            return {"results": [cast.stop(d["name"]) for d in _multi_room_targets()]}
        return cast.stop(args.device)

    elif args.action == "pause":
        return cast.pause(args.device)

    elif args.action == "volume":
        if args.volume is None:
            return {"error": "volume requires --volume (0-100)"}
        return cast.set_volume(args.device, args.volume)

    elif args.action == "status":
        return cast.get_status(args.device)

    return {"error": f"unknown action: {args.action}"}


def cmd_spotify(args):
    a = args.action
    if a == "set-client-id":
        if not args.value:
            return {"error": "set-client-id requires --value <CLIENT_ID>"}
        return spotify.set_client_id(args.value)
    if a == "login":
        return spotify.login(open_browser=not args.no_browser)
    if a == "devices":
        return {"devices": [{k: d.get(k) for k in ("name", "type", "is_active", "volume_percent")}
                            for d in spotify.devices()]}
    if a == "transfer":
        if not args.device:
            return {"error": "transfer requires --device"}
        return spotify.transfer(args.device)
    if a == "play":
        return spotify.play(uri=args.uri, query=args.query, device=args.device)
    if a == "pause":
        return spotify.simple("PUT", "/me/player/pause")
    if a == "resume":
        return spotify.simple("PUT", "/me/player/play")
    if a == "next":
        return spotify.simple("POST", "/me/player/next")
    if a == "previous":
        return spotify.simple("POST", "/me/player/previous")
    if a == "volume":
        if args.volume is None:
            return {"error": "volume requires --volume (0-100)"}
        return spotify.set_volume(args.volume, device=args.device)
    return spotify.now_playing()


def cmd_say(args):
    return tts.speak(args.device, args.text, voice=args.voice)


def cmd_config(args):
    if args.init:
        devices = discovery.discover_all(use_cache=False)
        if discovery.LAST_ERRORS:
            return {"error": "scan failed; not writing home.toml", "errors": discovery.LAST_ERRORS}
        return config.write_home(devices)
    home = config.load_home()
    home["env_file"] = config.ENV_FILE
    home["spotify_client_id_set"] = bool(config.get("SPOTIFY_CLIENT_ID"))
    if not home["configured"]:
        home["hint"] = "no home.toml yet: run `home.py config --init` to create it from a network scan"
    return home


def cmd_play(args):
    if not (args.query or args.uri or args.stream):
        return {"error": "play needs --query, --uri or --stream"}
    return music.play(query=args.query, uri=args.uri, stream=args.stream,
                      device=args.device or "everywhere", home=config.load_home())


def main():
    parser = argparse.ArgumentParser(description="Home device control CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    # discover
    p_discover = sub.add_parser("discover", help="Discover all devices on the network")
    p_discover.add_argument("--timeout", type=int, default=cast.DISCOVERY_TIMEOUT)

    # status
    p_status = sub.add_parser("status", help="Get status of all devices")
    p_status.add_argument("--cached", action="store_true", help="Use cached device list")

    # lights
    p_lights = sub.add_parser("lights", help="Control Yeelight bulbs")
    p_lights.add_argument("--device", required=True, help="Device name (fuzzy match) or 'all-lights'")
    p_lights.add_argument("--action", required=True, choices=["on", "off", "toggle", "brightness", "ct"])
    p_lights.add_argument("--value", type=int, help="Value for brightness (1-100) or ct (1700-6500)")

    # cast
    p_cast = sub.add_parser("cast", help="Control Google Cast devices")
    p_cast.add_argument("--device", required=True, help="Device name (fuzzy match) or 'all-speakers'")
    p_cast.add_argument("--action", required=True, choices=["play", "stop", "pause", "volume", "status"])
    p_cast.add_argument("--url", help="Media URL to play")
    p_cast.add_argument("--stream", help="SomaFM stream name or genre keyword")
    p_cast.add_argument("--volume", type=int, help="Volume level (0-100)")

    # spotify
    p_spot = sub.add_parser("spotify", help="Control Spotify playback via the Web API (Spotify Connect)")
    p_spot.add_argument("--action", default="now",
                        choices=["now", "devices", "play", "transfer", "pause", "resume", "next", "previous",
                                 "volume", "login", "set-client-id"])
    p_spot.add_argument("--device", help="Spotify Connect device name (fuzzy match), e.g. a Cast group")
    p_spot.add_argument("--uri", help="spotify: URI or open.spotify.com link (track, album, playlist)")
    p_spot.add_argument("--query", help="Search text; plays the top matching playlist")
    p_spot.add_argument("--volume", type=int, help="Volume level (0-100)")
    p_spot.add_argument("--value", help="Value for set-client-id")
    p_spot.add_argument("--no-browser", action="store_true", help="login: print the URL instead of opening it")

    # say
    p_say = sub.add_parser("say", help="Speak text on a Cast speaker (macOS `say`, served on the LAN)")
    p_say.add_argument("--device", required=True, help="Cast device or group name (fuzzy match)")
    p_say.add_argument("--text", required=True, help="Text to speak")
    p_say.add_argument("--voice", help="macOS voice name (`say -v ?` lists them)")

    # play (music: default source first, SomaFM fallback)
    p_play = sub.add_parser("play", help="Play music: Spotify first (default), SomaFM radio as fallback")
    p_play.add_argument("--query", help="What to play, e.g. 'japanese jazz' (Spotify playlist search / SomaFM genre)")
    p_play.add_argument("--uri", help="Specific Spotify URI or open.spotify.com link")
    p_play.add_argument("--stream", help="Force SomaFM: channel or genre keyword")
    p_play.add_argument("--device", help="Speaker or group (fuzzy); default: the home's `everywhere` device")

    # config
    p_config = sub.add_parser("config", help="Show this home's config (home.toml, .env status)")
    p_config.add_argument("--init", action="store_true", help="Create home.toml from a network scan")

    args = parser.parse_args()

    dispatch = {
        "discover": cmd_discover,
        "status": cmd_status,
        "lights": cmd_lights,
        "cast": cmd_cast,
        "spotify": cmd_spotify,
        "say": cmd_say,
        "play": cmd_play,
        "config": cmd_config,
    }

    try:
        result = dispatch[args.command](args)
    except spotify.SpotifyError as e:
        result = {"error": str(e)}
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
