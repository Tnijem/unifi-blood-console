'use strict';

/**
 * Firmware updates: verify login via local auth gateway, CSRF, Origin checks.
 * Fail closed. Never trust client-supplied X-Auth-* headers on the NOC request.
 */
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const {
  isFirmwareLiveEnabled,
  isLoopbackAuthUrl,
} = require('../collector/config');

const CSRF_TTL_MS = 30 * 60 * 1000;
const AUTH_TIMEOUT_MS = 3000;
const FRAME_ANCESTORS_NONE = { 'Content-Security-Policy': "frame-ancestors 'none'" };

/** @type {Map<string, { token: string, expires: number, binding: string }>} */
const csrfByBinding = new Map();

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) {
    crypto.timingSafeEqual(ba, ba); // constant work
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

function credentialFingerprint(req) {
  const cookie = String(req.headers.cookie || '');
  const auth = String(req.headers.authorization || '');
  const material = cookie || auth || '';
  return crypto.createHash('sha256').update(material).digest('hex');
}

function bindingKey(user, req) {
  const id = (user && user.provider && user.user)
    ? (user.provider + ':' + user.user)
    : 'anonymous';
  return id + '::' + credentialFingerprint(req);
}

function normalizeUser(parts) {
  const provider = String(parts.provider || '').trim().toLowerCase();
  let user = String(parts.user || parts.email || '').trim();
  const email = String(parts.email || '').trim();
  const name = String(parts.name || '').trim();
  if (user.includes('@')) user = user.toLowerCase();
  if (!provider || !user) return null;
  return {
    provider: provider,
    user: user,
    email: email.includes('@') ? email.toLowerCase() : email,
    name: name,
    key: provider + ':' + user,
  };
}

function fetchAuthCheck(url, req) {
  return new Promise((resolve) => {
    if (!isLoopbackAuthUrl(url)) {
      resolve({ ok: false, status: 503, error: 'auth check URL is not loopback' });
      return;
    }
    let parsed;
    try { parsed = new URL(url); } catch {
      resolve({ ok: false, status: 503, error: 'auth check URL invalid' });
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const headers = {};
    if (req.headers.cookie) headers.Cookie = req.headers.cookie;
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    const r = lib.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: headers,
      timeout: AUTH_TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = JSON.parse(text); } catch { body = null; }
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: res.headers,
          body: body,
        });
      });
    });
    r.on('timeout', () => {
      r.destroy();
      resolve({ ok: false, status: 503, error: 'auth check timed out' });
    });
    r.on('error', (err) => {
      resolve({ ok: false, status: 503, error: err && err.message ? err.message : 'auth unavailable' });
    });
    r.end();
  });
}

function userFromAuthResponse(res) {
  if (!res || !res.ok) return null;
  const h = res.headers || {};
  const pick = (names) => {
    for (const n of names) {
      const v = h[n] || h[n.toLowerCase()];
      if (v) return Array.isArray(v) ? v[0] : v;
    }
    return '';
  };
  const fromHeaders = normalizeUser({
    provider: pick(['x-auth-provider', 'X-Auth-Provider']),
    user: pick(['x-auth-user', 'X-Auth-User']),
    email: pick(['x-auth-email', 'X-Auth-Email']),
    name: pick(['x-auth-name', 'X-Auth-Name']),
  });
  if (fromHeaders) return fromHeaders;
  const b = res.body || {};
  return normalizeUser({
    provider: b.provider || b.authProvider,
    user: b.user || b.username || b.sub,
    email: b.email,
    name: b.name || b.displayName,
  });
}

async function verifyAuth(cfg, req) {
  // Never trust inbound X-Auth-* on the NOC request itself
  if (!cfg) {
    return { ok: false, status: 503, error: 'configuration unavailable' };
  }
  if (cfg.authCheckUrl) {
    const res = await fetchAuthCheck(cfg.authCheckUrl, req);
    if (res.status === 503 || res.error) {
      return { ok: false, status: 503, error: res.error || 'auth service unavailable', signInUrl: cfg.logoutUrl };
    }
    if (!res.ok) {
      return { ok: false, status: 401, error: 'sign in required', signInUrl: cfg.logoutUrl };
    }
    const user = userFromAuthResponse(res);
    if (!user) {
      return { ok: false, status: 401, error: 'sign in required', signInUrl: cfg.logoutUrl };
    }
    return { ok: true, status: 200, user: user };
  }
  // No auth URL: only allow synthetic demo identity in full demo mode
  if (cfg.demoMode) {
    return {
      ok: true,
      status: 200,
      user: normalizeUser({ provider: 'demo', user: 'demo', email: 'demo@example.invalid', name: 'Demo' }),
    };
  }
  return { ok: false, status: 503, error: 'auth check not configured', signInUrl: cfg.logoutUrl };
}

