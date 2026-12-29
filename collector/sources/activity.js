'use strict';

function eventId(kind, key, ts) {
  return kind + ':' + key + ':' + ts;
}

function siteName(site) {
  return (site && site.meta && (site.meta.desc || site.meta.name)) || (site && site.hostId) || 'site';
}

function indexSites(payload) {
  const map = new Map();
  const sites = (payload && payload.sites && payload.sites.data) || [];
  for (const site of sites) {
    const id = site.siteId || site.hostId;
    if (id) map.set(id, site);
  }
  return map;
}

function indexDevices(payload) {
  const map = new Map();
  const groups = (payload && payload.devices && payload.devices.data) || [];
  for (const group of groups) {
    for (const d of group.devices || []) {
      map.set(d.id || d.mac, { device: d, hostName: group.hostName });
    }
  }
  return map;
}

function indexTailnet(payload) {
  const map = new Map();
  const devices = (payload && payload.tailnet && payload.tailnet.devices) || [];
  for (const d of devices) map.set(d.id, d);
  return map;
}

function indexAgents(payload) {
  const map = new Map();
  const items = (payload && payload.agents && payload.agents.items) || [];
  for (const a of items) map.set(a.id, a);
  return map;
}

function diffSnapshots(prev, next, nowIso) {
  const ts = nowIso || new Date().toISOString();
  const events = [];
  if (!next) return events;

  if (!prev) {
    events.push({
      id: eventId('collect', 'initial', ts),
      ts,
      kind: 'collect',
      summary: 'Initial snapshot collected',
      detail: 'No previous snapshot was available for comparison.',
    });
    return events;
  }

  const prevSites = indexSites(prev);
  const nextSites = indexSites(next);
  for (const [id, site] of nextSites) {
    const before = prevSites.get(id);
    const wan = site.statistics && site.statistics.percentages && site.statistics.percentages.wanUptime;
    const prevWan = before && before.statistics && before.statistics.percentages && before.statistics.percentages.wanUptime;
    if (before && typeof wan === 'number' && typeof prevWan === 'number' && wan !== prevWan) {
      events.push({
        id: eventId('wan', id, ts),
        ts,
        kind: 'wan',
        summary: siteName(site) + ' WAN uptime changed',
        detail: 'WAN uptime moved from ' + prevWan + '% to ' + wan + '%.',
      });
    }
    const off = site.statistics && site.statistics.counts && site.statistics.counts.offlineDevice;
    const prevOff = before && before.statistics && before.statistics.counts && before.statistics.counts.offlineDevice;
    if (before && typeof off === 'number' && typeof prevOff === 'number' && off !== prevOff) {
      events.push({
        id: eventId('site-offline', id, ts),
        ts,
        kind: 'device',
        summary: siteName(site) + ' offline device count changed',
        detail: 'Offline devices moved from ' + prevOff + ' to ' + off + '.',
      });
    }
  }

  const prevDev = indexDevices(prev);
  const nextDev = indexDevices(next);
  for (const [id, row] of nextDev) {
    const before = prevDev.get(id);
    if (before && before.device.status !== row.device.status) {
      events.push({
        id: eventId('device-status', id, ts),
        ts,
        kind: 'device',
        summary: (row.device.name || id) + ' is now ' + row.device.status,
        detail: (row.hostName || 'site') + ': ' + before.device.status + ' → ' + row.device.status,
      });
    }
  }

  const prevTs = indexTailnet(prev);
  const nextTs = indexTailnet(next);
  for (const [id, peer] of nextTs) {
    const before = prevTs.get(id);
    if (!before) {
      events.push({
        id: eventId('tailnet-join', id, ts),
        ts,
        kind: 'tailnet',
        summary: (peer.name || id) + ' appeared on the tailnet',
        detail: 'connectionType=' + peer.connectionType,
      });
    } else if (before.connectionType !== peer.connectionType || before.online !== peer.online) {
      events.push({
        id: eventId('tailnet-path', id, ts),
        ts,
        kind: 'tailnet',
        summary: (peer.name || id) + ' is now ' + peer.connectionType,
        detail: 'Previously ' + before.connectionType + (before.online ? ' (online)' : ' (offline)'),
      });
    }
  }
  for (const [id, peer] of prevTs) {
    if (!nextTs.has(id)) {
      events.push({
        id: eventId('tailnet-leave', id, ts),
        ts,
        kind: 'tailnet',
        summary: (peer.name || id) + ' left the tailnet snapshot',
        detail: 'Peer was present in the previous snapshot.',
      });
    }
  }

  const prevAg = indexAgents(prev);
  const nextAg = indexAgents(next);
  for (const [id, agent] of nextAg) {
    const before = prevAg.get(id);
    if (before && before.status !== agent.status) {
      const finished = (before.status === 'running' || before.status === 'scheduled') && (agent.status === 'idle' || agent.status === 'failed');
      events.push({
        id: eventId('agent', id, ts),
        ts,
        kind: 'agent',
        summary: finished
          ? (agent.name || id) + ' finished (' + agent.status + ')'
          : (agent.name || id) + ' is now ' + agent.status,
        detail: before.status + ' → ' + agent.status + (agent.description ? ': ' + agent.description : ''),
      });
    }
  }

  return events;
}

function mergeActivity(prevEvents, newEvents, limit) {
  const cap = limit || 100;
  const seen = new Set();
  const out = [];
  for (const ev of [...(newEvents || []), ...(prevEvents || [])]) {
    if (!ev || !ev.id || seen.has(ev.id)) continue;
    seen.add(ev.id);
    out.push(ev);
    if (out.length >= cap) break;
  }
  return out;
}

module.exports = { diffSnapshots, mergeActivity };
