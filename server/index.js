'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const {
  loadConfig,
  resolveHifiMusicAsset,
} = require('../collector/config');
const { buildOverviewPayload, collectOnce, latestPath } = require('../collector/collect');
const { maskPayload, containsKnownRealIdentifiers } = require('../collector/mask');
const { listModels, runSpeedtest } = require('../collector/sources/lmstudio');
const { writeAgents, readAgents } = require('../collector/sources/agents');
const { createFirmwareUpdates } = require('./firmware-updates');
const { isFirmwareLiveEnabled } = require('../collector/config');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

const READ_ONLY_MSG = {
  error: 'read-only console: only GET/HEAD allowed, except POST /api/lmstudio/speedtest, authenticated POST /api/ingest/agents, and firmware update POSTs when enabled',
};

const FIRMWARE_POSTS = new Set([
  '/api/firmware/preview',
  '/api/firmware/jobs',
]);

function isFirmwarePostPath(pathname) {
  if (FIRMWARE_POSTS.has(pathname)) return true;
  const m = String(pathname || '').match(/^\/api\/firmware\/jobs\/([^/]+)\/(stop|recheck|dismiss)$/);
  return !!m;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i === -1) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function requestWantsMask(req, url) {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.unifi_console_demo === '1') return true;
  if (url.searchParams.get('demo') === '1') return true;
  return false;
}

function send(res, status, headers, body, headOnly) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body == null ? '' : String(body));
  const h = Object.assign({
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Read-Only': 'true',
  }, headers || {});
  res.writeHead(status, h);
  if (headOnly) res.end();
  else res.end(buf);
}

function sendJson(res, status, obj, extraHeaders, headOnly) {
  send(res, status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, extraHeaders || {}), JSON.stringify(obj), headOnly);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || 65536)) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safeJoin(root, rel) {
  const resolved = path.resolve(root, rel);
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

function injectLogoutUrl(html, logoutUrl) {
  const safe = String(logoutUrl || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return String(html).replace(/<a\b[^>]*\bid=["']logout-link["'][^>]*>/i, (tag) => {
    if (/\bhref=["'][^"']*["']/i.test(tag)) {
      return tag.replace(/\bhref=["'][^"']*["']/i, 'href="' + safe + '"');
    }
    return tag.replace(/>$/, ' href="' + safe + '">');
  });
}

function serveStatic(cfg, urlPath, res, headOnly) {
  let rel = urlPath;
  if (rel === '/' || rel === '/index.html') rel = 'index.html';
  else if (rel.startsWith('/assets/')) rel = rel.slice('/assets/'.length);
  else return false;

  const file = safeJoin(cfg.webDir, rel);
  if (!file) {
    sendJson(res, 400, { error: 'invalid path' }, {}, headOnly);
    return true;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'asset not found' }, {}, headOnly);
      return;
    }
    const ext = path.extname(file).toLowerCase();
    let body = data;
    if (rel === 'index.html') {
      body = Buffer.from(injectLogoutUrl(data.toString('utf8'), cfg.logoutUrl), 'utf8');
    }
    send(res, 200, { 'Content-Type': MIME[ext] || 'application/octet-stream' }, body, headOnly);
  });
  return true;
}

function createState(cfg) {
  const state = {
    cfg,
    payload: null,
    fetchedAt: 0,
    requests: 0,
    inflight: null,
    firmware: null,
  };
  state.firmware = createFirmwareUpdates({
    cfg: cfg,
    getOverviewPayload: async () => refreshPayload(state, false),
  });
  return state;
}

async function refreshPayload(state, force) {
  const cfg = state.cfg;
  const now = Date.now();
  const ageSec = state.fetchedAt ? (now - state.fetchedAt) / 1000 : Infinity;
  if (!force && state.payload && ageSec < cfg.cacheTtlSec) {
    return state.payload;
  }
  if (state.inflight) return state.inflight;
  state.inflight = (async () => {
    let payload;
    if (cfg.demoMode) {
      payload = await buildOverviewPayload({ config: cfg, demo: true });
    } else {
      const snap = readSnapshot(cfg);
      if (!force && snap && !state.payload) {
        payload = snap;
      } else {
        payload = await collectOnce({ config: cfg, requests: state.requests });
      }
    }
    payload.runtime = Object.assign({}, payload.runtime, {
      requests: state.requests,
      cacheAgeSec: 0,
      demoMode: cfg.demoMode ? true : !!(payload.runtime && payload.runtime.demoMode),
      port: cfg.port,
      consoleTitle: cfg.consoleTitle,
    });
    state.payload = payload;
    state.fetchedAt = Date.now();
    return payload;
  })();
  try {
    return await state.inflight;
  } finally {
    state.inflight = null;
  }
}

