# UniFi Command Console

A **100% read-only** UniFi + homelab telemetry console. The original UniFi-only path is a native [Blood](https://github.com/anomalyco/blood) binary. The extended dashboard (topology, Tailscale, traffic, agents, activity, LM Studio) is a Node collector + localhost API that serves the same `web/` UI.

Live host: `https://noc.nijemtech.com` (nginx auth on Morpheus → `127.0.0.1:8787`). **This repo does not deploy**; see [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Features

- **Three skins**: UniFi petrol-slate gauges, default **HiFi** Marantz 2245 VU meters, and **Robbie** dusk-glass (original artwork).
- **Devices / Agents / Activity** views with animated fleet topology, host cards, traffic sparklines, agents ingest, and activity timeline.
- **Click-anywhere drill-down modals** (shared sortable / resizable table).
- **Optional feeds**: UniFi Site Manager, Protect, Access, Tailscale (`tailscale status --json` or API), LM Studio, agents JSON ingest.
- **Demo mode**: `UNIFI_DEMO_MODE=1` serves fixtures; UI toggle / `?demo=1` / cookie masks identifying fields **on the server**.
- **Read-only** toward UniFi, Tailscale, and hosts. GET/HEAD only, except `POST /api/lmstudio/speedtest` and authenticated `POST /api/ingest/agents`.

## Quickstart (extended Node server)

```bash
cp .env.example .env
# Optional: set UNIFI_SM_API_KEY and other vars by name from .env.example
npm test
UNIFI_DEMO_MODE=1 npm start
```

Open **http://127.0.0.1:8787**. Prefer this path for the full homelab UI.

### UniFi-only Blood binary

```bash
cd unifi-console
blood build --release -o ../unifi-console-bin   # Blood 0.0.25
cd ..
set -a && source .env && set +a
./unifi-console-bin
```

Blood serves the original UniFi overview only (no Tailscale / agents / LM Studio APIs).

## Skins

Toggle **UniFi | HiFi | Robbie** in the top bar (saved in `localStorage` as `unifi_console_skin`; default **HiFi**). Link with `?skin=hifi`, `?skin=unifi`, or `?skin=robbie`. Unknown values fall back to HiFi. Skin ids and the Robbie label live in `web/skins.js`.

![HiFi devices overview](docs/acceptance/hifi-devices-1440.png)

![UniFi devices overview](docs/acceptance/unifi-devices-1440.png)

![Robbie devices overview](docs/acceptance/robbie-devices-1440.png)

More acceptance shots (all three skins @ 1440 / 1024 / 850 / 390, plus 390×664 modals) live in [`docs/acceptance/`](docs/acceptance/).

**Robbie** uses an original dusk SVG background and mark, smoked-glass panels, mint status dots, and warm-gold topology packets. Music and VU needles remain **HiFi-only**. Same data and shared components as the other skins — not a fork.

## Demo mode

```bash
npm run demo
# or: UNIFI_DEMO_MODE=1 npm start
```

- Env demo loads `fixtures/demo-full.json` (Blood uses `web/demo-overview.json`) and never calls live APIs.
- The **Demo mode** toggle sets cookie `unifi_console_demo=1` and `?demo=1`; the Node API masks names, hostnames, IPs, MACs, and emails before JSON reaches the browser and sends `X-Demo-Mode: true`.
- Regenerate UniFi demo overview: `npm run gen:demo`. Extended fixtures: `npm run gen:fixtures`. Large invented fleet (51 sites / ~421 devices / 13 tailnet hosts): `npm run gen:fixtures:large` → `fixtures/demo-large.json`. Serve it with `UNIFI_FIXTURES_PATH=./fixtures/demo-large.json UNIFI_DEMO_MODE=1 npm start`.

### Running without root (systemd credentials)

The collector reads Protect / Site Manager key files from `UNIFI_*_API_KEY_FILE` when set, or from `$CREDENTIALS_DIRECTORY` (systemd `LoadCredential=`). See [`docs/systemd/unifi-console.example.service`](docs/systemd/unifi-console.example.service) for a `DynamicUser=` + `LoadCredential=` example. Do not put real hostnames or secret paths in the repo.

### Fixtures

Both files hold invented data only.

| File | Size of fleet | Regenerate | Used by |
| :--- | :--- | :--- | :--- |
| `fixtures/demo-full.json` | 22 sites | `npm run gen:fixtures` | Env demo mode |
| `fixtures/demo-large.json` | 51 sites, 51 consoles, 421 devices, 13 tailnet hosts | `npm run gen:fixtures:large` | Scale checks; the server does not load it by default |

## Environment variables

Copy `.env.example`. Names only (no secrets in git):

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `UNIFI_SM_API_KEY` | Live UniFi | — | Site Manager API key |
| `UNIFI_PORT` | No | `8787` | Localhost listen port |
| `UNIFI_WEB_DIR` | No | `./web` | Static assets |
| `UNIFI_CACHE_TTL_SEC` | No | `60` | Snapshot / cache TTL (min 5) |
| `UNIFI_CONSOLE_TITLE` | No | `UNIFI COMMAND` | Header title |
| `UNIFI_PROTECT_BASE_URL` / `UNIFI_PROTECT_API_KEY` / `UNIFI_PROTECT_API_KEY_FILE` | No | — | Protect Integration API |
| `UNIFI_SM_API_KEY_FILE` | No | — | Optional Site Manager key file (also reads `$CREDENTIALS_DIRECTORY/unifi_sm_api_key`) |
| `UNIFI_ACCESS_BASE_URL` / `UNIFI_ACCESS_API_TOKEN` | No | — | Access Developer API |
| `UNIFI_DEMO_MODE` | No | off | Serve fixtures only |
| `UNIFI_FIXTURES_PATH` | No | `fixtures/demo-full.json` | Demo fixture JSON (e.g. `fixtures/demo-large.json`) |
| `CREDENTIALS_DIRECTORY` | No | — | Set by systemd `LoadCredential=`; key files are read from here when `*_API_KEY_FILE` is unset |
| `UNIFI_DATA_DIR` | No | `./data` | Snapshot directory |
| `TAILSCALE_STATUS_CMD` | No | `tailscale` | CLI for `status --json` |
| `TAILSCALE_API_KEY` / `TAILSCALE_TAILNET` | No | — | Fallback if CLI missing |
| `AGENTS_INGEST_PATH` | No | — | Agents JSON file (see `docs/ingest/agents.example.json`) |
| `INGEST_TOKEN` | No | — | Bearer for `POST /api/ingest/agents` |
| `LM_STUDIO_BASE_URL` | No | — | OpenAI-compatible base (e.g. `http://127.0.0.1:1234/v1`) |
| `LOGOUT_URL` | No | `https://auth.nijemtech.com/logout` | Header **Log out** link (https or same-origin `/path`). Clears shared `nijemtech_sso` for NOC, Brains, and Fleet via the existing auth service — this app does not implement auth. |
| `HIFI_MUSIC_PATH` | No | — | Directory of decorative HiFi music files (`hifi-track`, optional `hifi-intro` + `hifi-crackle`; `.m4a` preferred, `.mp3` fallback). Served from `/hifi-music/{track,intro,crackle}` with HTTP Range. Audio is not committed to the repo. |

### HiFi VU needles (decorative)

HiFi-skin analog meters use a shared `requestAnimationFrame` ballistics loop (`web/vu-needles.js`). Bounce is **decorative** (music-like envelope), not live traffic. Intensity may scale with real signals where available:

| Meter | Intensity signal |
| :--- | :--- |
| Sites Online / Devices Online | Total Wi‑Fi + wired clients |
| WAN Uptime | Site traffic counters when `/api/traffic` is present; else idle sway |
| Protect Gear / Cameras | Protect camera + sensor count |
| Firmware / Access | Idle constant sway only |

Printed numbers and accessible values stay fixed. Offline / missing data parks the needle with no sway. Hover, focus, or touch-hold freezes a meter on its true reading. Optional HiFi music (when configured) drives needles from Web Audio analysers instead of the synthetic bounce while playing.

## API (Node)

All JSON responses: `Cache-Control: no-store`, `X-Read-Only: true`.

| Method | Path | Notes |
| :--- | :--- | :--- |
| GET | `/`, `/assets/*` | UI |
| GET | `/api/hifi-music` | Manifest for optional HiFi track/intro/crackle URLs |
| GET | `/hifi-music/{track,intro,crackle}` | Audio bytes (Range); only when `HIFI_MUSIC_PATH` is set |
| GET | `/api/overview` | UniFi + topology, tailnet, traffic, agents, activity, lmstudio (`?refresh=1`) |
| GET | `/api/sites`, `/devices`, `/protect`, `/access`, `/runtime` | Compat |
| GET | `/api/topology`, `/tailnet`, `/traffic`, `/agents`, `/activity` | Homelab feeds |
| GET | `/api/lmstudio/models` | Or `{ configured:false, reason }` |
| POST | `/api/lmstudio/speedtest` | `{ model }` → tok/s (disabled in env demo) |
| POST | `/api/ingest/agents` | Requires `Authorization: Bearer $INGEST_TOKEN` |

Missing sources return structured unavailable reasons — metrics are never invented.

## Tests

```bash
npm test                 # node:test (mask, collect, API)
npm run lint
# optional a11y / screenshots (needs Chrome + npm i playwright-core axe-core):
npm i --no-save playwright-core axe-core
UNIFI_DEMO_MODE=1 npm start &
npm run test:a11y
npm run test:screenshots
```

## Deploy / rollback

Exact Morpheus steps (Node extended vs Blood rollback, no production changes from this PR): [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Note on outbound TLS (Blood)

Blood’s native TLS is unaudited; the Blood binary uses `curl` via `std.sys.Process` for Ubiquiti HTTPS. The Node server uses Node `fetch`.
