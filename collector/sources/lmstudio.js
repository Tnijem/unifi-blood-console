'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');
const { httpGetJson, isLocalHttps } = require('../http');

function lmStudioStatus(cfg) {
  if (!cfg.lmStudioBaseUrl) {
    return { configured: false, available: false, reason: 'Local model speed tests are optional and not configured on this host.' };
  }
  return { configured: true, available: true, baseUrl: cfg.lmStudioBaseUrl };
}

function tokensPerSec(tokens, elapsedMs) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return null;
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  return tokens / (elapsedMs / 1000);
}

function timeoutFor(cfg, fallback) {
  const n = cfg && Number(cfg.lmStudioTimeoutMs);
  if (Number.isFinite(n) && n > 0) return n;
  return fallback;
}

async function listModels(cfg) {
  const status = lmStudioStatus(cfg);
  if (!status.configured) {
    return { configured: false, available: false, reason: status.reason, models: [] };
  }
  const res = await httpGetJson(cfg.lmStudioBaseUrl + '/models', {}, timeoutFor(cfg, 8000));
  if (!res.ok) {
    return {
      configured: true,
      available: false,
      reason: 'LM Studio unreachable: ' + res.reason,
      models: [],
    };
  }
  const raw = (res.data && (res.data.data || res.data.models)) || [];
  const models = (Array.isArray(raw) ? raw : []).map((m) => ({
    id: m.id || m.name,
    object: m.object || 'model',
    ownedBy: m.owned_by || m.ownedBy || null,
  }));
  return {
    configured: true,
    available: models.length > 0,
    reason: models.length ? undefined : 'No models loaded',
    models,
  };
}

function parseSseCompletion(text) {
  const lines = String(text || '').split(/\r?\n/);
  let content = '';
  let completionTokens = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let obj;
    try {
      obj = JSON.parse(payload);
    } catch {
      continue;
    }
    const choice = obj.choices && obj.choices[0];
    if (choice && choice.delta && choice.delta.content) content += choice.delta.content;
    if (choice && choice.message && choice.message.content) content += choice.message.content;
    const usage = obj.usage || {};
    if (typeof usage.completion_tokens === 'number') completionTokens = usage.completion_tokens;
    if (typeof usage.completionTokens === 'number') completionTokens = usage.completionTokens;
  }
  return { content, completionTokens };
}

function postChat(url, body, timeoutMs) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch (err) {
      resolve({ ok: false, reason: err && err.message ? err.message : 'invalid url', text: '', stream: false });
      return;
    }
    const payload = JSON.stringify(body || {});
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        Accept: 'text/event-stream, application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: timeoutMs || 60000,
      rejectUnauthorized: isLocalHttps(url) ? false : true,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const ctype = String(res.headers['content-type'] || '');
        const stream = ctype.includes('text/event-stream') || text.includes('data:');
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        resolve({
          ok,
          status: res.statusCode,
          reason: ok ? undefined : 'HTTP ' + res.statusCode,
          text,
          stream,
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('request timed out'));
    });
    req.on('error', (err) => {
      resolve({ ok: false, reason: err && err.message ? err.message : 'request failed', text: '', stream: false });
    });
    req.write(payload);
    req.end();
  });
}

function countTokensFromText(text) {
  if (!text) return null;
  const parts = String(text).trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts.length : null;
}

async function runSpeedtest(cfg, model) {
  const status = lmStudioStatus(cfg);
  if (!status.configured) {
    return { configured: false, available: false, reason: status.reason };
  }
  if (!model) {
    return { configured: true, available: false, reason: 'model is required' };
  }
  const prompt = 'Reply with the single word: pong';
  const t0 = Date.now();
  const res = await postChat(
    cfg.lmStudioBaseUrl + '/chat/completions',
    {
      model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 16,
      temperature: 0,
      stream: true,
    },
    timeoutFor(cfg, 60000)
  );
  const elapsedMs = Date.now() - t0;
  if (!res.ok) {
    return {
      configured: true,
      available: false,
      reason: 'LM Studio speedtest failed: ' + res.reason,
      model,
      elapsedMs,
    };
  }

  let text = '';
  let completionTokens = null;
  if (res.stream) {
    const parsed = parseSseCompletion(res.text);
    text = parsed.content;
    completionTokens = parsed.completionTokens;
  } else {
    let data = null;
    try { data = JSON.parse(res.text); } catch { data = null; }
    const usage = (data && data.usage) || {};
    completionTokens = usage.completion_tokens ?? usage.completionTokens ?? null;
    text = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
  }

  const tokens = typeof completionTokens === 'number'
    ? completionTokens
    : countTokensFromText(text);
  const tokPerSec = tokensPerSec(tokens, elapsedMs);
  return {
    configured: true,
    available: tokPerSec !== null,
    reason: tokPerSec === null ? 'Completion token count was not reported' : undefined,
    model,
    elapsedMs,
    completionTokens: tokens,
    tokPerSec,
    preview: text ? String(text).slice(0, 120) : '',
  };
}

module.exports = {
  listModels,
  runSpeedtest,
  lmStudioStatus,
  tokensPerSec,
  parseSseCompletion,
};
