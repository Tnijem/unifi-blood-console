'use strict';

const fs = require('fs');
const path = require('path');

function truthy(v) {
  const s = String(v || '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

function readProtectKey(env) {
  const direct = String(env.UNIFI_PROTECT_API_KEY || '').trim();
  if (direct) return direct;
  const file = String(env.UNIFI_PROTECT_API_KEY_FILE || '').trim();
  if (!file) return '';
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function loadConfig(env) {
  env = env || process.env;
  const portRaw = parseInt(String(env.UNIFI_PORT || '8787').trim(), 10);
  const ttlRaw = parseInt(String(env.UNIFI_CACHE_TTL_SEC || '60').trim(), 10);
  const dataDir = String(env.UNIFI_DATA_DIR || './data').trim() || './data';
  const webDir = String(env.UNIFI_WEB_DIR || './web').trim() || './web';

  return {
    port: portRaw > 0 && portRaw <= 65535 ? portRaw : 8787,
    webDir: path.resolve(webDir),
    cacheTtlSec: Number.isFinite(ttlRaw) && ttlRaw >= 5 ? ttlRaw : 5,
    consoleTitle: String(env.UNIFI_CONSOLE_TITLE || 'UNIFI COMMAND').trim() || 'UNIFI COMMAND',
    smApiKey: String(env.UNIFI_SM_API_KEY || '').trim(),
    protectBaseUrl: String(env.UNIFI_PROTECT_BASE_URL || '').trim().replace(/\/$/, ''),
    protectApiKey: readProtectKey(env),
    accessBaseUrl: String(env.UNIFI_ACCESS_BASE_URL || '').trim().replace(/\/$/, ''),
    accessApiToken: String(env.UNIFI_ACCESS_API_TOKEN || '').trim(),
    demoMode: truthy(env.UNIFI_DEMO_MODE),
    tailscaleApiKey: String(env.TAILSCALE_API_KEY || '').trim(),
    tailscaleTailnet: String(env.TAILSCALE_TAILNET || '').trim(),
    tailscaleStatusCmd: String(env.TAILSCALE_STATUS_CMD || 'tailscale').trim() || 'tailscale',
    agentsIngestPath: String(env.AGENTS_INGEST_PATH || '').trim(),
    ingestToken: String(env.INGEST_TOKEN || '').trim(),
    lmStudioBaseUrl: String(env.LM_STUDIO_BASE_URL || '').trim().replace(/\/$/, ''),
    dataDir: path.resolve(dataDir),
    snapshotsDir: path.resolve(dataDir, 'snapshots'),
    fixturesPath: path.resolve(__dirname, '..', 'fixtures', 'demo-full.json'),
    demoOverviewPath: path.resolve(webDir, 'demo-overview.json'),
  };
}

module.exports = { loadConfig, truthy };
