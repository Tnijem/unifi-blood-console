'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');

function isLocalHttps(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname;
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.local') ||
      host.endsWith('.ts.net') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
    );
  } catch {
    return false;
  }
}

function requestRaw(url, { method, headers, body, timeoutMs, insecure, signal }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      err.code = 'ABORT_ERR';
      reject(err);
      return;
    }
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: method || 'GET',
      headers: headers || {},
      timeout: timeoutMs || 15000,
      rejectUnauthorized: insecure ? false : true,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    const onAbort = () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      err.code = 'ABORT_ERR';
      req.destroy(err);
    };
    if (signal) {
      if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      } else if (signal.onabort === null || signal.onabort === undefined) {
        signal.onabort = onAbort;
      }
    }
    req.on('timeout', () => {
      req.destroy(new Error('request timed out'));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function httpGetJson(url, headers, timeoutMs) {
  if (!url) return { ok: false, reason: 'missing url', data: null };
  try {
    const res = await requestRaw(url, {
      method: 'GET',
      headers: Object.assign({ Accept: 'application/json' }, headers || {}),
      timeoutMs: timeoutMs || 15000,
      insecure: isLocalHttps(url),
    });
    if (!res.ok) {
      return { ok: false, reason: 'HTTP ' + res.status, data: null, status: res.status };
    }
    try {
      return { ok: true, data: JSON.parse(res.text), status: res.status };
    } catch {
      return { ok: false, reason: 'invalid JSON', data: null, status: res.status };
    }
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : 'request failed', data: null };
  }
}

async function httpPostJson(url, headers, body, timeoutMs, signal) {
  try {
    const payload = JSON.stringify(body || {});
    const res = await requestRaw(url, {
      method: 'POST',
      headers: Object.assign({
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      }, headers || {}),
      body: payload,
      timeoutMs: timeoutMs || 30000,
      insecure: isLocalHttps(url),
      signal: signal,
    });
    let data = null;
    try { data = JSON.parse(res.text); } catch { data = { raw: res.text }; }
    if (!res.ok) {
      return { ok: false, reason: 'HTTP ' + res.status, data, status: res.status };
    }
    return { ok: true, data, status: res.status };
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) throw err;
    return { ok: false, reason: err && err.message ? err.message : 'request failed', data: null };
  }
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.data)) return value.data;
  return [];
}

function parseMaybeJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return fallback;
  const t = value.trim();
  if (!t) return fallback;
  try {
    return JSON.parse(t);
  } catch {
    return fallback;
  }
}

module.exports = { httpGetJson, httpPostJson, asArray, parseMaybeJson, isLocalHttps };
