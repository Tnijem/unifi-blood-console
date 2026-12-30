'use strict';

const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const { fetchUnifi } = require('./sources/unifi');
const { fetchTailnet } = require('./sources/tailscale');
const { updateTraffic } = require('./sources/traffic');
const { readAgents } = require('./sources/agents');
const { diffSnapshots, mergeActivity } = require('./sources/activity');
const { lmStudioStatus } = require('./sources/lmstudio');
const { buildTopology } = require('./topology');

function snapshotsDir(cfg) {
  return cfg.snapshotsDir || path.join(cfg.dataDir, 'snapshots');
}

function latestPath(cfg) {
  return path.join(snapshotsDir(cfg), 'latest.json');
}

function previousPath(cfg) {
  return path.join(snapshotsDir(cfg), 'previous.json');
}

function trafficHistoryPath(cfg) {
  return path.join(snapshotsDir(cfg), 'traffic-history.json');
}

function topologyPath(cfg) {
  return path.join(snapshotsDir(cfg), 'topology.json');
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function loadDemoFixture(cfg) {
  const full = readJsonSafe(cfg.fixturesPath);
  if (full) return full;
  const overview = readJsonSafe(cfg.demoOverviewPath);
  if (!overview) {
    throw new Error('Demo fixtures missing: fixtures/demo-full.json and web/demo-overview.json');
  }
  return Object.assign({}, overview, {
    topology: { nodes: [], links: [] },
    tailnet: { configured: false, ok: false, reason: 'Demo fixture tailnet section missing', devices: [] },
    traffic: { sites: [], devices: [] },
    agents: { source: 'demo', items: [] },
    activity: { events: [] },
    lmstudio: { configured: false, reason: 'Local model speed tests are optional and not configured in demo mode.' },
  });
}

function runtimeBlock(cfg, extra) {
  extra = extra || {};
  return {
    language: 'Node',
    version: process.version,
    consoleTitle: cfg.consoleTitle,
    port: cfg.port,
    binaryBytes: 0,
    pollMs: extra.pollMs || 0,
    lastPollEpoch: extra.lastPollEpoch || Math.floor(Date.now() / 1000),
    cacheAgeSec: extra.cacheAgeSec || 0,
    requests: extra.requests || 0,
    pid: process.pid,
    readOnly: true,
    outboundTls: 'https',
    siteManagerOk: extra.siteManagerOk === true,
    protectConfigured: extra.protectConfigured === true,
    protectOk: extra.protectOk === true,
    accessConfigured: extra.accessConfigured === true,
    accessOk: extra.accessOk === true,
    demoMode: extra.demoMode === true,
    tailnetOk: extra.tailnetOk === true,
    tailnetConfigured: extra.tailnetConfigured === true,
  };
}

function decorateDemoRuntime(payload, cfg) {
  const runtime = Object.assign({}, payload.runtime || {}, {
    language: 'Node',
    version: process.version,
    consoleTitle: cfg.consoleTitle,
    port: cfg.port,
    pid: process.pid,
    readOnly: true,
    demoMode: true,
    lastPollEpoch: Math.floor(Date.now() / 1000),
    cacheAgeSec: 0,
  });
  return Object.assign({}, payload, { runtime });
}

async function buildLivePayload(cfg, opts) {
  opts = opts || {};
  const t0 = Date.now();
  const prev = readJsonSafe(latestPath(cfg));

  const unifi = await fetchUnifi(cfg);
  const tailnet = await fetchTailnet(cfg);
  const agents = readAgents(cfg.agentsIngestPath);
  const traffic = updateTraffic({
    sites: unifi.sites,
    tailnet,
    historyPath: trafficHistoryPath(cfg),
    nowMs: Date.now(),
  });
  const topology = buildTopology({
    sites: unifi.sites,
    hosts: unifi.hosts,
    devices: unifi.devices,
    tailnet,
    traffic,
  });
  const lmstudio = lmStudioStatus(cfg);
  const pollMs = Date.now() - t0;
  const lastPollEpoch = Math.floor(Date.now() / 1000);

  const payload = {
    runtime: runtimeBlock(cfg, {
      pollMs,
      lastPollEpoch,
      siteManagerOk: unifi.siteManagerOk,
      protectConfigured: !!(unifi.protect && unifi.protect.configured),
      protectOk: !!(unifi.protect && unifi.protect.ok),
      accessConfigured: unifi.accessConfigured,
      accessOk: unifi.accessOk,
      demoMode: false,
      tailnetOk: tailnet.ok,
      tailnetConfigured: tailnet.configured,
      requests: opts.requests || 0,
    }),
    hosts: unifi.hosts,
    sites: unifi.sites,
    devices: unifi.devices,
    protect: {
      configured: !!(unifi.protect && unifi.protect.configured),
      meta: unifi.protect ? unifi.protect.meta : null,
      cameras: (unifi.protect && unifi.protect.cameras) || [],
      sensors: (unifi.protect && unifi.protect.sensors) || [],
      sirens: (unifi.protect && unifi.protect.sirens) || [],
      chimes: (unifi.protect && unifi.protect.chimes) || [],
      nvrs: unifi.protect ? unifi.protect.nvrs : null,
      available: unifi.protect ? unifi.protect.available !== false : false,
      reason: unifi.protect && unifi.protect.reason,
    },
    access: unifi.access,
    siteManager: unifi.siteManagerOk
      ? { available: true }
      : { available: false, reason: unifi.siteManagerReason || 'Site Manager unavailable' },
    topology,
    tailnet: {
      configured: !!tailnet.configured,
      ok: !!tailnet.ok,
      available: tailnet.available !== false && !!tailnet.ok,
      reason: tailnet.reason,
      source: tailnet.source,
      devices: tailnet.devices || [],
    },
    traffic,
    agents,
    activity: { events: [] },
    lmstudio,
    collectedAt: new Date().toISOString(),
  };

  const newEvents = diffSnapshots(prev, payload, payload.collectedAt);
  const prevEvents = (prev && prev.activity && prev.activity.events) || [];
  payload.activity = { events: mergeActivity(prevEvents, newEvents, 100) };
  return payload;
}

async function buildOverviewPayload(options) {
  const cfg = (options && options.config) || loadConfig(options && options.env);
  if (cfg.demoMode || (options && options.demo)) {
    return decorateDemoRuntime(loadDemoFixture(cfg), cfg);
  }
  return buildLivePayload(cfg, options || {});
}

async function collectOnce(options) {
  const cfg = (options && options.config) || loadConfig(options && options.env);
  fs.mkdirSync(snapshotsDir(cfg), { recursive: true });
  const prev = readJsonSafe(latestPath(cfg));
  if (prev) writeJson(previousPath(cfg), prev);
  const payload = await buildOverviewPayload({ config: cfg, demo: cfg.demoMode });
  writeJson(latestPath(cfg), payload);
  if (payload.topology) writeJson(topologyPath(cfg), payload.topology);
  return payload;
}

async function main() {
  const cfg = loadConfig();
  const payload = await collectOnce({ config: cfg });
  const sites = (payload.sites && payload.sites.data && payload.sites.data.length) || 0;
  process.stdout.write(
    'Wrote ' + latestPath(cfg) + ' sites=' + sites +
    ' tailnet=' + ((payload.tailnet && payload.tailnet.devices && payload.tailnet.devices.length) || 0) +
    ' demo=' + !!(payload.runtime && payload.runtime.demoMode) + '\n'
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  buildOverviewPayload,
  collectOnce,
  loadDemoFixture,
  latestPath,
  runtimeBlock,
};
