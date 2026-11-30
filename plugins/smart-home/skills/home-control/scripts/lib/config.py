"""Per-home configuration, kept outside the plugin so it works in any home.

Two files in the config directory (default ~/.config/home-control, override
with HOME_CONTROL_CONFIG_DIR):

- .env       secrets and IDs, e.g. SPOTIFY_CLIENT_ID. Process env vars win.
- home.toml  this home's speakers, lights and defaults. Generate it with
             `home.py config --init` (from a network scan), then edit rooms.
"""

import json
import os



class ConfigError(Exception):
    """home.toml or .env cannot be used; the message names the file and the fix."""


def _toml_parser():
    """tomllib (Python 3.11+) or tomli, imported lazily so commands that need no
    config (lights, say) still run without it. None when neither is installed."""
    try:
        import tomllib
        return tomllib
    except ModuleNotFoundError:
        pass
    try:
        import tomli
        return tomli
    except ModuleNotFoundError:
        return None


CONFIG_DIR = os.environ.get("HOME_CONTROL_CONFIG_DIR", os.path.expanduser("~/.config/home-control"))
ENV_FILE = os.path.join(CONFIG_DIR, ".env")
HOME_FILE = os.path.join(CONFIG_DIR, "home.toml")

DEFAULTS = {"music": "spotify"}  # spotify | somafm


# --- .env -------------------------------------------------------------------

def parse_env(text):
    """KEY=VALUE lines; ignores blanks, comments, malformed lines; strips quotes and `export`."""
    values = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        key, value = line.split("=", 1)
        key = key.strip()
        if not key or " " in key:
            continue
        value = value.strip()
        end = value.find(value[:1], 1) if value[:1] in ('"', "'") else -1
        if end != -1:
            value = value[1:end]  # quoted: anything after the closing quote (a comment) is dropped
        else:
            value = value.split(" #", 1)[0].strip()
        values[key] = value
    return values


def _read_env_file():
    try:
        with open(ENV_FILE) as f:
            return parse_env(f.read())
    except OSError:  # missing, unreadable, or not a file: behave as if unset
        return {}


def get(key, default=None):
    """Process environment first, then the .env file."""
    return os.environ.get(key) or _read_env_file().get(key) or default


def write_private(path, text):
    """Write a secrets file owner-only from the first byte, fixing a pre-existing file's mode too."""
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        os.fchmod(f.fileno(), 0o600)
        f.write(text)


def _format_env_value(value):
    value = str(value)
    if any(c in value for c in " #\t"):
        quote = "'" if '"' in value else '"'
        return f"{quote}{value}{quote}"
    return value


def set_env_value(key, value):
    """Set one key in the .env file, keeping other lines (one line per key); file is owner-only."""
    lines = []
    if os.path.exists(ENV_FILE):
        with open(ENV_FILE) as f:
            lines = f.read().splitlines()
    new_line = f"{key}={_format_env_value(value)}"
    out, placed = [], False
    for line in lines:
        if parse_env(line).get(key) is not None:
            if not placed:
                out.append(new_line)
                placed = True
            continue  # drop duplicates of this key
        out.append(line)
    if not placed:
        out.append(new_line)
    write_private(ENV_FILE, "\n".join(out) + "\n")
    return ENV_FILE


# --- home.toml ----------------------------------------------------------------

def load_home():
    """Read home.toml; raises ConfigError (naming the file) when it cannot be used."""
    if not os.path.exists(HOME_FILE):
        data, configured = {}, False
    else:
        toml = _toml_parser()
        if toml is None:
            raise ConfigError(f"cannot read {HOME_FILE}: no TOML parser on Python < 3.11."
                              " Run `uv run home.py ...`, or `python3 -m pip install tomli`")
        try:
            with open(HOME_FILE, "rb") as f:
                data = toml.load(f)
        except toml.TOMLDecodeError as e:
            raise ConfigError(f"invalid TOML in {HOME_FILE}: {e}") from e
        except OSError as e:
            raise ConfigError(f"cannot read {HOME_FILE}: {e}") from e
        configured = True
    return {
        "configured": configured,
        "path": HOME_FILE,
        "defaults": {**DEFAULTS, **data.get("defaults", {})},
        "speakers": data.get("speakers", []),
        "lights": data.get("lights", []),
    }


def _q(s):
    return json.dumps(s, ensure_ascii=False)  # a JSON string is a valid TOML basic string


def render_home(devices):
    """TOML template for this home from a discovery result."""
    casts = [d for d in devices if d.get("type") == "cast"]
    lights = [d for d in devices if d.get("type") == "yeelight"]
    groups = [d["name"] for d in casts if "group" in (d.get("model") or "").lower()]
    out = [
        "# home-control: this home's devices and defaults.",
        "# Generated by `home.py config --init`; edit freely. Names must match the",
        "# devices' own names (as shown by `home.py discover`).",
        "",
        "[defaults]",
        'music = "spotify"  # spotify | somafm: source tried first for music requests',
    ]
    if groups:
        out.append(f"everywhere = {_q(groups[0])}  # speaker or group for \"everywhere\" / \"all speakers\"")
    for d in casts:
        out += ["", "[[speakers]]", f"name = {_q(d['name'])}", f"model = {_q(d.get('model') or '')}",
                'room = ""  # optional: what you call it, e.g. "kitchen"']
    for d in lights:
        out += ["", "[[lights]]", f"name = {_q(d['name'])}", 'room = ""']
    return "\n".join(out) + "\n"


def write_home(devices):
    if os.path.exists(HOME_FILE):
        return {"error": f"{HOME_FILE} already exists; edit it, or delete it and rerun --init"}
    os.makedirs(os.path.dirname(HOME_FILE), exist_ok=True)
    with open(HOME_FILE, "w") as f:
        f.write(render_home(devices))
    return {"status": "ok", "path": HOME_FILE}
