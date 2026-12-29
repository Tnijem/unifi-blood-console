'use strict';

const { httpGetJson, httpPostJson } = require('../http');

function lmStudioStatus(cfg) {
  if (!cfg.lmStudioBaseUrl) {
    return { configured: false, available: false, reason: 'LM_STUDIO_BASE_URL is not set' };
  }
  return { configured: true, available: true, baseUrl: cfg.lmStudioBaseUrl };
}

async function listModels(cfg) {
  const status = lmStudioStatus(cfg);
  if (!status.configured) {
    return { configured: false, available: false, reason: status.reason, models: [] };
  }
  const res = await httpGetJson(cfg.lmStudioBaseUrl + '/models', {}, 8000);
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
  return { configured: true, available: true, models };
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
  const res = await httpPostJson(
    cfg.lmStudioBaseUrl + '/chat/completions',
    {},
    {
      model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 16,
      temperature: 0,
    },
    60000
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
  const usage = (res.data && res.data.usage) || {};
  const completionTokens = usage.completion_tokens ?? usage.completionTokens ?? null;
  const text = res.data && res.data.choices && res.data.choices[0] && res.data.choices[0].message
    ? res.data.choices[0].message.content
    : '';
  const tokens = typeof completionTokens === 'number'
    ? completionTokens
    : (text ? String(text).trim().split(/\s+/).filter(Boolean).length : null);
  const tokPerSec = tokens !== null && elapsedMs > 0 ? (tokens / (elapsedMs / 1000)) : null;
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

module.exports = { listModels, runSpeedtest, lmStudioStatus };
