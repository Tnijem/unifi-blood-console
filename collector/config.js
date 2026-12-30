'use strict';

const fs = require('fs');
const path = require('path');

function truthy(v) {
  const s = String(v || '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

function credentialCandidates(env, explicitFile, credentialNames) {
  const out = [];
  const file = String(explicitFile || '').trim();
  if (file) out.push(file);
  const credDir = String(env.CREDENTIALS_DIRECTORY || '').trim();
  if (credDir) {
    (credentialNames || []).forEach((name) => {
      out.push(path.join(credDir, name));
    });
  }
  return out;
}

function readKeyFile(paths) {
  for (const file of paths || []) {
    if (!file) continue;
    try {
      const v = fs.readFileSync(file, 'utf8').trim();
      if (v) return v;
    } catch {
      /* try next */
    }
  }
  return '';
}

function readProtectKey(env) {
  const direct = String(env.UNIFI_PROTECT_API_KEY || '').trim();
  if (direct) return direct;
  return readKeyFile(credentialCandidates(
    env,
    env.UNIFI_PROTECT_API_KEY_FILE,
    ['unifi_protect_api_key', 'UNIFI_PROTECT_API_KEY']
  ));
}

function readSmKey(env) {
  const direct = String(env.UNIFI_SM_API_KEY || '').trim();
  if (direct) return direct;
  return readKeyFile(credentialCandidates(
    env,
    env.UNIFI_SM_API_KEY_FILE,
    ['unifi_sm_api_key', 'UNIFI_SM_API_KEY']
  ));
}

function readFirmwareKey(env) {
  const direct = String(env.NOC_FIRMWARE_API_KEY || '').trim();
  if (direct) return direct;
  const fromFile = readKeyFile(credentialCandidates(
    env,
    env.NOC_FIRMWARE_API_KEY_FILE,
    ['unifi_firmware_api_key', 'NOC_FIRMWARE_API_KEY']
  ));
  if (fromFile) return fromFile;
  return '';
}

/** Live writes require the exact string "1" — not true/yes, and not padded/trimmed. */
function firmwareEnabledExact(env) {
  return String(env.NOC_FIRMWARE_UPDATES_ENABLED || '') === '1';
}

function parseFirmwareAllowedUsers(raw) {
  const out = [];
  String(raw || '').split(',').forEach((part) => {
    const s = part.trim();
    if (!s) return;
    const i = s.indexOf(':');
    if (i <= 0) return;
    const provider = s.slice(0, i).trim().toLowerCase();
    let user = s.slice(i + 1).trim();
    if (!provider || !user) return;
    if (user.includes('@')) user = user.toLowerCase();
    out.push({ provider: provider, user: user, key: provider + ':' + user });
  });
  return out;
}

function parseFirmwareAllowedHosts(raw) {
  const s = String(raw || '').trim();
  if (!s) return { all: false, ids: new Set() };
  if (s.toLowerCase() === 'all') return { all: true, ids: new Set() };
  const ids = new Set();
  s.split(',').forEach((p) => {
    const id = p.trim();
    if (id) ids.add(id);
  });
  return { all: false, ids: ids };
}

function isLoopbackAuthUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

function isFirmwareLiveEnabled(cfg) {
  if (!cfg || !cfg.firmwareUpdatesEnabled) return false;
  try {
    if (cfg.firmwareDisableFile && fs.existsSync(cfg.firmwareDisableFile)) return false;
  } catch {
    return false;
  }
  return true;
}

function isFirmwareHostAllowed(cfg, hostId) {
  if (!cfg || !cfg.firmwareAllowedHosts) return false;
  if (cfg.firmwareAllowedHosts.all) return !!hostId;
  return !!(hostId && cfg.firmwareAllowedHosts.ids.has(hostId));
}

const DEFAULT_LOGOUT_URL = 'https://auth.nijemtech.com/logout';

const HIFI_MUSIC_NAMES = ['hifi-track', 'hifi-intro', 'hifi-crackle'];
const HIFI_MUSIC_EXTS = ['.m4a', '.mp3', '.aac', '.ogg', '.wav'];
/** Safe playlist slug: letters/digits plus . _ - ; no dots-only, no separators. */
const HIFI_TRACK_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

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

function findHifiStemInDir(dir, stem) {
  if (!dir) return null;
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

function isSafeHifiTrackSlug(slug) {
  const s = String(slug == null ? '' : slug);
  if (!HIFI_TRACK_SLUG_RE.test(s)) return false;
  if (s === '.' || s === '..') return false;
  if (s.includes('/') || s.includes('\\') || s.includes('\0')) return false;
  return true;
}

/**
 * Optional HIFI_MUSIC_PATH/hifi-playlist.json → { "order": ["bounceback", ...] }.
 * Only returns slugs that pass the allow-list; unknown entries are ignored.
 */
function resolveHifiPlaylistOrder(dir) {
  if (!dir) return null;
  const file = path.join(dir, 'hifi-playlist.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || !Array.isArray(j.order)) return null;
  const order = [];
  const seen = new Set();
  j.order.forEach((item) => {
    const slug = String(item == null ? '' : item).trim();
    if (!isSafeHifiTrackSlug(slug) || seen.has(slug)) return;
    seen.add(slug);
    order.push(slug);
  });
  return order.length ? order : null;
}

/**
 * Discover tracks/<slug>/ entries under the music dir.
 * Only slugs that appear as direct child directories (listed, then validated) are accepted —
 * never trust a client-supplied path segment without this allow-list.
 * Skips folders with missing/unreadable audio (and never uses preview.mp3).
 * Order: hifi-playlist.json when present, else alphabetical by slug.
 */
function resolveHifiPlaylistTracks(dir) {
  if (!dir) return [];
  const tracksRoot = path.join(dir, 'tracks');
  let entries;
  try {
    if (!fs.statSync(tracksRoot).isDirectory()) return [];
    entries = fs.readdirSync(tracksRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const bySlug = new Map();
  entries.forEach((ent) => {
    if (!ent.isDirectory()) return;
    const slug = ent.name;
    if (!isSafeHifiTrackSlug(slug)) return;
    // Resolve through the listed name only — reject if realpath escapes tracksRoot.
    const trackDir = path.resolve(tracksRoot, slug);
    if (trackDir !== tracksRoot && !trackDir.startsWith(tracksRoot + path.sep)) return;
    let st;
    try {
      st = fs.statSync(trackDir);
    } catch {
      return;
    }
    if (!st.isDirectory()) return;
    // Only hifi-track.* — preview.mp3 must never be discovered or served.
    const file = findHifiStemInDir(trackDir, 'hifi-track');
    if (!file) return; // missing / broken audio — omit from rotation
    const resolvedFile = path.resolve(file);
    if (!resolvedFile.startsWith(trackDir + path.sep)) return;
    const base = path.basename(resolvedFile).toLowerCase();
    if (base.startsWith('preview.')) return;
    bySlug.set(slug, {
      slug,
      file: resolvedFile,
      credit: resolveHifiTrackCredit(trackDir),
    });
  });
  if (!bySlug.size) return [];
  const preferred = resolveHifiPlaylistOrder(dir);
  const out = [];
  const used = new Set();
  if (preferred) {
    preferred.forEach((slug) => {
      const hit = bySlug.get(slug);
      if (!hit) return;
      out.push(hit);
      used.add(slug);
    });
  }
  const rest = [...bySlug.keys()].filter((s) => !used.has(s)).sort();
  rest.forEach((slug) => out.push(bySlug.get(slug)));
  return out;
}

/**
 * Locate hifi-track / hifi-intro / hifi-crackle inside dir (.m4a preferred, then .mp3…).
 * When tracks/<slug>/ exists with playable audio, returns a playlist in `tracks`.
 * Intro + crackle always come from the music root (shared across the rotation).
 */
function resolveHifiMusicFiles(dir) {
  if (!dir) {
    return { dir: null, track: null, intro: null, crackle: null, credit: null, tracks: [] };
  }
  const playlist = resolveHifiPlaylistTracks(dir);
  const intro = findHifiStemInDir(dir, 'hifi-intro');
  const crackle = findHifiStemInDir(dir, 'hifi-crackle');
  if (playlist.length) {
    return {
      dir,
      track: playlist[0].file,
      intro,
      crackle,
      credit: playlist[0].credit,
      tracks: playlist,
    };
  }
  const track = findHifiStemInDir(dir, 'hifi-track');
  return {
    dir,
    track,
    intro,
    crackle,
    credit: resolveHifiTrackCredit(dir),
    tracks: [],
  };
}

/**
 * Read optional hifi-track.json beside the audio files.
 * Credit + playlist timing only — no hard-coded titles. https links when present.
 * Ops format fields: title, artist, source, license_note, change_note,
 * duration_seconds, recommended_next_track_crossfade_start_seconds,
 * recommended_next_track_crossfade_seconds.
 */
function resolveHifiTrackCredit(dir) {
  if (!dir) return null;
  const file = path.join(dir, 'hifi-track.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  function httpsOnly(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:') return null;
      return u.toString();
    } catch {
      return null;
    }
  }
  function text(v, max) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    return s.slice(0, max || 200);
  }
  function positiveNumber(v) {
    const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).trim());
    if (!Number.isFinite(n) || n <= 0) return null;
    return n;
  }
  const sourceRaw = j.sourceUrl || j.source_url || j.source || j.url;
  const sourceUrl = httpsOnly(sourceRaw);
  const sourceText = sourceUrl ? null : text(sourceRaw, 160);
  const credit = {
    title: text(j.title, 120),
    artist: text(j.artist, 120),
    sourceUrl,
    source: sourceText,
    licenseName: text(j.licenseName || j.license_note || j.license || j.license_name, 120),
    licenseUrl: httpsOnly(j.licenseUrl || j.license_url),
    changeNote: text(j.changeNote || j.change_note || j.changes, 240),
    durationSeconds: positiveNumber(j.duration_seconds != null ? j.duration_seconds : j.durationSeconds),
    crossfadeStartSeconds: positiveNumber(
      j.recommended_next_track_crossfade_start_seconds != null
        ? j.recommended_next_track_crossfade_start_seconds
        : j.crossfadeStartSeconds
    ),
    crossfadeSeconds: positiveNumber(
      j.recommended_next_track_crossfade_seconds != null
        ? j.recommended_next_track_crossfade_seconds
        : j.crossfadeSeconds
    ),
  };
  if (
    !credit.title && !credit.artist && !credit.licenseName && !credit.licenseUrl &&
    !credit.changeNote && !credit.sourceUrl && !credit.source &&
    credit.durationSeconds == null && credit.crossfadeStartSeconds == null
  ) {
    return null;
  }
  return credit;
}

/**
 * Map a public stem to an absolute file under the music dir.
 * Allowed: track | intro | crackle | track/<listed-slug>
 * Rejects path traversal and any slug not discovered by resolveHifiPlaylistTracks.
 */
function resolveHifiMusicAsset(files, stem) {
  if (!files || !files.dir) return null;
  const raw = String(stem || '').trim();
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.includes('\0')) return null;
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 1) {
    const key = parts[0].toLowerCase();
    // Never serve preview.* (may sit beside hifi-track in track folders).
    if (key === 'preview' || key.startsWith('preview.')) return null;
    if (key === 'track' || key === 'hifi-track') return files.track;
    if (key === 'intro' || key === 'hifi-intro') return files.intro;
    if (key === 'crackle' || key === 'hifi-crackle') return files.crackle;
    return null;
  }
  if (parts.length === 2 && parts[0].toLowerCase() === 'track') {
    const slug = parts[1];
    if (!isSafeHifiTrackSlug(slug)) return null;
    const list = Array.isArray(files.tracks) ? files.tracks : [];
    const hit = list.find((t) => t.slug === slug);
    return hit && hit.file ? hit.file : null;
  }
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
  const resolvedDataDir = path.resolve(dataDir);
  const firmwareDir = path.join(resolvedDataDir, 'firmware');
  const firmwareDisableFile = String(env.NOC_FIRMWARE_DISABLE_FILE || '').trim()
    || path.join(firmwareDir, 'disabled');
  const firmwareKey = readFirmwareKey(env);
  const authCheckRaw = String(env.NOC_AUTH_CHECK_URL || '').trim();
  const authCheckUrl = isLoopbackAuthUrl(authCheckRaw) ? authCheckRaw : '';

  return {
    port: portRaw > 0 && portRaw <= 65535 ? portRaw : 8787,
    webDir: path.resolve(webDir),
    cacheTtlSec: Number.isFinite(ttlRaw) && ttlRaw >= 5 ? ttlRaw : 5,
    consoleTitle: String(env.UNIFI_CONSOLE_TITLE || 'UNIFI COMMAND').trim() || 'UNIFI COMMAND',
    logoutUrl: resolveLogoutUrl(env.LOGOUT_URL),
    hifiMusicDir,
    hifiMusic,
    smApiKey: readSmKey(env),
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
    dataDir: resolvedDataDir,
    snapshotsDir: path.resolve(resolvedDataDir, 'snapshots'),
    fixturesPath: path.resolve(
      String(env.UNIFI_FIXTURES_PATH || '').trim() ||
      path.join(__dirname, '..', 'fixtures', 'demo-full.json')
    ),
    demoOverviewPath: path.resolve(webDir, 'demo-overview.json'),
    // Firmware updates (live writes ship OFF)
    firmwareUpdatesEnabled: firmwareEnabledExact(env),
    firmwareDisableFile: firmwareDisableFile,
    firmwareDir: firmwareDir,
    firmwareApiKey: firmwareKey || readSmKey(env),
    firmwareApiKeyDedicated: !!firmwareKey,
    firmwareAllowedUsers: parseFirmwareAllowedUsers(env.NOC_FIRMWARE_ALLOWED_USERS),
    firmwareAllowedHosts: parseFirmwareAllowedHosts(env.NOC_FIRMWARE_ALLOWED_HOSTS),
    publicOrigin: String(env.NOC_PUBLIC_ORIGIN || 'https://noc.nijemtech.com').trim().replace(/\/$/, '')
      || 'https://noc.nijemtech.com',
    authCheckUrl: authCheckUrl,
    authCheckUrlConfigured: !!authCheckUrl,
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
  resolveHifiTrackCredit,
  resolveHifiPlaylistTracks,
  resolveHifiPlaylistOrder,
  isSafeHifiTrackSlug,
  readProtectKey,
  readSmKey,
  readFirmwareKey,
  firmwareEnabledExact,
  parseFirmwareAllowedUsers,
  parseFirmwareAllowedHosts,
  isLoopbackAuthUrl,
  isFirmwareLiveEnabled,
  isFirmwareHostAllowed,
  HIFI_MUSIC_NAMES,
  HIFI_MUSIC_EXTS,
  HIFI_TRACK_SLUG_RE,
};
