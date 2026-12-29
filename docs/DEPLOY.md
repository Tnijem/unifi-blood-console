# Deploy and rollback (Morpheus)

This document covers the extended **Node** collector + read-only API on Morpheus.
It does **not** deploy anything by itself. nginx on Morpheus already authenticates
`noc.nijemtech.com` and reverse-proxies to localhost.

Do not put API keys, ingest tokens, or `.env` contents in git.

## Two runtimes

| Path | Binary / process | What it serves |
| :--- | :--- | :--- |
| UniFi-only (Blood) | `./unifi-console-bin` built from `unifi-console/main.blood` | Existing UniFi Site Manager / Protect / Access console. GET/HEAD only. Demo via `web/demo-overview.json`. |
| Extended (Node) | `node server/index.js` (`npm start`) | Same UniFi overview plus topology, tailnet, traffic, agents, activity, and optional LM Studio. Collector writes `data/snapshots/*.json`. |

Blood stays the UniFi-only binary path. The Node server is the extended homelab dashboard.
Both bind **127.0.0.1** and default to port **8787**. Run only one of them on that port.

nginx continues to terminate TLS and auth for `noc.nijemtech.com` and proxy to
`http://127.0.0.1:8787`. No nginx change is required to switch backends, as long as
the chosen process is listening on that localhost port.

## Prerequisites on Morpheus

- Node.js 18 or newer (`node --version`)
- Repo checkout of this project
- Optional: `tailscale` CLI on PATH (preferred over the Tailscale HTTP API)
- Optional: LM Studio OpenAI-compatible server on localhost
- Environment file **outside git**, for example `/etc/unifi-console.env` or `~/unifi-console/.env`

Copy variable **names** from `.env.example`. Fill secrets only on the host.

## Build / install (Node extended server)

```bash
cd /path/to/unifi-blood-console   # or the Morpheus checkout path
npm test                          # node --test test/*.test.js
# no npm install is required; the server uses only Node built-ins
```

Blood binary (UniFi-only path), unchanged:

```bash
cd unifi-console
blood build --release -o ../unifi-console-bin
```

## Deploy the Node extended server

1. Confirm nothing else must keep port 8787:

   ```bash
   ss -ltnp | grep 8787 || true
   ```

2. Stop the currently running console (Blood **or** Node), using whatever supervisor
   Morpheus already uses (`systemd`, a user service, or the existing start script).
   Example if a systemd unit exists:

   ```bash
   sudo systemctl stop unifi-console
   ```

   If the Blood binary was started by hand:

   ```bash
   pkill -f unifi-console-bin || true
   ```

3. Load environment (names only shown here):

   ```bash
   set -a
   source /path/to/unifi-console.env
   set +a
   ```

   Required for live UniFi: `UNIFI_SM_API_KEY`.
   Optional: Protect / Access vars, `TAILSCALE_*`, `AGENTS_INGEST_PATH`, `INGEST_TOKEN`,
   `LM_STUDIO_BASE_URL`, `UNIFI_DATA_DIR`, `UNIFI_PORT`, `UNIFI_CACHE_TTL_SEC`.

4. Collect once, then start the read-only server on localhost:

   ```bash
   mkdir -p data/snapshots
   npm run collect
   npm start
   ```

   Demo (never calls UniFi, Tailscale, or LM Studio):

   ```bash
   npm run demo
   ```

5. Verify locally on Morpheus (before relying on nginx):

   ```bash
   curl -sS -D- http://127.0.0.1:8787/api/runtime -o /tmp/runtime.json
   curl -sS http://127.0.0.1:8787/api/overview | head
   curl -sS http://127.0.0.1:8787/api/tailnet | head
   ```

   Expect `X-Read-Only: true` and `Cache-Control: no-store`.
   `GET /api/runtime` should report `"language":"Node"` for the extended server.

6. Confirm the existing nginx vhost still proxies `noc.nijemtech.com` to
   `http://127.0.0.1:8787`. Reload nginx only if you changed its config (you should not need to).

Keep the Node process under the same supervisor used previously so it restarts on reboot.
Point the unit `ExecStart` at `node server/index.js` with `WorkingDirectory` set to the repo
and `EnvironmentFile` pointing at the host env file.

## Rollback to the Blood UniFi-only binary

1. Stop the Node server:

   ```bash
   sudo systemctl stop unifi-console
   # or: pkill -f 'node server/index.js'
   ```

2. Start the Blood binary with the same UniFi env vars (Tailscale / LM Studio vars are ignored by Blood):

   ```bash
   set -a && source /path/to/unifi-console.env && set +a
   ./unifi-console-bin
   ```

3. Check:

   ```bash
   curl -sS http://127.0.0.1:8787/api/runtime
   ```

   Blood runtime reports `"language":"Blood"`. nginx can stay unchanged.

To roll forward again, stop Blood and start `npm start` as in the deploy section.

## Read-only and demo notes

- Node allows GET/HEAD everywhere it serves, plus `POST /api/lmstudio/speedtest` and
  authenticated `POST /api/ingest/agents` when `INGEST_TOKEN` is set.
- `UNIFI_DEMO_MODE=1` loads `fixtures/demo-full.json` and never calls live APIs.
- Query `?demo=1` or cookie `unifi_console_demo=1` masks names, hostnames, IPs, MACs,
  and emails on the JSON response even when the process is using live snapshots.
- Snapshot JSON under `data/snapshots/` is git-ignored; do not commit live telemetry.

## What this deploy does not do

- It does not rewrite or replace `unifi-console/main.blood`.
- It does not change nginx auth for `noc.nijemtech.com`.
- It does not open the Node port on a public interface; bind remains `127.0.0.1`.
