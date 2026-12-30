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

function wanLinkStatus(status) {
  if (status === 'offline') return 'offline';
  if (status === 'degraded') return 'degraded';
  if (status === 'online') return 'online';
  return status || 'unknown';
}

function trafficBytesPerSec(row) {
  if (!row) return null;
  const tx = row.bytesPerSecTx;
  const rx = row.bytesPerSecRx;
  if (tx == null && rx == null) return null;
  return (tx || 0) + (rx || 0);
}

function wanHubStatus(siteStatuses, siteCount) {
  if (!siteCount) return 'unknown';
  if (siteStatuses.every((s) => s === 'offline')) return 'offline';
  if (siteStatuses.some((s) => s === 'offline' || s === 'degraded')) return 'degraded';
  if (siteStatuses.every((s) => s === 'online')) return 'online';
  return 'unknown';
}

/**
 * Honest topology:
 * - Internet/WAN hub connects every site.
 * - Tailnet hub connects only devices Tailscale reports as peers.
 * Never claim a UniFi site is on the tailnet unless it appears in tailnet.devices.
 */
function buildTopology({ sites, hosts, devices, tailnet, traffic }) {
  const nodes = [];
  const links = [];
  const hostList = (hosts && hosts.data) || [];
  const siteList = (sites && sites.data) || [];
  const hostsById = new Map(hostList.map((h) => [h.id, h]));
  const trafficSites = new Map(((traffic && traffic.sites) || []).map((s) => [s.id, s]));
  const trafficDevs = new Map(((traffic && traffic.devices) || []).map((d) => [d.id, d]));

  const wanId = 'wan-hub';
  const tailnetId = 'tailnet-hub';
  const siteStatuses = siteList.map(siteStatus);
  const peers = (tailnet && tailnet.devices) || [];

  nodes.push({
    id: wanId,
    label: 'Internet',
    kind: 'wan',
    status: wanHubStatus(siteStatuses, siteList.length),
    trafficRx: null,
    trafficTx: null,
  });

  nodes.push({
    id: tailnetId,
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
    links.push({
      from: 'site:' + id,
      to: wanId,
      kind: 'wan',
      status: wanLinkStatus(status),
      bytesPerSec: trafficBytesPerSec(t),
    });
  }

  for (const peer of peers) {
    const t = trafficDevs.get(peer.id) || {};
    const rx = t.bytesPerSecRx ?? null;
    const tx = t.bytesPerSecTx ?? null;
    const peerStatus = peer.online ? peer.connectionType : 'offline';
    nodes.push({
      id: 'peer:' + peer.id,
      label: peer.name || peer.hostname || peer.id,
      kind: 'tailnet',
      status: peerStatus,
      trafficRx: rx,
      trafficTx: tx,
    });
    links.push({
      from: tailnetId,
      to: 'peer:' + peer.id,
      kind: 'tailnet',
      status: peerStatus,
      bytesPerSec: trafficBytesPerSec(t),
    });
  }

  return { nodes, links };
}

module.exports = { buildTopology, siteStatus };