function hifiMusicManifest(cfg) {
  const files = cfg.hifiMusic || {};
  const playlist = Array.isArray(files.tracks) ? files.tracks : [];
  const playlistMode = playlist.length > 0;
  const available = playlistMode || !!files.track;
  const tracks = playlistMode
    ? playlist.map((t) => ({
        slug: t.slug,
        // Audio only via same-origin /hifi-music/… — never expose filesystem paths or download attrs.
        url: '/hifi-music/track/' + encodeURIComponent(t.slug),
        credit: t.credit || null,
      }))
    : [];
  return {
    available,
    mode: playlistMode ? 'playlist' : 'single',
    track: available
      ? (playlistMode ? tracks[0].url : '/hifi-music/track')
      : null,
    tracks,
    intro: files.intro ? '/hifi-music/intro' : null,
    crackle: files.crackle ? '/hifi-music/crackle' : null,
    // Credit + timing from hifi-track.json only — never hard-code a title/artist here.
    credit: playlistMode ? (tracks[0] && tracks[0].credit) || null : files.credit || null,
  };
}

function parseRange(header, size) {
  const m = String(header || '').match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) return null;
  let start = m[1] === '' ? null : parseInt(m[1], 10);
  let end = m[2] === '' ? null : parseInt(m[2], 10);
  if (start == null && end == null) return null;
  if (start == null) {
    // suffix bytes
    const suffix = end;
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    if (!Number.isFinite(start) || start < 0 || start >= size) return null;
    if (end == null || !Number.isFinite(end) || end >= size) end = size - 1;
    if (end < start) return null;
  }
  return { start, end };
}

function serveHifiMusicFile(cfg, stem, req, res, headOnly) {
  const file = resolveHifiMusicAsset(cfg.hifiMusic, stem);
  if (!file) {
    sendJson(res, 404, { error: 'hifi music asset not found' }, {}, headOnly);
    return true;
  }
  // Ensure resolved path stays inside the configured music directory.
  const root = path.resolve(cfg.hifiMusicDir || '');
  const resolved = path.resolve(file);
  if (!root || (resolved !== root && !resolved.startsWith(root + path.sep))) {
    sendJson(res, 400, { error: 'invalid path' }, {}, headOnly);
    return true;
  }
  let st;
  try {
    st = fs.statSync(resolved);
  } catch {
    sendJson(res, 404, { error: 'hifi music asset not found' }, {}, headOnly);
    return true;
  }
  if (!st.isFile()) {
    sendJson(res, 404, { error: 'hifi music asset not found' }, {}, headOnly);
    return true;
  }
  const ext = path.extname(resolved).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const size = st.size;
  const range = parseRange(req.headers.range, size);
  const baseHeaders = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=3600',
    'X-Read-Only': 'true',
  };
  if (!range) {
    if (headOnly) {
      res.writeHead(200, Object.assign({ 'Content-Length': size }, baseHeaders));
      res.end();
      return true;
    }
    res.writeHead(200, Object.assign({ 'Content-Length': size }, baseHeaders));
    fs.createReadStream(resolved).pipe(res);
    return true;
  }
  const chunk = range.end - range.start + 1;
  const headers = Object.assign({}, baseHeaders, {
    'Content-Length': chunk,
    'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size,
  });
  if (headOnly) {
    res.writeHead(206, headers);
    res.end();
    return true;
  }
  res.writeHead(206, headers);
  fs.createReadStream(resolved, { start: range.start, end: range.end }).pipe(res);
  return true;
}

function resolveFirmwareRuntimeFlags(state, demo) {
  if (!state.firmware || typeof state.firmware.getRuntimeFlags !== 'function') return {};
  // GET overview/runtime has no session; in demo mode expose demo-capable flags.
  // Live mode stays fail-closed until /api/firmware/session verifies the user.
  const demoUser = (demo || state.cfg.demoMode)
    ? { provider: 'demo', user: 'demo', email: 'demo@example.invalid', name: 'Demo', key: 'demo:demo' }
    : null;
  return state.firmware.getRuntimeFlags(demoUser, !!demo || !!state.cfg.demoMode);
}

