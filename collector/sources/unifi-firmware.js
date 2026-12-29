'use strict';

/**
 * UniFi firmware reads + the single permitted upgrade POST.
 * Fail closed. Demo/forbidLive never touches the network.
 */
const { httpGetJson, httpPostJson, asArray } = require('../http');

const SM_BASE_DEFAULT = 'https://api.ui.com/v1';
const NETWORK_TYPES = new Set(['uap', 'usw', 'ugw', 'uxg']);

function smBase(cfg) {
  return String((cfg && cfg.firmwareSmBase) || SM_BASE_DEFAULT).replace(/\/$/, '');
}

function apiKey(cfg) {
  return String((cfg && (cfg.firmwareApiKey || cfg.smApiKey)) || '').trim();
}

function headers(cfg) {
  const key = apiKey(cfg);
  if (!key) return null;
  return { 'X-API-Key': key, Accept: 'application/json' };
}

function transportOrThrow(cfg, transport, opts) {
  opts = opts || {};
  if (opts.demo || opts.forbidLive || (cfg && cfg.demoMode && opts.allowDemoLive !== true)) {
    if (!transport) {
      const err = new Error('live UniFi transport forbidden in demo/forbidLive mode');
      err.code = 'FORBID_LIVE';
      throw err;
    }
  }
  if (transport) return transport;
  return {
    getJson: httpGetJson,
    postJson: httpPostJson,
  };
}

function normalizeMac(mac) {
  const raw = String(mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  if (raw.length !== 12) return '';
  return raw.replace(/(.{2})/g, '$1:').slice(0, -1);
}

function versionsMatch(observed, target) {
  function core(v) {
    let s = String(v || '').trim();
    if (!s) return '';
    // Strip vendor/board prefixes like BZ.MT7981_
    s = s.replace(/^[A-Za-z0-9]+\.[A-Za-z0-9]+_/, '');
    // Strip build suffixes +NNNN or -NNNN
    const plus = s.indexOf('+');
    if (plus >= 0) s = s.slice(0, plus);
    const m = s.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : s.toLowerCase();
  }
  const a = core(observed);
  const b = core(target);
  if (!a || !b) return false;
  return a === b;
}

async function getPaginated(transport, url, hdrs, timeoutMs) {
  const items = [];
  let next = url;
  let guard = 0;
  while (next && guard < 50) {
    guard += 1;
    const res = await transport.getJson(next, hdrs, timeoutMs);
    if (!res.ok) return { ok: false, reason: res.reason || ('HTTP ' + res.status), status: res.status, items };
    const data = res.data;
    const page = asArray(data && data.data != null ? data.data : data);
    items.push(...page);
    const token = (data && (data.nextToken || data.nextPageToken || (data.pageInfo && data.pageInfo.nextToken))) || null;
    if (token) {
      const u = new URL(next, smBase({}));
      u.searchParams.set('nextToken', token);
      next = u.toString();
    } else {
      next = null;
    }
  }
  return { ok: true, items };
}

async function fetchWhoami(cfg, transport, opts) {
  const t = transportOrThrow(cfg, transport, opts);
  const hdrs = headers(cfg);
  if (!hdrs) return { ok: false, reason: 'missing API key' };
  return t.getJson(smBase(cfg) + '/v1/whoami', hdrs, 15000);
}

async function fetchSmHostsSitesDevices(cfg, transport, opts) {
  const t = transportOrThrow(cfg, transport, opts);
  const hdrs = headers(cfg);
  if (!hdrs) return { ok: false, reason: 'missing API key', hosts: [], sites: [], devices: [] };
  const base = smBase(cfg);
  const [hosts, sites, devices] = await Promise.all([
    getPaginated(t, base + '/v1/hosts', hdrs, 20000),
    getPaginated(t, base + '/v1/sites', hdrs, 20000),
    getPaginated(t, base + '/v1/devices', hdrs, 20000),
  ]);
  if (!hosts.ok || !sites.ok || !devices.ok) {
    return {
      ok: false,
      reason: hosts.reason || sites.reason || devices.reason || 'SM fetch failed',
      hosts: hosts.items || [],
      sites: sites.items || [],
      devices: devices.items || [],
    };
  }
  return { ok: true, hosts: hosts.items, sites: sites.items, devices: devices.items };
}

function connectorBase(cfg, hostId) {
  return smBase(cfg) + '/v1/connector/consoles/' + encodeURIComponent(hostId) + '/proxy/network';
}

async function fetchConnectorNetworkSites(cfg, hostId, transport, opts) {
  const t = transportOrThrow(cfg, transport, opts);
  const hdrs = headers(cfg);
  if (!hdrs || !hostId) return { ok: false, reason: 'missing key or host', items: [] };
  return getPaginated(t, connectorBase(cfg, hostId) + '/integration/v1/sites', hdrs, 20000);
}

async function fetchOfficialDevices(cfg, hostId, siteId, transport, opts) {
  const t = transportOrThrow(cfg, transport, opts);
  const hdrs = headers(cfg);
  if (!hdrs || !hostId || !siteId) return { ok: false, reason: 'missing params', items: [] };
  const url = connectorBase(cfg, hostId) + '/integration/v1/sites/' + encodeURIComponent(siteId) + '/devices';
  return getPaginated(t, url, hdrs, 25000);
}

function sanitizeLegacyDevice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mac = normalizeMac(raw.mac || raw.mac_address);
  if (!mac) return null;
  const uplink = raw.uplink && typeof raw.uplink === 'object'
    ? {
        name: raw.uplink.name || null,
        type: raw.uplink.type || null,
        uplink_mac: normalizeMac(raw.uplink.uplink_mac || raw.uplink.mac) || null,
      }
    : null;
  return {
    mac: mac,
    name: String(raw.name || raw.hostname || mac),
    model: String(raw.model || raw.model_in_lts || raw.type || ''),
    type: String(raw.type || '').toLowerCase(),
    version: String(raw.version || raw.display_version || ''),
    state: raw.state,
    upgradable: !!raw.upgradable,
    upgrade_to_firmware: raw.upgrade_to_firmware ? String(raw.upgrade_to_firmware) : '',
    upgrading: !!(raw.upgrading || raw.upgrade_state),
    progress: typeof raw.upgrade_progress === 'number' ? raw.upgrade_progress
      : (typeof raw.progress === 'number' ? raw.progress : null),
    uplink: uplink,
    serial: raw.serial ? String(raw.serial) : undefined,
  };
}