function isUserAllowed(cfg, user) {
  if (!cfg || !user) return false;
  const list = cfg.firmwareAllowedUsers || [];
  if (!list.length) return false;
  const key = user.key || (user.provider + ':' + user.user);
  const email = (user.email || '').toLowerCase();
  return list.some((a) => {
    if (a.key === key) return true;
    if (email && a.user === email && a.provider === user.provider) return true;
    return false;
  });
}

function issueCsrf(cfg, user, req) {
  const binding = bindingKey(user, req);
  const now = Date.now();
  const existing = csrfByBinding.get(binding);
  if (existing && existing.expires > now) {
    return existing.token;
  }
  const token = crypto.randomBytes(32).toString('hex');
  csrfByBinding.set(binding, { token: token, expires: now + CSRF_TTL_MS, binding: binding });
  return token;
}

function validateCsrf(cfg, user, req, token) {
  const binding = bindingKey(user, req);
  const row = csrfByBinding.get(binding);
  if (!row || row.expires < Date.now()) return false;
  return timingSafeEqualStr(row.token, token);
}

function assertBrowserPost(cfg, req) {
  const origin = String(req.headers.origin || '');
  const expected = String(cfg.publicOrigin || '').replace(/\/$/, '');
  if (!origin || origin === 'null' || origin.replace(/\/$/, '') !== expected) {
    return { ok: false, status: 403, error: 'origin not allowed' };
  }
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'same-origin') {
    return { ok: false, status: 403, error: 'cross-site request blocked' };
  }
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('application/json')) {
    return { ok: false, status: 415, error: 'content-type must be application/json' };
  }
  return { ok: true };
}

function parseJsonBody(req, limit) {
  const max = limit != null ? limit : 16384;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          reject(Object.assign(new Error('invalid JSON body'), { status: 400 }));
          return;
        }
        resolve(obj);
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function firmwareCapability(cfg, user, opts) {
  opts = opts || {};
  const demo = !!opts.demo;
  const liveEnabled = isFirmwareLiveEnabled(cfg);
  const allowed = isUserAllowed(cfg, user);
  const canViewUpdates = !!user; // any signed-in user may view status
  let canStartUpdates = false;
  let reason = '';
  if (demo) {
    canStartUpdates = allowed || (cfg.demoMode && user && user.provider === 'demo');
    if (!canStartUpdates) reason = 'Your NOC account can view updates but can\'t start them.';
  } else if (!liveEnabled) {
    reason = 'Updates from NOC are turned off. Update this site in UniFi.';
  } else if (!allowed) {
    reason = 'Your NOC account can view updates but can\'t start them.';
  } else if (!(cfg.firmwareAllowedHosts && (cfg.firmwareAllowedHosts.all || cfg.firmwareAllowedHosts.ids.size))) {
    reason = 'No consoles are allowlisted for NOC updates.';
  } else if (!cfg.firmwareApiKey) {
    reason = 'Firmware API key is not configured.';
  } else {
    canStartUpdates = true;
  }
  return {
    canViewUpdates: canViewUpdates,
    canStartUpdates: canStartUpdates,
    liveEnabled: liveEnabled,
    demo: demo,
    reason: reason,
    readOnlyHeader: !canStartUpdates,
    user: user ? { provider: user.provider, user: user.user, name: user.name } : null,
  };
}

function clearCsrfForTests() {
  csrfByBinding.clear();
}

module.exports = {
  verifyAuth,
  isUserAllowed,
  issueCsrf,
  validateCsrf,
  assertBrowserPost,
  parseJsonBody,
  firmwareCapability,
  timingSafeEqualStr,
  FRAME_ANCESTORS_NONE,
  credentialFingerprint,
  normalizeUser,
  clearCsrfForTests,
  CSRF_TTL_MS,
};
