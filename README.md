# UniFi Command Console (Blood)

A fast, **100% read-only** UniFi telemetry console written in [Blood](https://github.com/anomalyco/blood), combining **UniFi Site Manager** multi-site fleet monitoring with **UniFi Protect & Access** hardware telemetry in a dark petrol-slate precision instrument UI.

## Features
- **Single native Blood binary** (~480 KB stripped ELF) serving HTTP/1.1, in-memory TTL telemetry caching, and strict GET/HEAD-only enforcement (HTTP 405 on any write method).
- **Two skins**: the **UniFi** petrol-slate skin and the default **HiFi** Marantz 2245 skin with backlit analog VU meters, switchable from the top bar.
- **Click-anywhere drill-down modals**: click any 240° SVG radial gauge, site KPI cell, 24-segment WAN uptime bar, or Protect/Access panel to inspect the live underlying objects in a searchable, sortable, resizable table with row detail inspection.
- **Multi-feed live telemetry**:
  - **UniFi Site Manager** (`/v1/hosts`, `/v1/sites`, `/v1/devices`)
  - **UniFi Protect** (optional: cameras, sensors, sirens, chimes, NVR info)
  - **UniFi Access** (Access hubs & readers via Site Manager + optional local Developer API)
- **Zero hardcoded secrets or site IDs**: configured entirely via environment variables.

## Quickstart

### 1. Install Blood
Install the latest Blood compiler from [anomalyco/blood](https://github.com/anomalyco/blood/releases):
```bash
blood --version
```

### 2. Configure environment
Copy `.env.example` to `.env` and fill in your UniFi API key(s):
```bash
cp .env.example .env
# Edit .env with your UNIFI_SM_API_KEY (and optional Protect / Access settings)
```

### 3. Build & Run
```bash
cd unifi-console
blood build --release -o ../unifi-console-bin
cd ..
set -a && source .env && set +a
./unifi-console-bin
```

Open **http://127.0.0.1:8787** in your browser.

**UniFi skin (petrol-slate)**

![UniFi skin overview rendered from sanitized demo data](docs/preview-overview.png)

**HiFi skin (1970s Marantz 2245 stereo receiver, default)**

![HiFi skin overview rendered from sanitized demo data](docs/preview-hifi.png)

*Both previews rendered with `UNIFI_DEMO_MODE=1`: synthetic site names, RFC 5737 documentation WAN IPs (`203.0.113.x`), and documentation MACs (`00:00:5E:00:53:xx`).*

### Skins: UniFi and HiFi

The console ships with two skins, switched with the **UniFi | HiFi** toggle in the top bar:

- **UniFi** — the dark petrol-slate precision instrument UI with 240° radial gauges.
- **HiFi** — a 1970s Marantz 2245 receiver look: oiled walnut cabinet trim, a brushed silver-aluminum faceplate with engraved dark ink, machined aluminum push-buttons, smoked-black dial glass cards, and glowing ice-blue backlit analog VU meters whose needles swing to each metric. Clicking a VU meter opens the same drill-down modal as the radial gauges.

The choice is saved in `localStorage` under `unifi_console_skin` and applied before first paint. The default skin is **HiFi** when nothing is saved. Link directly to a skin with `?skin=hifi` or `?skin=unifi` (the query overrides the saved choice for that view).

### Demo mode (no API keys, sanitized data)
```bash
UNIFI_DEMO_MODE=1 ./unifi-console-bin
```
With `UNIFI_DEMO_MODE` set to `1`, `true`, or `yes`, the Blood server never contacts Ubiquiti. Every `/api/*` route serves `web/demo-overview.json`, a fully synthetic dataset, and the header shows a **Demo data** badge. Use this mode for README screenshots and public demos. Live screenshots belong in `screenshots/`, which is git-ignored because they contain real client site names, WAN IPs, and MACs. Regenerate the demo dataset with `node tools-gen-demo.js`.

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `UNIFI_SM_API_KEY` | Yes | — | UniFi Site Manager API key |
| `UNIFI_PORT` | No | `8787` | Localhost TCP listen port |
| `UNIFI_WEB_DIR` | No | `./web` | Path to static web assets directory |
| `UNIFI_CACHE_TTL_SEC` | No | `60` | Telemetry cache TTL in seconds (min `5`) |
| `UNIFI_CONSOLE_TITLE` | No | `UNIFI COMMAND` | Header console title |
| `UNIFI_PROTECT_BASE_URL` | No | — | Protect Integration API v1 base URL |
| `UNIFI_PROTECT_API_KEY` | No | — | Protect Integration API key |
| `UNIFI_PROTECT_API_KEY_FILE` | No | — | Alternative path to a file containing the Protect API key |
| `UNIFI_ACCESS_BASE_URL` | No | — | Optional local UniFi Access Developer API base URL |
| `UNIFI_ACCESS_API_TOKEN` | No | — | Optional UniFi Access Developer API bearer token |
| `UNIFI_DEMO_MODE` | No | off | Set to `1` to serve the sanitized synthetic dataset in `web/demo-overview.json` instead of live telemetry (no API keys needed) |

## Read-Only Endpoints
- `GET /` — Console UI
- `GET /api/overview` — Combined cached telemetry (`?refresh=1` forces a live poll)
- `GET /api/sites` — Site Manager sites & hosts
- `GET /api/devices` — Site Manager fleet devices
- `GET /api/protect` — Protect cameras, sensors, sirens, chimes, NVR
- `GET /api/access` — Access status & optional live doors
- `GET /api/runtime` — Blood binary metadata, poll latency, cache age, request count

## Note on Outbound TLS
Blood is pre-alpha and its native TLS stack is unaudited, so the Blood server handles HTTP/1.1 serving, routing, caching, and timing natively while invoking `curl` over `std.sys.Process` for outbound HTTPS requests to Ubiquiti APIs.
