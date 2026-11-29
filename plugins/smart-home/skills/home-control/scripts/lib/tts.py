"""Speak text on a Cast speaker: macOS `say` renders a WAV, served over local HTTP.

Everything stays on the LAN: no cloud TTS. The speaker fetches the file from
this machine, so the Mac and speaker must share a network.
"""

import functools
import http.server
import os
import shutil
import subprocess
import tempfile
import threading
import wave

from . import cast, discovery

# 16-bit little-endian PCM at 22.05 kHz: plain WAV every Cast device decodes,
# and speech needs no more bandwidth than that.
SAY_FORMAT = "LEI16@22050"
# Extra seconds beyond the clip length for the speaker to fetch and start it.
PLAYBACK_SLACK_S = 15


def wav_duration(path):
    with wave.open(path, "rb") as w:
        return w.getnframes() / float(w.getframerate())


def _render(text, voice, path):
    if shutil.which("say") is None:
        raise RuntimeError("`say` not found: the say command needs macOS")
    cmd = ["say", "-o", path, f"--data-format={SAY_FORMAT}"]
    if voice:
        cmd += ["-v", voice]
    subprocess.run(cmd + [text], check=True, capture_output=True)


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def speak(device_name, text, voice=None):
    with tempfile.TemporaryDirectory(prefix="home-control-tts-") as tmp:
        path = os.path.join(tmp, "say.wav")
        try:
            _render(text, voice, path)
        except (RuntimeError, subprocess.CalledProcessError) as e:
            return {"error": f"tts render failed: {e}"}
        handler = functools.partial(_QuietHandler, directory=tmp)
        server = http.server.ThreadingHTTPServer(("0.0.0.0", 0), handler)  # port 0 = any free port
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = f"http://{discovery.local_ip()}:{server.server_address[1]}/say.wav"
            result = cast.play_and_wait(device_name, url, "audio/wav",
                                        max_wait=wav_duration(path) + PLAYBACK_SLACK_S)
        finally:
            server.shutdown()
            server.server_close()
    result["text"] = text
    return result
