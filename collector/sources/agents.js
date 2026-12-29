'use strict';

const fs = require('fs');

const STATUSES = new Set(['running', 'scheduled', 'idle', 'failed']);

function normalizeItem(item, idx) {
  const status = STATUSES.has(item && item.status) ? item.status : 'idle';
  return {
    id: String((item && item.id) || 'agent-' + idx),
    name: String((item && item.name) || 'Agent ' + idx),
    description: String((item && item.description) || ''),
    status,
    updatedAt: (item && item.updatedAt) || null,
  };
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
  return {
    source: (parsed && parsed.source) || ingestPath,
    available: true,
    configured: true,
    updatedAt: (parsed && parsed.updatedAt) || null,
    items,
  };
}

function writeAgents(ingestPath, payload) {
  const items = (payload.items || payload.agents || []).map(normalizeItem);
  const out = {
    source: payload.source || 'ingest',
    updatedAt: new Date().toISOString(),
    items,
  };
  fs.writeFileSync(ingestPath, JSON.stringify(out, null, 2));
  return out;
}

module.exports = { readAgents, writeAgents, normalizeItem, STATUSES };