async function fetchLegacyDevices(cfg, hostId, internalReference, transport, opts) {
  const t = transportOrThrow(cfg, transport, opts);
  const hdrs = headers(cfg);
  if (!hdrs || !hostId || !internalReference) return { ok: false, reason: 'missing params', items: [] };
  if (String(internalReference).includes('/') || String(internalReference).includes('..')) {
    return { ok: false, reason: 'invalid site reference', items: [] };
  }
  const url = connectorBase(cfg, hostId) + '/api/s/' + encodeURIComponent(internalReference) + '/stat/device';
  const res = await t.getJson(url, hdrs, 25000);
  if (!res.ok) return { ok: false, reason: res.reason || ('HTTP ' + res.status), status: res.status, items: [] };
  const rawList = asArray(res.data && res.data.data != null ? res.data.data : res.data);
  const items = rawList.map(sanitizeLegacyDevice).filter(Boolean);
  return { ok: true, items };
}

/**
 * Single permitted upgrade command. Never retry. Never alternate form.
 */
async function sendUpgradeCommand(cfg, params, transport, opts) {
  params = params || {};
  const t = transportOrThrow(cfg, transport, opts);
  const hdrs = headers(cfg);
  const mac = normalizeMac(params.mac);
  const hostId = params.hostId;
  const internalReference = params.internalReference;
  if (!hdrs || !mac || !hostId || !internalReference) {
    return { ok: false, accepted: false, failed: true, unknown: false, reason: 'missing params' };
  }
  if (String(internalReference).includes('/') || String(internalReference).includes('..')) {
    return { ok: false, accepted: false, failed: true, unknown: false, reason: 'invalid site reference' };
  }
  const url = connectorBase(cfg, hostId) + '/api/s/' + encodeURIComponent(internalReference) + '/cmd/devmgr';
  const signal = opts && opts.signal;
  if (signal && signal.aborted) {
    return {
      ok: false,
      accepted: false,
      failed: false,
      unknown: true,
      reason: 'send timed out',
      timedOut: true,
      aborted: true,
      status: null,
      metaRc: null,
    };
  }
  let res;
  try {
    res = await t.postJson(url, hdrs, { cmd: 'upgrade', mac: mac }, 25000, signal);
  } catch (err) {
    if (signal && signal.aborted) {
      return {
        ok: false,
        accepted: false,
        failed: false,
        unknown: true,
        reason: 'send timed out',
        timedOut: true,
        aborted: true,
        status: null,
        metaRc: null,
      };
    }
    return {
      ok: false,
      accepted: false,
      failed: false,
      unknown: true,
      reason: 'request failed',
      status: null,
      metaRc: null,
    };
  }
  const data = res.data || {};
  const metaRc = data.meta && data.meta.rc != null ? String(data.meta.rc) : null;
  if (!res.ok) {
    const failed = res.status === 403 || res.status === 400 || res.status === 404;
    return {
      ok: false,
      accepted: false,
      failed: failed,
      unknown: !failed,
      status: res.status,
      metaRc: metaRc,
      reason: 'HTTP ' + res.status,
      retryAfter: rateLimitHint(res),
    };
  }
  if (metaRc === 'ok') {
    return { ok: true, accepted: true, failed: false, unknown: false, status: res.status, metaRc: metaRc };
  }
  if (metaRc === 'error') {
    return { ok: false, accepted: false, failed: true, unknown: false, status: res.status, metaRc: metaRc, reason: 'controller rejected upgrade' };
  }
  return { ok: false, accepted: false, failed: false, unknown: true, status: res.status, metaRc: metaRc, reason: 'ambiguous response' };
}

function rateLimitHint(res) {
  if (!res) return null;
  const h = res.headers || {};
  const ra = h['retry-after'] || h['Retry-After'];
  if (!ra) return null;
  const n = parseInt(String(ra), 10);
  return Number.isFinite(n) ? n : null;
}

function isNetworkDeviceType(type) {
  return NETWORK_TYPES.has(String(type || '').toLowerCase());
}

module.exports = {
  normalizeMac,
  versionsMatch,
  fetchWhoami,
  fetchSmHostsSitesDevices,
  fetchConnectorNetworkSites,
  fetchOfficialDevices,
  fetchLegacyDevices,
  sendUpgradeCommand,
  sanitizeLegacyDevice,
  rateLimitHint,
  isNetworkDeviceType,
  NETWORK_TYPES,
  SM_BASE_DEFAULT,
};
