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

const DEFAULT_LOGOUT_URL = 'https://auth.nijemtech.com/logout';

const HIFI_MUSIC_NAMES = ['hifi-track', 'hifi-intro', 'hifi-crackle'];
const HIFI_MUSIC_EXTS = ['.m4a', '.mp3', '.aac', '.ogg', '.wav'];

/**
 * Resolve HIFI_MUSIC_PATH to an absolute directory (or null).
 * Accepts a folder path only — no URLs. Path must exist and be a directory.
 */
function resolveHifiMusicDir(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (/^[a-z]+:/i.test(s) || s.startsWith('//')) return null;
  const resolved = path.resolve(s);
  try {
    if (!fs.statSync(resolved).isDirectory()) return null;
  } catch {
    return null;
  }
  return resolved;
}

/**
 * Locate hifi-track / hifi-intro / hifi-crackle inside dir (.m4a preferred, then .mp3…).
 * Returns { dir, track, intro, crackle } with absolute file paths (optional keys null).
 */
function resolveHifiMusicFiles(dir) {
  if (!dir) return { dir: null, track: null, intro: null, crackle: null };
  function find(stem) {
    for (const ext of HIFI_MUSIC_EXTS) {
      const candidate = path.join(dir, stem + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* continue */
      }
    }
    return null;
  }
  return {
    dir,
    track: find('hifi-track'),
    intro: find('hifi-intro'),
    crackle: find('hifi-crackle'),
  };
}

/**
 * Map a public stem (track|intro|crackle) to an absolute file under the music dir.
 * Rejects anything other than the three known stems (no path traversal).
 */
function resolveHifiMusicAsset(files, stem) {
  if (!files || !files.dir) return null;
  const key = String(stem || '').trim().toLowerCase();
  if (key === 'track' || key === 'hifi-track') return files.track;
  if (key === 'intro' || key === 'hifi-intro') return files.intro;
  if (key === 'crackle' || key === 'hifi-crackle') return files.crackle;
  return null;
}

/**
 * Accept https://… absolute URLs or same-origin paths (/…).
 * Rejects http://, protocol-relative //, javascript:, and empty values.
 */
function resolveLogoutUrl(raw) {
  const fallback = DEFAULT_LOGOUT_URL;
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return fallback;
  if (s.startsWith('/') && !s.startsWith('//')) {
    // Same-origin path only (no scheme, no protocol-relative).
    if (/[\s<>"']/.test(s)) return fallback;
    return s;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    return fallback;
  }
  if (u.protocol !== 'https:') return fallback;
  return u.toString();
}

function loadConfig(env) {
  env = env || process.env;
  const portRaw = parseInt(String(env.UNIFI_PORT || '8787').trim(), 10);
  const ttlRaw = parseInt(String(env.UNIFI_CACHE_TTL_SEC || '60').trim(), 10);
  const dataDir = String(env.UNIFI_DATA_DIR || './data').trim() || './data';
  const webDir = String(env.UNIFI_WEB_DIR || './web').trim() || './web';

  const hifiMusicDir = resolveHifiMusicDir(env.HIFI_MUSIC_PATH);
  const hifiMusic = resolveHifiMusicFiles(hifiMusicDir);

  return {
    port: portRaw > 0 && portRaw <= 65535 ? portRaw : 8787,
    webDir: path.resolve(webDir),
    cacheTtlSec: Number.isFinite(ttlRaw) && ttlRaw >= 5 ? ttlRaw : 5,
    consoleTitle: String(env.UNIFI_CONSOLE_TITLE || 'UNIFI COMMAND').trim() || 'UNIFI COMMAND',
    logoutUrl: resolveLogoutUrl(env.LOGOUT_URL),
    hifiMusicDir,
    hifiMusic,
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

module.exports = {
  loadConfig,
  truthy,
  resolveLogoutUrl,
  DEFAULT_LOGOUT_URL,
  resolveHifiMusicDir,
  resolveHifiMusicFiles,
  resolveHifiMusicAsset,
  HIFI_MUSIC_NAMES,
  HIFI_MUSIC_EXTS,
};
