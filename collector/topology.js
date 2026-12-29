'use strict';

function siteLabel(site, hostsById) {
  const host = hostsById.get(site.hostId);
  return (host && host.reportedState && host.reportedState.name)
    || (site.meta && site.meta.desc)
    || site.hostId
    || site.siteId;
}

function siteStatus(site) {
  const counts = site && site.statistics && site.statistics.counts;
  if (!counts) return 'unknown';
  if ((counts.offlineDevice || 0) > 0 && counts.offlineDevice >= (counts.totalDevice || 0) && counts.totalDevice > 0) {
    return 'offline';
  }
  if ((counts.offlineDevice || 0) > 0) return 'degraded';
  return 'online';
}

function buildTopology({ sites, hosts, devices, tailnet, traffic }) {
  const nodes = [];
  const links = [];
  const hostList = (hosts && hosts.data) || [];
  const siteList = (sites && sites.data) || [];
  const hostsById = new Map(hostList.map((h) => [h.id, h]));
  const trafficSites = new Map(((traffic && traffic.sites) || []).map((s) => [s.id, s]));
  const trafficDevs = new Map(((traffic && traffic.devices) || []).map((d) => [d.id, d]));

  const homeId = 'tailnet-hub';
  nodes.push({
    id: homeId,
    label: 'Tailnet',
    kind: 'tailnet',
    status: tailnet && tailnet.ok ? 'online' : 'unknown',
    trafficRx: null,
    trafficTx: null,
  });

  for (const site of siteList) {
    const id = site.siteId || site.hostId;
    const t = trafficSites.get(id) || {};
    const status = siteStatus(site);
    nodes.push({
      id: 'site:' + id,
      label: siteLabel(site, hostsById),
      kind: 'site',
      status,
      trafficRx: t.bytesPerSecRx ?? null,
      trafficTx: t.bytesPerSecTx ?? null,
    });
    const host = hostsById.get(site.hostId);
    const gwId = 'gw:' + (site.hostId || id);
    nodes.push({
      id: gwId,
      label: (host && host.reportedState && host.reportedState.hostname) || 'gateway',
      kind: 'gateway',
      status,
      trafficRx: t.bytesPerSecRx ?? null,
      trafficTx: t.bytesPerSecTx ?? null,
    });
    links.push({
      from: gwId,
      to: 'site:' + id,
      kind: 'wan',
      status,
      bytesPerSec: (t.bytesPerSecTx || 0) + (t.bytesPerSecRx || 0) || null,
    });
    links.push({
      from: homeId,
      to: gwId,
      kind: 'tailnet',
      status: tailnet && tailnet.ok ? 'online' : 'unknown',
      bytesPerSec: null,
    });
  }

  const peers = (tailnet && tailnet.devices) || [];
  for (const peer of peers) {
    const t = trafficDevs.get(peer.id) || {};
    const rx = t.bytesPerSecRx ?? null;
    const tx = t.bytesPerSecTx ?? null;
    nodes.push({
      id: 'peer:' + peer.id,
      label: peer.name || peer.hostname || peer.id,
      kind: 'tailnet',
      status: peer.online ? peer.connectionType : 'offline',
      trafficRx: rx,
      trafficTx: tx,
    });
    links.push({
      from: homeId,
      to: 'peer:' + peer.id,
      kind: 'tailnet',
      status: peer.online ? peer.connectionType : 'offline',
      bytesPerSec: (tx || 0) + (rx || 0) || null,
    });
  }

  return { nodes, links };
}

module.exports = { buildTopology, siteStatus };
