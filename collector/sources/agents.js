'use strict';

const fs = require('fs');

const STATUSES = new Set(['running', 'scheduled', 'idle', 'failed', 'unknown']);

function optionalIso(value) {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.map((row) => {
    const statusRaw = String((row && (row.status || row.state || row.result)) || 'idle').toLowerCase();
    const status = STATUSES.has(statusRaw) ? statusRaw
      : (statusRaw === 'ok' || statusRaw === 'success' ? 'idle'
        : (statusRaw === 'error' || statusRaw === 'crit' ? 'failed' : 'idle'));
    const at = optionalIso(row && (row.at || row.ts || row.updatedAt || row.startedAt || row.started)) || null;
    const note = row && (row.note != null || row.reason != null || row.message != null)
      ? String(row.note || row.reason || row.message || '')
      : '';
    return {
      at,
      startedAt: at,
      status,
      durationMs: optionalNumber(row && (row.durationMs || row.duration || row.elapsedMs)),
      note,
      reason: note,
    };
  });
}

function normalizeItem(item, idx) {
  const statusRaw = String((item && item.status) || 'idle').toLowerCase();
  const status = STATUSES.has(statusRaw) ? statusRaw : 'idle';
  const statusBasis = item && item.statusBasis ? String(item.statusBasis) : null;
  const title = item && item.title != null && String(item.title).trim() !== ''
    ? String(item.title)
    : '';
  const out = {
    id: String((item && item.id) || 'agent-' + idx),
    name: String((item && item.name) || 'Agent ' + idx),
    title: title,
    description: String((item && item.description) || ''),
    status,
    statusBasis: statusBasis,
    updatedAt: (item && item.updatedAt) || null,
    lastRunAt: optionalIso(item && (item.lastRunAt || item.lastRun)),
    nextRunAt: optionalIso(item && (item.nextRunAt || item.nextRun)),
    durationMs: optionalNumber(item && (item.durationMs || item.lastDurationMs)),
    failureReason: item && item.failureReason != null && item.failureReason !== ''
      ? String(item.failureReason)
      : null,
    history: normalizeHistory(item && (item.history || item.recentRuns || item.runs)),
  };
  out.lastRun = out.lastRunAt;
  out.nextRun = out.nextRunAt;
  out.lastDurationMs = out.durationMs;
  out.recentRuns = out.history;
  if (item && item.fieldTimes && typeof item.fieldTimes === 'object') {
    out.fieldTimes = item.fieldTimes;
    out.routines = item.routines || null;
    out.lastAssistantMessageAt = optionalIso(item.lastAssistantMessageAt);
  }
  return out;
}

function readAgents(ingestPath) {
  if (!ingestPath) {
    return {
      source: null,
      available: false,
      configured: false,
      reason: 'AGENTS_INGEST_PATH is not set',
      items: [],
    };
  }
  let raw;
  try {
    raw = fs.readFileSync(ingestPath, 'utf8');
  } catch (err) {
    return {
      source: ingestPath,
      available: false,
      configured: true,
      reason: 'Agents ingest file unreadable: ' + (err && err.code ? err.code : 'error'),
      items: [],
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      source: ingestPath,
      available: false,
      configured: true,
      reason: 'Agents ingest file is not valid JSON',
      items: [],
    };
  }
  const itemsIn = Array.isArray(parsed) ? parsed : (parsed.items || parsed.agents || []);
  const items = itemsIn.map(normalizeItem);
  const staleAfterSec = parsed && !Array.isArray(parsed) && parsed.staleAfterSec != null
    ? Number(parsed.staleAfterSec)
    : (parsed && !Array.isArray(parsed) && parsed.source === 'grok-bots-local' ? 720 : null);
  const out = {
    source: (parsed && parsed.source) || ingestPath,
    available: true,
    configured: true,
    updatedAt: (parsed && parsed.updatedAt) || null,
    items,
  };
  if (Number.isFinite(staleAfterSec) && staleAfterSec > 0) {
    out.staleAfterSec = staleAfterSec;
  }
  if (parsed && !Array.isArray(parsed) && parsed.source === 'grok-bots-local') {
    out.monitored = true;
  }
  return out;
}

function writeAgents(ingestPath, payload) {
  const items = (payload.items || payload.agents || []).map(normalizeItem);
  const out = {
    source: payload.source || 'ingest',
    updatedAt: new Date().toISOString(),
    items,
  };
  if (payload.staleAfterSec != null) out.staleAfterSec = Number(payload.staleAfterSec);
  fs.writeFileSync(ingestPath, JSON.stringify(out, null, 2));
  return out;
}

module.exports = { readAgents, writeAgents, normalizeItem, STATUSES };
