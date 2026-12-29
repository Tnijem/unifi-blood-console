'use strict';

const { httpGetJson, asArray, parseMaybeJson } = require('../http');

const SM_BASE = 'https://api.ui.com/v1';

function emptyProtect(configured, reason) {
  return {
    configured: !!configured,
    ok: false,
    available: false,
    reason: reason || (configured ? 'Protect API unreachable' : 'UNIFI_PROTECT_BASE_URL or API key not set'),
    meta: null,
    cameras: [],
    sensors: [],
    sirens: [],
    chimes: [],
    nvrs: null,
  };
}

function accessPayload(configured, ok, doors) {
  if (ok) {
    return {
      connectorStatus: 'connected',
      doors: doors || [],
      note: 'Live UniFi Access door lock states connected.',
    };
  }
  if (configured) {
    return {
      connectorStatus: 'unreachable',
      doors: [],
      note: 'UNIFI_ACCESS_BASE_URL is configured but unreachable from this host; showing live Access hardware from Site Manager.',
    };
  }
  return {
    connectorStatus: 'lan_required',
    doors: [],
    note: 'Showing live Access hubs & readers from Site Manager. Set UNIFI_ACCESS_BASE_URL (LAN/Tailscale controller port 12445) + UNIFI_ACCESS_API_TOKEN for live door lock states and entry logs.',
  };
}

async function fetchSiteManager(cfg) {
  if (!cfg.smApiKey) {
    return {
      ok: false,
      available: false,
      reason: 'UNIFI_SM_API_KEY is not set',
      hosts: { data: [] },
      sites: { data: [] },
      devices: { data: [] },
    };
  }
  const headers = { 'X-API-KEY': cfg.smApiKey };
  const [hosts, sites, devices] = await Promise.all([
    httpGetJson(SM_BASE + '/hosts', headers),
    httpGetJson(SM_BASE + '/sites', headers),
    httpGetJson(SM_BASE + '/devices', headers),
  ]);
  const ok = hosts.ok && sites.ok && devices.ok;
  const reasons = [];
  if (!hosts.ok) reasons.push('hosts: ' + hosts.reason);
  if (!sites.ok) reasons.push('sites: ' + sites.reason);
  if (!devices.ok) reasons.push('devices: ' + devices.reason);
  return {
    ok,
    available: ok,
    reason: ok ? undefined : reasons.join('; ') || 'Site Manager request failed',
    hosts: hosts.ok ? (hosts.data && hosts.data.data ? hosts.data : { data: asArray(hosts.data) }) : { data: [] },
    sites: sites.ok ? (sites.data && sites.data.data ? sites.data : { data: asArray(sites.data) }) : { data: [] },
    devices: devices.ok ? (devices.data && devices.data.data ? devices.data : { data: asArray(devices.data) }) : { data: [] },
  };
}

async function fetchProtect(cfg) {
  const configured = !!(cfg.protectBaseUrl && cfg.protectApiKey);
  if (!configured) return emptyProtect(false);
  const headers = { 'X-API-Key': cfg.protectApiKey };
  const base = cfg.protectBaseUrl;
  const [meta, cameras, sensors, sirens, chimes, nvrs] = await Promise.all([
    httpGetJson(base + '/meta/info', headers),
    httpGetJson(base + '/cameras', headers),
    httpGetJson(base + '/sensors', headers),
    httpGetJson(base + '/sirens', headers),
    httpGetJson(base + '/chimes', headers),
    httpGetJson(base + '/nvrs', headers),
  ]);
  const anyOk = [meta, cameras, sensors, sirens, chimes, nvrs].some((r) => r.ok);
  if (!anyOk) {
    return emptyProtect(true, 'Protect API unreachable: ' + (meta.reason || cameras.reason || 'request failed'));
  }
  return {
    configured: true,
    ok: true,
    available: true,
    meta: meta.ok ? meta.data : null,
    cameras: cameras.ok ? asArray(cameras.data) : [],
    sensors: sensors.ok ? asArray(sensors.data) : [],
    sirens: sirens.ok ? asArray(sirens.data) : [],
    chimes: chimes.ok ? asArray(chimes.data) : [],
    nvrs: nvrs.ok ? (Array.isArray(nvrs.data) ? (nvrs.data[0] || null) : nvrs.data) : null,
  };
}

async function fetchAccess(cfg) {
  const configured = !!(cfg.accessBaseUrl && cfg.accessApiToken);
  if (!configured) {
    return { configured: false, ok: false, payload: accessPayload(false, false, []) };
  }
  const res = await httpGetJson(cfg.accessBaseUrl + '/doors', {
    Authorization: 'Bearer ' + cfg.accessApiToken,
  });
  if (!res.ok) {
    return { configured: true, ok: false, payload: accessPayload(true, false, []), reason: res.reason };
  }
  const doors = asArray(parseMaybeJson(res.data, res.data));
  return { configured: true, ok: true, payload: accessPayload(true, true, doors) };
}

async function fetchUnifi(cfg) {
  const [sm, protect, access] = await Promise.all([
    fetchSiteManager(cfg),
    fetchProtect(cfg),
    fetchAccess(cfg),
  ]);
  return {
    siteManagerOk: sm.ok,
    siteManagerAvailable: sm.available,
    siteManagerReason: sm.reason,
    hosts: sm.hosts,
    sites: sm.sites,
    devices: sm.devices,
    protect,
    accessConfigured: access.configured,
    accessOk: access.ok,
    access: access.payload,
  };
}

module.exports = { fetchUnifi, fetchSiteManager, fetchProtect, fetchAccess, accessPayload, emptyProtect };
