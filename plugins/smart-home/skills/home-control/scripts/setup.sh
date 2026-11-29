#!/bin/bash
# Setup for home-control. With uv installed, nothing to install:
# `uv run home.py` reads pychromecast from the script's inline metadata.

set -e

mkdir -p ~/.cache/home-control

if command -v uv >/dev/null 2>&1; then
    echo "uv found: run commands with 'uv run home.py ...' (pychromecast is installed on demand)."
else
    echo "uv not found; installing pychromecast into the current python3..."
    python3 -m pip install pychromecast
    # home.toml needs a TOML parser: built in from Python 3.11, `tomli` before that.
    # The check exits 0 (success) only on Python < 3.11.
    if python3 -c 'import sys; sys.exit(sys.version_info >= (3, 11))'; then
        python3 -m pip install tomli
    fi
    echo "Run commands with 'python3 home.py ...'. Installing uv (brew install uv) avoids Python-version drift."
fi

echo "Test with: (cd $(dirname "$0") && uv run home.py discover)"
