'use strict';

// Builds fixtures/demo-full.json from web/demo-overview.json plus synthetic
// topology, tailnet, traffic, agents, activity, and LM Studio sections.
// All names, IPs, and MACs here are fictional / documentation ranges.

const fs = require('fs');
const path = require('path');
const { buildTopology } = require('./collector/topology');

const overviewPath = path.join(__dirname, 'web', 'demo-overview.json');
const outPath = path.join(__dirname, 'fixtures', 'demo-full.json');

let seed = 20261229;
function rnd() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}

function series(now, points, baseTx, baseRx) {
  const out = [];
  for (let i = points - 1; i >= 0; i--) {
    const t = now - i * 15000;
    const wobble = 0.65 + rnd() * 0.7;
    out.push({
      t,
      tx: Math.round(baseTx * wobble),
      rx: Math.round(baseRx * (0.65 + rnd() * 0.7)),
    });
  }
  return out;
}

function metric(value, reason) {
  if (value === null || value === undefined) return { available: false, reason };
  return { available: true, value };
}

function main() {
  const overview = JSON.parse(fs.readFileSync(overviewPath, 'utf8'));
  const now = Date.now();
  const hosts = (overview.hosts && overview.hosts.data) || [];
  const sites = (overview.sites && overview.sites.data) || [];

  // Include EVERY site — never silently drop for the demo topology/traffic.
  const trafficSites = sites.map((site, i) => {
    const host = hosts.find((h) => h.id === site.hostId);
    const name = (host && host.reportedState && host.reportedState.name) || site.siteId;
    const sentTotal = 8_000_000_000 + Math.floor(rnd() * 4_000_000_000);
    const recvTotal = 20_000_000_000 + Math.floor(rnd() * 9_000_000_000);
    const s = series(now, 24, 180000 + i * 12000, 640000 + i * 20000);
    const last = s[s.length - 1];
    return {
      id: site.siteId,
      name,
      sentTotal,
      recvTotal,
      series: s,
      bytesPerSecTx: last.tx,
      bytesPerSecRx: last.rx,
      available: true,
    };
  });

  const tailnetDevices = [
    {
      id: 'demo-atlas-core',
      name: 'Atlas Core',
      hostname: 'atlas-core',
      os: 'linux',
      addresses: ['100.64.0.10'],
      connectionType: 'direct',
      online: true,
      rxBytes: 9123456789,
      txBytes: 3123456789,
      metrics: {
        cpu: metric(18, 'CPU metrics are not present on this Tailscale peer'),
        ram: metric(42, 'RAM metric not present on this Tailscale peer'),
        storage: metric(61, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(864000, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-cipher-node',
      name: 'Cipher Node',
      hostname: 'cipher-node',
      os: 'linux',
      addresses: ['100.64.0.11'],
      connectionType: 'direct',
      online: true,
      rxBytes: 2234567890,
      txBytes: 1234567890,
      metrics: {
        cpu: metric(9, 'CPU metrics are not present on this Tailscale peer'),
        ram: metric(37, 'RAM metric not present on this Tailscale peer'),
        storage: metric(null, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(432000, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-harbor-monitor-01',
      name: 'harbor-monitor-01',
      hostname: 'harbor-monitor-01',
      os: 'linux',
      addresses: ['100.64.0.21'],
      connectionType: 'relay',
      online: true,
      rxBytes: 534567890,
      txBytes: 234567890,
      metrics: {
        cpu: metric(null, 'CPU metrics are not present on this Tailscale peer'),
        ram: metric(null, 'RAM metric not present on this Tailscale peer'),
        storage: metric(null, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(null, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-ledger-relay-01',
      name: 'ledger-relay-01',
      hostname: 'ledger-relay-01',
      os: 'linux',
      addresses: ['100.64.0.22'],
      connectionType: 'direct',
      online: true,
      rxBytes: 334567890,
      txBytes: 134567890,
      metrics: {
        cpu: metric(27, 'CPU metrics are not present on this Tailscale peer'),
        ram: metric(55, 'RAM metric not present on this Tailscale peer'),
        storage: metric(73, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(null, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-mac-studio',
      name: 'Harbor Mac Studio',
      hostname: 'harbor-mac-studio',
      os: 'macOS',
      addresses: ['100.64.0.31'],
      connectionType: 'direct',
      online: true,
      rxBytes: 845678901,
      txBytes: 245678901,
      metrics: {
        cpu: metric(12, 'CPU metrics are not present on this Tailscale peer'),
        ram: metric(48, 'RAM metric not present on this Tailscale peer'),
        storage: metric(39, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(128000, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-macbook',
      name: 'Maple MacBook',
      hostname: 'maple-macbook',
      os: 'macOS',
      addresses: ['100.64.0.32'],
      connectionType: 'offline',
      online: false,
      rxBytes: 145678901,
      txBytes: 45678901,
      metrics: {
        cpu: metric(null, 'CPU metrics are not present on this Tailscale peer'),
        ram: metric(null, 'RAM metric not present on this Tailscale peer'),
        storage: metric(null, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(null, 'Uptime metric not present on this Tailscale peer'),
      },
    },
  ];

  const trafficDevices = tailnetDevices.map((d, i) => {
    const s = series(now, 24, 40000 + i * 8000, 90000 + i * 11000);
    const last = s[s.length - 1];
    return {
      id: d.id,
      name: d.name,
      sentTotal: d.txBytes,
      recvTotal: d.rxBytes,
      series: s,
      bytesPerSecTx: d.online ? last.tx : 0,
      bytesPerSecRx: d.online ? last.rx : 0,
      available: true,
    };
  });

  const tailnet = {
    configured: true,
    ok: true,
    available: true,
    source: 'demo',
    devices: tailnetDevices,
  };
  const traffic = {
    updatedAt: new Date(now).toISOString(),
    sites: trafficSites,
    devices: trafficDevices,
  };
  const topology = buildTopology({
    sites: overview.sites,
    hosts: overview.hosts,
    devices: overview.devices,
    tailnet,
    traffic,
  });

  const agents = {
    source: 'demo',
    available: true,
    configured: true,
    updatedAt: new Date(now).toISOString(),
    items: [
      {
        id: 'agent-collect',
        name: 'Snapshot collector',
        description: 'Writes latest.json from UniFi and tailnet sources',
        status: 'idle',
        updatedAt: new Date(now - 20000).toISOString(),
        lastRunAt: new Date(now - 20000).toISOString(),
        nextRunAt: new Date(now + 280000).toISOString(),
        durationMs: 4200,
        failureReason: null,
        history: [
          { at: new Date(now - 20000).toISOString(), status: 'idle', durationMs: 4200, note: 'Wrote snapshot with 22 sites' },
          { at: new Date(now - 320000).toISOString(), status: 'idle', durationMs: 3900, note: 'Wrote snapshot' },
        ],
      },
      {
        id: 'agent-backup',
        name: 'Nightly backup',
        description: 'Scheduled config export',
        status: 'scheduled',
        updatedAt: new Date(now - 3600000).toISOString(),
        lastRunAt: new Date(now - 3600000).toISOString(),
        nextRunAt: new Date(now + 7200000).toISOString(),
        durationMs: 61000,
        failureReason: null,
        history: [
          { at: new Date(now - 3600000).toISOString(), status: 'idle', durationMs: 61000, note: 'Exported controller configs' },
        ],
      },
      {
        id: 'agent-index',
        name: 'Log indexer',
        description: 'Indexing Protect motion events',
        status: 'running',
        updatedAt: new Date(now - 5000).toISOString(),
        lastRunAt: new Date(now - 5000).toISOString(),
        nextRunAt: null,
        durationMs: 12600,
        failureReason: null,
        history: [
          { at: new Date(now - 5000).toISOString(), status: 'running', durationMs: 12600, note: 'Indexing current batch' },
          { at: new Date(now - 7200000).toISOString(), status: 'idle', durationMs: 180000, note: 'Indexed Protect events' },
        ],
      },
      {
        id: 'agent-report',
        name: 'Weekly report',
        description: 'Last run failed health check',
        status: 'failed',
        updatedAt: new Date(now - 7200000).toISOString(),
        lastRunAt: new Date(now - 7200000).toISOString(),
        nextRunAt: new Date(now + 86400000 * 6).toISOString(),
        durationMs: 1200,
        failureReason: 'Health check endpoint returned HTTP 503',
        history: [
          { at: new Date(now - 7200000).toISOString(), status: 'failed', durationMs: 1200, note: 'Health check endpoint returned HTTP 503' },
        ],
      },
    ],
  };

  const activity = {
    events: [
      { id: 'demo-ev-1', ts: new Date(now - 120000).toISOString(), kind: 'tailnet', severity: 'crit', title: 'Maple MacBook is now offline', detail: 'Previously direct (online)' },
      { id: 'demo-ev-2', ts: new Date(now - 300000).toISOString(), kind: 'agent', severity: 'ok', title: 'Log indexer is now running', detail: 'idle → running: Indexing Protect motion events' },
      { id: 'demo-ev-3', ts: new Date(now - 900000).toISOString(), kind: 'wan', severity: 'warn', title: 'Harbor Point Clinic WAN uptime changed', detail: 'WAN uptime moved from 100% to 99.2%.' },
      { id: 'demo-ev-4', ts: new Date(now - 1800000).toISOString(), kind: 'device', severity: 'crit', title: 'Garage Camera is now DISCONNECTED', detail: 'Demo Home Lab: CONNECTED → DISCONNECTED' },
      { id: 'demo-ev-5', ts: new Date(now - 3600000).toISOString(), kind: 'agent', severity: 'crit', title: 'Weekly report finished (failed)', detail: 'running → failed: Last run failed health check' },
    ],
  };

  const payload = Object.assign({}, overview, {
    runtime: Object.assign({}, overview.runtime, {
      language: 'Node',
      demoMode: true,
      outboundTls: 'https',
    }),
    topology,
    tailnet,
    traffic,
    agents,
    activity,
    lmstudio: {
      configured: false,
      available: false,
      reason: 'Local model speed tests are optional and not configured in demo mode.',
    },
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 1));
  console.log('wrote', outPath, 'bytes', fs.statSync(outPath).size, 'sites', trafficSites.length, 'tailnet', tailnetDevices.length);
}

main();