function withRuntime(state, payload, extraDemo, firmwareFlags) {
  const age = state.fetchedAt ? Math.floor((Date.now() - state.fetchedAt) / 1000) : 0;
  const music = hifiMusicManifest(state.cfg);
  const flags = firmwareFlags || resolveFirmwareRuntimeFlags(state, extraDemo);
  const canStart = !!flags.canStartFirmwareUpdates;
  const demoMode = !!(extraDemo || state.cfg.demoMode || (payload.runtime && payload.runtime.demoMode));
  // Demo never mutates real UniFi — keep readOnly true. Live updates flip
  // readOnly off only when the signed-in user can actually start jobs.
  const runtime = Object.assign({}, payload.runtime || {}, {
    requests: state.requests,
    cacheAgeSec: age,
    demoMode: demoMode,
    port: state.cfg.port,
    consoleTitle: state.cfg.consoleTitle,
    logoutUrl: state.cfg.logoutUrl,
    hifiMusicAvailable: !!music.available,
    readOnly: demoMode ? true : !canStart,
    firmwareUpdatesLive: !!flags.firmwareUpdatesLive,
    canStartFirmwareUpdates: canStart,
    firmwareReason: flags.firmwareReason || '',
    firmwareConfigured: flags.firmwareConfigured !== false,
  });
  return runtime;
}

function readSnapshot(cfg) {
  try {
    return JSON.parse(fs.readFileSync(latestPath(cfg), 'utf8'));
  } catch {
    return null;
  }
}

function maybeMask(obj, mask, envDemo) {
  if (mask) return maskPayload(obj);
  if (envDemo && containsKnownRealIdentifiers(obj)) return maskPayload(obj);
  return obj;
}

function jsonHeaders(demo) {
  const h = {};
  if (demo) h['X-Demo-Mode'] = 'true';
  return h;
}

