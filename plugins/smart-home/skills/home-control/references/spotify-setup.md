# Spotify setup (one time)

Spotify control uses the Spotify Web API with the Authorization Code + PKCE flow, so it needs a client ID but no client secret. Playback control needs Spotify Premium.

## 1. Create a developer app

At https://developer.spotify.com/dashboard/create:

- **App name / description**: anything, e.g. `home-control`
- **Redirect URIs**: `http://127.0.0.1:8888/callback` — exactly this; click **Add**
- **APIs used**: tick **Web API**
- Accept the Developer Terms (the user does this; do not accept terms on their behalf) and **Save**

Copy the **Client ID** from the app's Basic Information page. The client secret is not used.

## 2. Store the client ID

Put it in the home's env file, `~/.config/home-control/.env` (directory overridable with `HOME_CONTROL_CONFIG_DIR`):

```bash
SPOTIFY_CLIENT_ID=<CLIENT_ID>
```

Or let the CLI write that line (file mode 600):

```bash
uv run home.py spotify --action set-client-id --value <CLIENT_ID>
```

A `SPOTIFY_CLIENT_ID` variable in the process environment overrides the file.

## 3. Log in

```bash
uv run home.py spotify --action login              # opens the browser
uv run home.py spotify --action login --no-browser # prints {"login_url": ...} instead
```

The command waits on `127.0.0.1:8888` until Spotify redirects back. The user clicks **Agree** on the Spotify consent page (granting access is their decision). The token lands in `~/.cache/home-control/spotify_token.json` (mode 600) and refreshes itself; Spotify's refresh-token lifetime for development-mode apps is shown on the app page (180 days at the time of setup).

Scopes requested: `user-read-playback-state`, `user-modify-playback-state`, `user-read-currently-playing`.

## 4. Make Cast speakers visible

Spotify lists a Google Cast speaker or group (type `CastAudio`) only while it holds a Spotify session. To wake one, pick it in a Spotify app's device menu or ask Google Assistant to play Spotify on it. While listed, `transfer` and `play --device` work on it. It drops off the list once another app takes the speaker over (radio, `say`) or it idles.

## Verify

```bash
uv run home.py spotify --action devices   # the speaker is listed
uv run home.py spotify                    # shows track and device
```
