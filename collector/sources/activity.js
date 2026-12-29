'use strict';

function eventId(kind, key, ts) {
  return kind + ':' + key + ':' + ts;
}

function hostDisplayName(host) {
  if (!host) return '';
  const rs = host.reportedState || {};
  return String(rs.name || host.name || host.hostname || '').trim();
}

/**
 * Match site-card display names in web/app.js:
 * meta.desc empty/"default" → host name; else "host · desc".
 */
function siteName(site, hostsById) {
  const desc = String((site && site.meta && (site.meta.desc || site.meta.name)) || '').trim();
  const hostId = site && site.hostId;
  const host = hostsById && hostId ? hostsById.get(hostId) : null;
  const hostName = hostDisplayName(host);
  const descIsDefault = !desc || desc.toLowerCase() === 'default';
  if (descIsDefault) return hostName || hostId || 'site';
  return hostName ? (hostName + ' · ' + desc) : desc;
}

function indexHosts(payload) {
  const map = new Map();
  const hosts = (payload && payload.hosts && (payload.hosts.data || payload.hosts)) || [];
  const list = Array.isArray(hosts) ? hosts : [];
  for (const h of list) {
    if (h && h.id) map.set(h.id, h);
  }
  return map;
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
      map.set(d.id || d.mac, { device: d, hostName: group.hostName, hostId: group.hostId });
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

function worseSev(a, b) {
  const rank = { ok: 0, info: 0, idle: 0, warn: 1, crit: 2 };
  const ra = rank[a] != null ? rank[a] : 0;
  const rb = rank[b] != null ? rank[b] : 0;
  return ra >= rb ? a : b;
}

function isOnlineStatus(status) {
  const s = String(status || '').toUpperCase();
  return s === 'ONLINE' || s === 'CONNECTED' || s === 'OK' || s === 'UP';
}

function isOfflineStatus(status) {
  const s = String(status || '').toUpperCase();
  return s === 'OFFLINE' || s === 'DISCONNECTED' || s === 'DOWN' || s === 'FAILED';
}

function overlapRatio(prevMap, nextMap) {
  if (!prevMap.size || !nextMap.size) return 0;
  let hit = 0;
  for (const id of nextMap.keys()) {
    if (prevMap.has(id)) hit += 1;
  }
  return hit / Math.max(prevMap.size, nextMap.size);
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
      severity: 'ok',
      summary: 'Initial snapshot collected',
      detail: 'No previous snapshot was available for comparison.',
    });
    return events;
  }

  const hostsById = indexHosts(next);
  const prevSites = indexSites(prev);
  const nextSites = indexSites(next);
  const prevDev = indexDevices(prev);
  const nextDev = indexDevices(next);
  const prevTs = indexTailnet(prev);
  const nextTs = indexTailnet(next);
  const prevAg = indexAgents(prev);
  const nextAg = indexAgents(next);

  // Restart / identity churn: avoid flooding the timeline with hundreds of "appeared" rows.
  const siteOverlap = overlapRatio(prevSites, nextSites);
  const devOverlap = overlapRatio(prevDev, nextDev);
  if ((prevSites.size > 0 || prevDev.size > 0) && siteOverlap < 0.2 && devOverlap < 0.2) {
    const changeCount = Math.abs(nextSites.size - prevSites.size) + Math.abs(nextDev.size - prevDev.size);
    events.push({
      id: eventId('collect', 'reconcile', ts),
      ts,
      kind: 'collect',
      severity: 'ok',
      reconcile: true,
      summary: 'Fleet snapshot reconciled after restart (' + changeCount + ' identity changes)',
      detail: 'Site/device identity overlap was too low for a meaningful per-item diff.',
    });
    return events;
  }

  for (const [id, site] of nextSites) {
    const before = prevSites.get(id);
    const name = siteName(site, hostsById);
    const wan = site.statistics && site.statistics.percentages && site.statistics.percentages.wanUptime;
    const prevWan = before && before.statistics && before.statistics.percentages && before.statistics.percentages.wanUptime;
    if (before && typeof wan === 'number' && typeof prevWan === 'number' && wan !== prevWan) {
      const recovering = wan > prevWan;
      const drop = prevWan - wan;
      events.push({
        id: eventId('wan', id, ts),
        ts,
        kind: 'wan',
        site: name,
        severity: recovering ? 'ok' : (drop >= 5 ? 'crit' : 'warn'),
        summary: name + ' WAN uptime ' + (recovering ? 'recovered' : 'changed'),
        detail: 'WAN uptime moved from ' + prevWan + '% to ' + wan + '%.',
      });
    }
    const off = site.statistics && site.statistics.counts && site.statistics.counts.offlineDevice;
    const prevOff = before && before.statistics && before.statistics.counts && before.statistics.counts.offlineDevice;
    if (before && typeof off === 'number' && typeof prevOff === 'number' && off !== prevOff) {
      const recovering = off < prevOff;
      events.push({
        id: eventId('site-offline', id, ts),
        ts,
        kind: 'device',
        site: name,
        severity: recovering ? 'ok' : (off - prevOff >= 3 ? 'crit' : 'warn'),
        summary: name + ' offline device count ' + (recovering ? 'improved' : 'increased'),
        detail: 'Offline devices moved from ' + prevOff + ' to ' + off + '.',
      });
    }
  }

  // Group device status changes by site/host for this poll.
  const bySite = new Map();
  for (const [id, row] of nextDev) {
    const before = prevDev.get(id);
    if (!before || before.device.status === row.device.status) continue;
    const siteKey = row.hostId || row.hostName || 'site';
    const siteLabel = row.hostName || siteKey;
    if (!bySite.has(siteKey)) bySite.set(siteKey, { site: siteLabel, children: [] });
    const worse = isOfflineStatus(row.device.status) && isOnlineStatus(before.device.status);
    const better = isOnlineStatus(row.device.status) && isOfflineStatus(before.device.status);
    bySite.get(siteKey).children.push({
      id: eventId('device-status', id, ts),
      title: (row.device.name || id) + ' is now ' + row.device.status,
      detail: before.device.status + ' → ' + row.device.status,
      severity: worse ? 'crit' : (better ? 'ok' : 'warn'),
    });
  }
  for (const [, group] of bySite) {
    let sev = 'ok';
    group.children.forEach((c) => { sev = worseSev(sev, c.severity); });
    if (group.children.length === 1) {
      const c = group.children[0];
      events.push({
        id: c.id,
        ts,
        kind: 'device',
        site: group.site,
        severity: c.severity,
        summary: c.title,
        detail: group.site + ': ' + c.detail,
      });
    } else {
      events.push({
        id: eventId('device-group', group.site, ts),
        ts,
        kind: 'device',
        site: group.site,
        severity: sev,
        summary: group.children.length + ' devices changed status at ' + group.site,
        detail: group.children.map((c) => c.title).join('; '),
        children: group.children,
      });
    }
  }

  // If still too many raw rows, collapse into a reconcile summary.
  if (events.length > 25) {
    return [{
      id: eventId('collect', 'reconcile-storm', ts),
      ts,
      kind: 'collect',
      severity: 'ok',
      reconcile: true,
      summary: 'Fleet snapshot reconciled after restart (' + events.length + ' changes)',
      detail: 'Too many simultaneous diffs for a readable timeline; showing a single summary.',
      children: events.slice(0, 40).map((e) => ({
        title: e.summary,
        detail: e.detail,
        severity: e.severity,
      })),
    }];
  }

  for (const [id, peer] of nextTs) {
    const before = prevTs.get(id);
    if (!before) {
      events.push({
        id: eventId('tailnet-join', id, ts),
        ts,
        kind: 'tailnet',
        severity: 'ok',
        summary: (peer.name || id) + ' appeared on the tailnet',
        detail: 'connectionType=' + peer.connectionType,
      });
    } else if (before.connectionType !== peer.connectionType || before.online !== peer.online) {
      const worse = (before.online && peer.online === false) || String(peer.connectionType).toLowerCase() === 'offline';
      events.push({
        id: eventId('tailnet-path', id, ts),
        ts,
        kind: 'tailnet',
        severity: worse ? 'warn' : 'ok',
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
        severity: 'warn',
        summary: (peer.name || id) + ' left the tailnet snapshot',
        detail: 'Peer was present in the previous snapshot.',
      });
    }
  }

  for (const [id, agent] of nextAg) {
    const before = prevAg.get(id);
    if (before && before.status !== agent.status) {
      const finished = (before.status === 'running' || before.status === 'scheduled') && (agent.status === 'idle' || agent.status === 'failed');
      const failed = agent.status === 'failed' || agent.status === 'error';
      const recovered = before.status === 'failed' && (agent.status === 'running' || agent.status === 'idle');
      events.push({
        id: eventId('agent', id, ts),
        ts,
        kind: 'agent',
        severity: failed ? 'crit' : (recovered || agent.status === 'running' || agent.status === 'idle' ? 'ok' : 'warn'),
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

module.exports = { diffSnapshots, mergeActivity, siteName };
