'use strict';

// Builds fixtures/demo-full.json from web/demo-overview.json plus synthetic
// topology, tailnet, traffic, agents, activity, and LM Studio sections.
// All names, IPs, and MACs here are fictional / documentation ranges.

const fs = require('fs');
const path = require('path');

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

  const siteSlice = sites.slice(0, 8);
  const home = sites.find((s) => {
    const host = hosts.find((h) => h.id === s.hostId);
    return host && host.reportedState && host.reportedState.name === 'Demo Home Lab';
  }) || sites[14] || sites[0];
  if (home && !siteSlice.includes(home)) siteSlice.push(home);

  const trafficSites = siteSlice.map((site, i) => {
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
      id: 'demo-morpheus',
      name: 'Morpheus',
      hostname: 'morpheus',
      os: 'linux',
      addresses: ['100.64.0.10'],
      connectionType: 'direct',
      online: true,
      rxBytes: 9123456789,
      txBytes: 3123456789,
      metrics: {
        cpu: metric(18, 'CPU metric not present on this Tailscale peer'),
        ram: metric(42, 'RAM metric not present on this Tailscale peer'),
        storage: metric(61, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(864000, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-neo',
      name: 'Neo',
      hostname: 'neo',
      os: 'linux',
      addresses: ['100.64.0.11'],
      connectionType: 'direct',
      online: true,
      rxBytes: 2234567890,
      txBytes: 1234567890,
      metrics: {
        cpu: metric(9, 'CPU metric not present on this Tailscale peer'),
        ram: metric(37, 'RAM metric not present on this Tailscale peer'),
        storage: metric(null, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(432000, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-voa-argus01',
      name: 'voa-argus01',
      hostname: 'voa-argus01',
      os: 'linux',
      addresses: ['100.64.0.21'],
      connectionType: 'relay',
      online: true,
      rxBytes: 534567890,
      txBytes: 234567890,
      metrics: {
        cpu: metric(null, 'CPU metric not present on this Tailscale peer'),
        ram: metric(null, 'RAM metric not present on this Tailscale peer'),
        storage: metric(null, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metric(null, 'Uptime metric not present on this Tailscale peer'),
      },
    },
    {
      id: 'demo-voa-billing01',
      name: 'voa-billing01',
      hostname: 'voa-billing01',
      os: 'linux',
      addresses: ['100.64.0.22'],
      connectionType: 'direct',
      online: true,
      rxBytes: 334567890,
      txBytes: 134567890,
      metrics: {
        cpu: metric(27, 'CPU metric not present on this Tailscale peer'),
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
        cpu: metric(12, 'CPU metric not present on this Tailscale peer'),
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
        cpu: metric(null, 'CPU metric not present on this Tailscale peer'),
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

  const nodes = [];
  const links = [];
  nodes.push({
    id: 'tailnet-hub',
    label: 'Tailnet',
    kind: 'tailnet',
    status: 'online',
    trafficRx: trafficDevices.reduce((a, d) => a + (d.bytesPerSecRx || 0), 0),
    trafficTx: trafficDevices.reduce((a, d) => a + (d.bytesPerSecTx || 0), 0),
  });

  for (const row of trafficSites) {
    const site = sites.find((s) => s.siteId === row.id);
    const host = site && hosts.find((h) => h.id === site.hostId);
    const gwStatus = (site && site.statistics && site.statistics.counts && site.statistics.counts.offlineDevice)
      ? 'degraded'
      : 'online';
    nodes.push({
      id: 'site:' + row.id,
      label: row.name,
      kind: 'site',
      status: gwStatus,
      trafficRx: row.bytesPerSecRx,
      trafficTx: row.bytesPerSecTx,
    });
    const gwId = 'gw:' + (site ? site.hostId : row.id);
    nodes.push({
      id: gwId,
      label: (host && host.reportedState && host.reportedState.hostname) || 'gateway',
      kind: 'gateway',
      status: gwStatus,
      trafficRx: row.bytesPerSecRx,
      trafficTx: row.bytesPerSecTx,
    });
    links.push({
      from: gwId,
      to: 'site:' + row.id,
      kind: 'wan',
      status: gwStatus,
      bytesPerSec: (row.bytesPerSecTx || 0) + (row.bytesPerSecRx || 0),
    });
    links.push({
      from: 'tailnet-hub',
      to: gwId,
      kind: 'tailnet',
      status: 'online',
      bytesPerSec: null,
    });
  }

  for (const d of tailnetDevices) {
    const t = trafficDevices.find((x) => x.id === d.id);
    nodes.push({
      id: 'peer:' + d.id,
      label: d.name,
      kind: 'tailnet',
      status: d.online ? d.connectionType : 'offline',
      trafficRx: t ? t.bytesPerSecRx : null,
      trafficTx: t ? t.bytesPerSecTx : null,
    });
    links.push({
      from: 'tailnet-hub',
      to: 'peer:' + d.id,
      kind: 'tailnet',
      status: d.online ? d.connectionType : 'offline',
      bytesPerSec: t ? (t.bytesPerSecTx || 0) + (t.bytesPerSecRx || 0) : null,
    });
  }

  const agents = {
    source: 'demo',
    available: true,
    configured: true,
    items: [
      { id: 'agent-collect', name: 'Snapshot collector', description: 'Writes latest.json from UniFi and tailnet sources', status: 'idle', updatedAt: new Date(now - 20000).toISOString() },
      { id: 'agent-backup', name: 'Nightly backup', description: 'Scheduled config export', status: 'scheduled', updatedAt: new Date(now - 3600000).toISOString() },
      { id: 'agent-index', name: 'Log indexer', description: 'Indexing Protect motion events', status: 'running', updatedAt: new Date(now - 5000).toISOString() },
      { id: 'agent-report', name: 'Weekly report', description: 'Last run failed health check', status: 'failed', updatedAt: new Date(now - 7200000).toISOString() },
    ],
  };

  const activity = {
    events: [
      { id: 'demo-ev-1', ts: new Date(now - 120000).toISOString(), kind: 'tailnet', summary: 'Maple MacBook is now offline', detail: 'Previously direct (online)' },
      { id: 'demo-ev-2', ts: new Date(now - 300000).toISOString(), kind: 'agent', summary: 'Log indexer is now running', detail: 'idle → running: Indexing Protect motion events' },
      { id: 'demo-ev-3', ts: new Date(now - 900000).toISOString(), kind: 'wan', summary: 'Harbor Point Clinic WAN uptime changed', detail: 'WAN uptime moved from 100% to 99.2%.' },
      { id: 'demo-ev-4', ts: new Date(now - 1800000).toISOString(), kind: 'device', summary: 'Garage Camera is now DISCONNECTED', detail: 'Demo Home Lab: CONNECTED → DISCONNECTED' },
      { id: 'demo-ev-5', ts: new Date(now - 3600000).toISOString(), kind: 'agent', summary: 'Weekly report finished (failed)', detail: 'running → failed: Last run failed health check' },
    ],
  };

  const payload = Object.assign({}, overview, {
    runtime: Object.assign({}, overview.runtime, {
      language: 'Node',
      demoMode: true,
      outboundTls: 'https',
    }),
    topology: { nodes, links },
    tailnet: {
      configured: true,
      ok: true,
      available: true,
      source: 'demo',
      devices: tailnetDevices,
    },
    traffic: {
      updatedAt: new Date(now).toISOString(),
      sites: trafficSites,
      devices: trafficDevices,
    },
    agents,
    activity,
    lmstudio: {
      configured: false,
      available: false,
      reason: 'LM Studio is not used in demo mode',
    },
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 1));
  console.log('wrote', outPath, 'bytes', fs.statSync(outPath).size, 'sites', trafficSites.length, 'tailnet', tailnetDevices.length);
}

main();
