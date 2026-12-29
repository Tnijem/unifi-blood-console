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
Both bind **127.0.0.1**. Production nginx proxies `noc.nijemtech.com` to the localhost port set by
`UNIFI_PORT` (see `.env.example` / the host env file). Run only one of Blood or Node on that port.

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

## Safe private trial (Node on a second localhost port)

Use this path to try the Node dashboard on Morpheus **without** taking
`noc.nijemtech.com` off Blood. Blood keeps the production `UNIFI_PORT`. Node listens on
a different trial port with its own snapshot directory.

1. Confirm Blood still owns the production port and the trial port is free:

   ```bash
   # Replace <PROD_PORT> / <TRIAL_PORT> with the values from your env files
   ss -ltnp | grep -E '<PROD_PORT>|<TRIAL_PORT>' || true
   ```

2. Create a private env file for the trial (names only shown; fill values on the host):

   ```bash
   mkdir -p /tmp/unifi-console-trial/snapshots
   cat > /tmp/unifi-console-trial.env <<'EOF'
   UNIFI_PORT=<TRIAL_PORT>
   UNIFI_DATA_DIR=/tmp/unifi-console-trial
   UNIFI_WEB_DIR=./web
   UNIFI_CACHE_TTL_SEC=60
   EOF
   # Append live keys from the host env file if you want live telemetry.
   # Leave UNIFI_DEMO_MODE=1 in the trial env to serve fixtures only.
   ```

3. Collect once into the trial data dir, then start Node on the trial port only:

   ```bash
   set -a
   source /tmp/unifi-console-trial.env
   # optional: source the live key file after the trial ports/dirs
   set +a
   mkdir -p "$UNIFI_DATA_DIR/snapshots"
   npm run collect
   npm start
   ```

   Record the Node PID printed by the shell (`echo $!` if started in the background)
   or from `ss -ltnp | grep <TRIAL_PORT>`.

4. View privately. The process binds `127.0.0.1` only.

   On Morpheus itself:

   ```bash
   curl -sS -D- "http://127.0.0.1:${UNIFI_PORT}/api/runtime" -o /tmp/runtime-trial.json
   ```

   From a workstation, use an SSH tunnel and open the local URL:

   ```bash
   ssh -L <TRIAL_PORT>:127.0.0.1:<TRIAL_PORT> user@morpheus
   # then browse http://127.0.0.1:<TRIAL_PORT>
   ```

   Do **not** point nginx at the trial port. Production stays on the production `UNIFI_PORT`.

5. Stop the trial without `pkill`. Prefer the supervisor unit if you created one:

   ```bash
   sudo systemctl stop unifi-console-trial
   ```

   If you started Node by hand, stop that exact PID:

   ```bash
   ss -ltnp | grep <TRIAL_PORT>
   kill <PID>
   # wait until the port is free:
   ss -ltnp | grep <TRIAL_PORT> || true
   ```

   Confirm Blood is still listening on the production `UNIFI_PORT` and `noc.nijemtech.com`
   still reports `"language":"Blood"`.

## Switch production from Blood to Node

Do this only after the private trial looks right. nginx stays unchanged.

1. Confirm what currently owns the production `UNIFI_PORT` and record the PID:

   ```bash
   ss -ltnp | grep <PROD_PORT> || true
   ```

2. Stop Blood with the supervisor unit Morpheus already uses, or with that exact PID.
   Do **not** use `pkill`.

   ```bash
   sudo systemctl stop unifi-console
   # or, if Blood was started by hand:
   kill <BLOOD_PID>
   ss -ltnp | grep <PROD_PORT> || true
   ```

3. Load the production environment (names only shown here):

   ```bash
   set -a
   source /path/to/unifi-console.env
   set +a
   ```

   Required for live UniFi: `UNIFI_SM_API_KEY`.
   Optional: Protect / Access vars, `TAILSCALE_*`, `AGENTS_INGEST_PATH`, `INGEST_TOKEN`,
   `LM_STUDIO_BASE_URL`, `UNIFI_DATA_DIR`, `UNIFI_PORT`, `UNIFI_CACHE_TTL_SEC`.
   Production `UNIFI_PORT` must match the port nginx already proxies to. Use a data dir
   that is not the trial dir.

4. Collect once, then start Node on `127.0.0.1:$UNIFI_PORT`:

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
   curl -sS -D- "http://127.0.0.1:${UNIFI_PORT}/api/runtime" -o /tmp/runtime.json
   curl -sS "http://127.0.0.1:${UNIFI_PORT}/api/overview" | head
   curl -sS "http://127.0.0.1:${UNIFI_PORT}/api/tailnet" | head
   ```

   Expect `X-Read-Only: true` and `Cache-Control: no-store`.
   `GET /api/runtime` should report `"language":"Node"` for the extended server.

6. Confirm the existing nginx vhost still proxies `noc.nijemtech.com` to
   `http://127.0.0.1:$UNIFI_PORT`. Reload nginx only if you changed its config (you should not need to).

Keep the Node process under the same supervisor used previously so it restarts on reboot.
Point the unit `ExecStart` at `node server/index.js` with `WorkingDirectory` set to the repo
and `EnvironmentFile` pointing at the host env file.

## Rollback from Node to Blood

1. Record the Node PID, then stop Node with the supervisor unit or that exact PID.
   Do **not** use `pkill`.

   ```bash
   ss -ltnp | grep <PROD_PORT> || true
   sudo systemctl stop unifi-console
   # or: kill <NODE_PID>
   ss -ltnp | grep <PROD_PORT> || true
   ```

2. Start the Blood binary with the same UniFi env vars (Tailscale / LM Studio vars are ignored by Blood):

   ```bash
   set -a && source /path/to/unifi-console.env && set +a
   ./unifi-console-bin
   ```

3. Check:

   ```bash
   curl -sS "http://127.0.0.1:${UNIFI_PORT}/api/runtime"
   ```

   Blood runtime reports `"language":"Blood"`. nginx can stay unchanged.

To roll forward again, stop Blood by unit or exact PID and start `npm start` as in the switch-over section.

## Read-only and demo notes

- Node allows GET/HEAD everywhere it serves, plus `POST /api/lmstudio/speedtest` and
  authenticated `POST /api/ingest/agents` when `INGEST_TOKEN` is set.
- `UNIFI_DEMO_MODE=1` loads `fixtures/demo-full.json` (or `UNIFI_FIXTURES_PATH`) and never calls live APIs.
  If a fixture response still contains a known real host name or domain, the server masks it.
- The collector never writes credentials into snapshot JSON.
- Bind remains `127.0.0.1`; do not open the Node port on a public interface.