function bearerToken(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

async function handleApi(state, req, res, url, headOnly) {
  const cfg = state.cfg;
  const requestMask = requestWantsMask(req, url);
  const mask = cfg.demoMode || requestMask;
  const demoHeader = mask;
  const force = url.searchParams.get('refresh') === '1';
  const p = url.pathname;
  const masked = (obj) => maybeMask(obj, requestMask || (cfg.demoMode && containsKnownRealIdentifiers(obj)), cfg.demoMode);

  if (p === '/api/runtime') {
    const payload = await refreshPayload(state, false);
    const runtime = withRuntime(state, payload, mask);
    sendJson(res, 200, masked(runtime), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/hifi-music') {
    sendJson(res, 200, hifiMusicManifest(cfg), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/overview') {
    const payload = await refreshPayload(state, force);
    const body = Object.assign({}, payload, { runtime: withRuntime(state, payload, mask) });
    if (!cfg.demoMode && cfg.agentsIngestPath) {
      try {
        body.agents = Object.assign({}, readAgents(cfg.agentsIngestPath), { servedAt: new Date().toISOString() });
      } catch (_) { /* keep snapshot agents */ }
    }
    if (state.firmware && body.activity) {
      body.activity = {
        events: state.firmware.mergeActivityEvents((body.activity && body.activity.events) || []),
      };
    }
    sendJson(res, 200, masked(body), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/sites') {
    const payload = await refreshPayload(state, force);
    const body = { sites: payload.sites, hosts: payload.hosts, runtime: withRuntime(state, payload, mask) };
    sendJson(res, 200, masked(body), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/devices') {
    const payload = await refreshPayload(state, force);
    const body = { devices: payload.devices, runtime: withRuntime(state, payload, mask) };
    sendJson(res, 200, masked(body), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/protect') {
    const payload = await refreshPayload(state, force);
    const body = Object.assign({}, payload.protect, { runtime: withRuntime(state, payload, mask) });
    sendJson(res, 200, masked(body), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/access') {
    const payload = await refreshPayload(state, force);
    const body = { access: payload.access, runtime: withRuntime(state, payload, mask) };
    sendJson(res, 200, masked(body), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/topology') {
    const payload = await refreshPayload(state, force);
    sendJson(res, 200, masked(payload.topology || { nodes: [], links: [] }), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/tailnet') {
    const payload = await refreshPayload(state, force);
    sendJson(res, 200, masked(payload.tailnet || { configured: false, ok: false, devices: [] }), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/traffic') {
    const payload = await refreshPayload(state, force);
    sendJson(res, 200, masked(payload.traffic || { sites: [], devices: [] }), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/agents') {
    const payload = await refreshPayload(state, force);
    const agents = !cfg.demoMode && cfg.agentsIngestPath
      ? Object.assign({}, readAgents(cfg.agentsIngestPath), { servedAt: new Date().toISOString() })
      : (payload.agents || { items: [] });
    sendJson(res, 200, masked(agents), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/activity') {
    const payload = await refreshPayload(state, force);
    let activity = payload.activity || { events: [] };
    if (state.firmware) {
      activity = { events: state.firmware.mergeActivityEvents(activity.events || []) };
    }
    sendJson(res, 200, masked(activity), jsonHeaders(demoHeader), headOnly);
    return;
  }

  if (p === '/api/firmware/status') {
    await state.firmware.handleGetStatus(req, res, {
      demo: mask,
      sendJson: (r, status, obj, headers) => sendJson(r, status, mask ? maskPayload(obj) : obj, Object.assign(jsonHeaders(demoHeader), headers || {}), headOnly),
    });
    return;
  }

  if (p === '/api/firmware/session') {
    await state.firmware.handleGetSession(req, res, {
      demo: mask,
      sendJson: (r, status, obj, headers) => sendJson(r, status, obj, Object.assign(jsonHeaders(demoHeader), headers || {}), headOnly),
    });
    return;
  }

  if (p.startsWith('/api/firmware/jobs/')) {
    const parts = p.split('/');
    const jobId = parts[4];
    if (parts.length === 5 && jobId) {
      await state.firmware.handleGetJob(req, res, {
        demo: mask,
        sendJson: (r, status, obj, headers) => sendJson(r, status, obj, Object.assign(jsonHeaders(demoHeader), headers || {}), headOnly),
      }, jobId);
      return;
    }
  }

  if (p === '/api/lmstudio/models') {
    if (cfg.demoMode) {
      const payload = await refreshPayload(state, false);
      const body = payload.lmstudio || { configured: false, reason: 'Local model speed tests are optional and not configured in demo mode.' };
      sendJson(res, 200, masked(body), jsonHeaders(true), headOnly);
      return;
    }
    const body = await listModels(cfg);
    sendJson(res, 200, masked(body), jsonHeaders(demoHeader), headOnly);
    return;
  }

  sendJson(res, 404, masked({ error: 'not found' }), jsonHeaders(demoHeader), headOnly);
}

async function handlePost(state, req, res, url) {
  const cfg = state.cfg;
  const p = url.pathname;

  if (p === '/api/lmstudio/speedtest') {
    let body = {};
    try {
      const raw = await readBody(req);
      body = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { error: 'invalid JSON body' });
      return;
    }
    const requestMask = requestWantsMask(req, url);
    if (cfg.demoMode || requestMask) {
      sendJson(res, 200, {
        configured: false,
        available: false,
        reason: 'LM Studio speedtest is disabled in demo mode',
      }, { 'X-Demo-Mode': 'true' });
      return;
    }
    const result = await runSpeedtest(cfg, body.model);
    sendJson(res, 200, result);
    return;
  }

  if (p === '/api/ingest/agents') {
    if (!cfg.ingestToken) {
      sendJson(res, 405, { error: 'ingest disabled: INGEST_TOKEN is not set' });
      return;
    }
    if (bearerToken(req) !== cfg.ingestToken) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    if (!cfg.agentsIngestPath) {
      sendJson(res, 400, { error: 'AGENTS_INGEST_PATH is not set' });
      return;
    }
    let payload;
    try {
      const raw = await readBody(req, 1024 * 1024);
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { error: 'invalid JSON body' });
      return;
    }
    try {
      fs.mkdirSync(path.dirname(path.resolve(cfg.agentsIngestPath)), { recursive: true });
      const written = writeAgents(cfg.agentsIngestPath, payload);
      state.payload = null;
      sendJson(res, 200, { ok: true, items: written.items.length });
    } catch (err) {
      sendJson(res, 500, { error: 'failed to write ingest file', reason: err.message });
    }
    return;
  }

  if (p === '/api/firmware/preview') {
    const requestMask = requestWantsMask(req, url);
    await state.firmware.handlePostPreview(req, res, {
      demo: cfg.demoMode || requestMask,
      sendJson,
    });
    return;
  }

  if (p === '/api/firmware/jobs') {
    const requestMask = requestWantsMask(req, url);
    await state.firmware.handlePostJobs(req, res, {
      demo: cfg.demoMode || requestMask,
      sendJson,
    });
    return;
  }

  const fwJobAction = String(p || '').match(/^\/api\/firmware\/jobs\/([^/]+)\/(stop|recheck|dismiss)$/);
  if (fwJobAction) {
    const requestMask = requestWantsMask(req, url);
    const jobId = fwJobAction[1];
    const action = fwJobAction[2];
    const ctx = { demo: cfg.demoMode || requestMask, sendJson };
    if (action === 'stop') await state.firmware.handlePostStop(req, res, ctx, jobId);
    else if (action === 'recheck') await state.firmware.handlePostRecheck(req, res, ctx, jobId);
    else await state.firmware.handlePostDismiss(req, res, ctx, jobId);
    return;
  }

  sendJson(res, 405, READ_ONLY_MSG);
}

function createServer(options) {
  const cfg = (options && options.config) || loadConfig(options && options.env);
  const state = createState(cfg);
  if (state.firmware && typeof state.firmware.startWorkers === 'function') {
    try { state.firmware.startWorkers(); } catch (_) { /* fail closed quietly */ }
  }

  const server = http.createServer(async (req, res) => {
    try {
      state.requests += 1;
      const host = req.headers.host || '127.0.0.1';
      const url = new URL(req.url || '/', 'http://' + host);
      const method = req.method || 'GET';
      const headOnly = method === 'HEAD';

      if (method === 'POST') {
        if (
          url.pathname === '/api/lmstudio/speedtest' ||
          url.pathname === '/api/ingest/agents' ||
          isFirmwarePostPath(url.pathname)
        ) {
          await handlePost(state, req, res, url);
          return;
        }
        sendJson(res, 405, READ_ONLY_MSG);
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, READ_ONLY_MSG);
        return;
      }

      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')) {
        serveStatic(cfg, url.pathname, res, headOnly);
        return;
      }

      if (url.pathname.startsWith('/hifi-music/')) {
        const stem = decodeURIComponent(url.pathname.slice('/hifi-music/'.length).replace(/\/+$/, ''));
        // Bare stems (track|intro|crackle) or track/<listed-slug> only — no traversal.
        if (
          !stem ||
          stem.includes('\\') ||
          stem.includes('..') ||
          stem.includes('\0') ||
          stem.split('/').filter(Boolean).length > 2
        ) {
          sendJson(res, 400, { error: 'invalid path' }, {}, headOnly);
          return;
        }
        serveHifiMusicFile(cfg, stem, req, res, headOnly);
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        await handleApi(state, req, res, url, headOnly);
        return;
      }

      sendJson(res, 404, { error: 'not found' }, {}, headOnly);
    } catch (err) {
      if (!res.headersSent) {
        let mask = false;
        try {
          const host = req.headers.host || '127.0.0.1';
          const url = new URL(req.url || '/', 'http://' + host);
          mask = state.cfg.demoMode || requestWantsMask(req, url);
        } catch {
          mask = !!state.cfg.demoMode;
        }
        const body = { error: 'internal error', reason: err && err.message ? err.message : 'error' };
        sendJson(res, 500, mask ? maskPayload(body) : body);
      }
    }
  });

  server.state = state;
  server.cfg = cfg;

  const stopFirmwareWorkers = () => {
    if (state.firmware && typeof state.firmware.stopWorkers === 'function') {
      try { state.firmware.stopWorkers(); } catch (_) { /* ignore */ }
    }
  };
  server.on('close', stopFirmwareWorkers);
  // Wrap close so callers that only listen for the callback still stop workers
  // before the event loop drains (setInterval otherwise keeps tests hanging).
  const origClose = server.close.bind(server);
  server.close = function closeWithFirmwareShutdown(cb) {
    stopFirmwareWorkers();
    return origClose(cb);
  };

  return server;
}

function startServer(options) {
  const server = createServer(options);
  const cfg = server.cfg;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, '127.0.0.1', () => {
      const addr = server.address();
      process.stdout.write(
        'UniFi Command Console (Node extended) listening on http://127.0.0.1:' + addr.port +
        (cfg.demoMode ? ' [demo]' : '') + '\n'
      );
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { createServer, startServer, parseCookies, requestWantsMask };
