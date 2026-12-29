'use strict';

const FAKE_SITE_NAMES = [
  'Harbor Point Clinic', 'Maple Street Office', 'Lakeside Library', 'Cedar Ridge School',
  'Northgate Warehouse', 'Summit View Dental', 'Riverbend Cafe', 'Oak Hollow Farm',
  'Pinecrest Studio', 'Westfield Gym', 'Bluebird Bakery', 'Stonebridge Inn',
  'Fairview Pharmacy', 'Hilltop Community Center', 'Demo Home Lab', 'Silver Lake Marina',
  'Redwood Coworking', 'Juniper Vet Clinic', 'Copper Kettle Bistro', 'Willow Park HOA',
  'Granite Peak Lodge', 'Meadowlark Daycare', 'Northwind Annex', 'Glassworks Loft',
];

const FAKE_HOST_LABELS = [
  'atlas', 'beacon', 'cipher', 'drift', 'ember', 'flint', 'grove', 'helix',
  'ion', 'jasper', 'keel', 'lumen', 'mesa', 'nova', 'orbit', 'prism',
];

const FAKE_AGENT_NAMES = [
  'Collector', 'Snapshot Writer', 'Backup Runner', 'Health Watch', 'Config Export',
  'Log Shipper', 'Metric Rollup', 'Alert Relay', 'Inventory Sync', 'Cert Renewer',
  'Tunnel Probe', 'Fleet Diff', 'Uptime Pinger', 'Quota Guard', 'Patch Scout',
];

const FAKE_ISP_NAMES = [
  'Example Fiber', 'Sample Broadband', 'Demo Cable Co.', 'Placeholder Telecom',
  'Documentation ISP', 'Lab Uplink LLC',
];

const FAKE_MODEL_LABELS = [
  'demo-model-a', 'demo-model-b', 'demo-model-c', 'demo-model-d',
  'lab-llm-small', 'lab-llm-medium',
];

/** Fixed topology hub labels — never invent site/clinic names for these. */
const FIXED_HUB_LABELS = {
  'wan-hub': 'Internet',
  'tailnet-hub': 'Tailnet',
};

const NAME_KEYS = new Set([
  'name', 'hostname', 'hostName', 'HostName', 'DNSName', 'dnsName', 'desc', 'label',
  'displayName', 'owner', 'user', 'username', 'note', 'summary', 'detail',
  'isp', 'ispName', 'account', 'accountName', 'accountLabel', 'ispAccount',
  'orgName', 'organization', 'tailnet', 'tailnetName', 'domain', 'magicDnsSuffix',
  'model', 'ownedBy', 'owned_by',
]);

const IP_KEYS = new Set([
  'ip', 'ipAddress', 'externalIp', 'wanIp', 'address', 'CurAddr', 'curAddr',
  'relay', 'Relay',
]);

const MAC_KEYS = new Set(['mac', 'Mac', 'MAC', 'hwAddr', 'hardwareAddress']);

const EMAIL_KEYS = new Set(['email', 'mail', 'ownerEmail', 'userEmail']);

const HOST_KEYS = new Set(['hostname', 'HostName', 'DNSName', 'dnsName']);

const FREE_TEXT_KEYS = new Set([
  'reason', 'error', 'message', 'failureReason', 'preview', 'baseUrl', 'url',
  'href', 'cloudUrl', 'deepLink', 'source',
]);

const KNOWN_REAL_MARKERS = [
  /\bMorpheus\b/gi,
  /\bNeo\b/g,
  /\bvoa-argus01\b/gi,
  /\bvoa-billing01\b/gi,
  /\bnijemtech(?:\.[a-z0-9.-]+)?\b/gi,
];

function fnv1a(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function hex2(n) {
  return n.toString(16).toUpperCase().padStart(2, '0');
}

function looksLikeIpv4(s) {
  return /^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?$/.test(s);
}

function looksLikeIpv6(s) {
  return /^[0-9a-fA-F:]+$/.test(s) && s.includes(':') && !s.includes('.');
}

function looksLikeMac(s) {
  return /^(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(s) || /^[0-9A-Fa-f]{12}$/.test(s);
}

function looksLikeEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function looksLikeFqdn(s) {
  return /^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(s);
}

function isDocumentationIpv4(ip) {
  return ip.startsWith('203.0.113.') || ip.startsWith('198.51.100.') || ip.startsWith('192.0.2.');
}

function fakeIpv4(original) {
  const host = original.replace(/:\d+$/, '');
  const port = original.includes(':') && original.split(':').length === 2 ? original.slice(host.length) : '';
  const h = fnv1a('ip:' + host);
  const prefixes = ['203.0.113.', '198.51.100.', '192.0.2.'];
  let fake = prefixes[h % 3] + String(10 + (h % 240));
  if (fake === host) fake = prefixes[(h + 1) % 3] + String(10 + ((h + 17) % 240));
  return fake + port;
}

function fakeIpv6(original) {
  const h = fnv1a('ip6:' + original);
  return '2001:db8:' + hex2((h >>> 8) & 0xff).toLowerCase() + hex2(h & 0xff).toLowerCase() + '::' + ((h % 0xfffe) + 1).toString(16);
}

function fakeMac(original) {
  const compact = original.replace(/[:-]/g, '').toUpperCase();
  const h = fnv1a('mac:' + compact);
  const last = hex2(h & 0xff);
  const fake = '00005E0053' + last;
  if (original.includes(':')) {
    return fake.match(/.{2}/g).join(':').toLowerCase();
  }
  if (original.includes('-')) {
    return fake.match(/.{2}/g).join('-');
  }
  if (original === original.toLowerCase()) return fake.toLowerCase();
  return fake;
}

function fakeEmail(original) {
  const h = fnv1a('email:' + original.toLowerCase());
  return 'user' + (h % 10000) + '@example.com';
}

function fakeName(original) {
  const h = fnv1a('name:' + original);
  const base = FAKE_SITE_NAMES[h % FAKE_SITE_NAMES.length];
  const suffix = h % 7 === 0 ? ' ' + String.fromCharCode(65 + (h % 26)) : '';
  let fake = base + suffix;
  if (fake === original) fake = FAKE_SITE_NAMES[(h + 3) % FAKE_SITE_NAMES.length] + ' Node';
  return fake;
}

function fakeHostname(original) {
  const h = fnv1a('host:' + original.toLowerCase());
  const label = FAKE_HOST_LABELS[h % FAKE_HOST_LABELS.length];
  const n = (h % 90) + 10;
  let fake = label + '-' + n;
  if (original.includes('.')) fake = fake + '.example.ts.net';
  if (fake === original) fake = 'node-' + n + '.example.ts.net';
  return fake;
}

function fakeAgentName(original) {
  const h = fnv1a('agent:' + original);
  let fake = FAKE_AGENT_NAMES[h % FAKE_AGENT_NAMES.length];
  if (h % 5 === 0) fake = fake + ' ' + String((h % 90) + 10);
  if (fake === original) fake = FAKE_AGENT_NAMES[(h + 3) % FAKE_AGENT_NAMES.length];
  return fake;
}

function fakeIsp(original) {
  const h = fnv1a('isp:' + original);
  let fake = FAKE_ISP_NAMES[h % FAKE_ISP_NAMES.length];
  if (fake === original) fake = FAKE_ISP_NAMES[(h + 1) % FAKE_ISP_NAMES.length];
  return fake;
}

function isAgentLikeObject(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (typeof obj.id === 'string' && /^agent[-_]/i.test(obj.id)) return true;
  if (obj.lastRunAt != null || obj.nextRunAt != null || obj.failureReason !== undefined) return true;
  if (Array.isArray(obj.history) && (obj.status != null || obj.durationMs != null)) return true;
  return false;
}

function isTailnetPeerObject(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.connectionType != null || obj.TailscaleIPs != null || obj.DNSName != null) return true;
  if (typeof obj.id === 'string' && String(obj.kind || '').toLowerCase() === 'tailnet' && obj.id !== 'tailnet-hub') {
    return true;
  }
  if (typeof obj.id === 'string' && obj.id.indexOf('peer:') === 0) return true;
  return false;
}

function isTopologyHubObject(obj) {
  if (!obj || typeof obj !== 'object') return false;
  const id = String(obj.id || '');
  if (FIXED_HUB_LABELS[id]) return true;
  const kind = String(obj.kind || '').toLowerCase();
  return kind === 'wan' || kind === 'internet';
}

function fixedHubLabel(obj) {
  const id = String(obj && obj.id || '');
  if (FIXED_HUB_LABELS[id]) return FIXED_HUB_LABELS[id];
  const kind = String(obj && obj.kind || '').toLowerCase();
  if (kind === 'wan' || kind === 'internet') return 'Internet';
  if (id === 'tailnet-hub' || (kind === 'tailnet' && /hub/i.test(String(obj.label || obj.name || '')))) {
    return 'Tailnet';
  }
  return null;
}

function fakeModel(original) {
  const h = fnv1a('model:' + original);
  let fake = FAKE_MODEL_LABELS[h % FAKE_MODEL_LABELS.length] + '-' + ((h % 90) + 10);
  if (fake === original) fake = 'demo-model-x-' + ((h % 90) + 10);
  return fake;
}

function fakeDomain(original) {
  const h = fnv1a('domain:' + original.toLowerCase());
  return 'tenant-' + ((h % 9000) + 1000) + '.example.ts.net';
}

function createMasker() {
  const memo = new Map();

  function remember(kind, original, factory) {
    const key = kind + '\0' + original;
    if (memo.has(key)) return memo.get(key);
    const fake = factory(original);
    memo.set(key, fake);
    return fake;
  }

  function maskIp(value) {
    const s = String(value);
    if (looksLikeIpv4(s)) return remember('ip4', s, fakeIpv4);
    if (looksLikeIpv6(s)) return remember('ip6', s, fakeIpv6);
    return maskFreeText(s);
  }

  function maskMac(value) {
    const s = String(value);
    if (!s) return s;
    if (looksLikeMac(s)) return remember('mac', s, fakeMac);
    return s;
  }

  function maskEmail(value) {
    return remember('email', String(value), fakeEmail);
  }

  function maskName(value) {
    const s = String(value);
    if (!s) return s;
    if (looksLikeEmail(s)) return maskEmail(s);
    if (looksLikeIpv4(s) || looksLikeIpv6(s)) return maskIp(s);
    if (looksLikeMac(s)) return maskMac(s);
    if (looksLikeFqdn(s) || /\.ts\.net$/i.test(s)) return remember('host', s, fakeHostname);
    return remember('name', s, fakeName);
  }

  function maskHost(value) {
    const s = String(value);
    if (!s) return s;
    return remember('host', s, fakeHostname);
  }

  function maskAgent(value) {
    const s = String(value);
    if (!s) return s;
    return remember('agent', s, fakeAgentName);
  }

  function maskIsp(value) {
    const s = String(value);
    if (!s) return s;
    return remember('isp', s, fakeIsp);
  }

  function maskGraphId(value) {
    const s = String(value);
    const m = /^(site|peer|gw):(.+)$/i.exec(s);
    if (!m) return s;
    return m[1].toLowerCase() + ':' + maskHost(m[2]);
  }

  function maskDisplayName(value, obj) {
    const hub = fixedHubLabel(obj);
    if (hub) return hub;
    if (isAgentLikeObject(obj)) return maskAgent(value);
    if (isTailnetPeerObject(obj)) return maskHost(value);
    return maskName(value);
  }

  function maskModel(value) {
    const s = String(value);
    if (!s) return s;
    return remember('model', s, fakeModel);
  }

  function maskCloudLinks(text) {
    return String(text).replace(
      /https?:\/\/(?:unifi\.)?ui\.com\/[^\s"'<>]*/gi,
      'https://unifi.ui.com'
    );
  }

  function maskFreeText(text) {
    let out = String(text);
    out = maskCloudLinks(out);
    out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => remember('ip4', m, fakeIpv4));
    out = out.replace(/\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g, (m) => remember('mac', m, fakeMac));
    out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => remember('email', m, fakeEmail));
    out = out.replace(/\b(?:[a-zA-Z0-9-]+\.)+ts\.net\b/gi, (m) => remember('domain', m, fakeDomain));
    out = out.replace(/\b(?:[a-zA-Z0-9-]+\.)*nijemtech(?:\.[a-zA-Z0-9-]+)+\b/gi, (m) => remember('domain', m, fakeDomain));
    out = out.replace(/\bnijemtech\b/gi, 'examplecorp');
    for (const re of KNOWN_REAL_MARKERS) {
      out = out.replace(re, (m) => remember('name', m, fakeName));
    }
    out = out.replace(/\bhttps?:\/\/([^/\s"'<>]+)/gi, (full, hostport) => {
      const host = hostport.replace(/:\d+$/, '');
      const port = hostport.slice(host.length);
      if (looksLikeIpv4(host) || looksLikeIpv6(host)) {
        return full.replace(hostport, maskIp(host) + port);
      }
      if (host === 'localhost' || host === '127.0.0.1' || host === 'unifi.ui.com' || host === 'ui.com') {
        return full;
      }
      if (looksLikeFqdn(host) || host.includes('.')) {
        return full.replace(hostport, remember('host', host, fakeHostname) + port);
      }
      return full;
    });
    return out;
  }

  function maskValue(key, value) {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) {
      if (key === 'addresses' || key === 'TailscaleIPs' || key === 'AllowedIPs') {
        return value.map((item) => (typeof item === 'string' ? maskIp(item) : maskNode(item)));
      }
      return value.map((item) => maskValue(key, item));
    }
    if (typeof value === 'object') return maskObject(value);
    if (typeof value !== 'string' && typeof value !== 'number') return value;

    const s = String(value);
    if (key === 'isp' || key === 'ispName' || key === 'accountLabel' || key === 'ispAccount') {
      return maskIsp(s);
    }
    if (key === 'model' || key === 'ownedBy' || key === 'owned_by') return maskModel(s);
    if (EMAIL_KEYS.has(key) || looksLikeEmail(s)) return maskEmail(s);
    if (MAC_KEYS.has(key) || (key === 'id' && looksLikeMac(s))) return maskMac(s);
    if (IP_KEYS.has(key) || looksLikeIpv4(s) || looksLikeIpv6(s)) return maskIp(s);
    if (HOST_KEYS.has(key)) return maskHost(s);
    if (NAME_KEYS.has(key)) return maskName(s);
    if (typeof value === 'string') return maskFreeText(s);
    return value;
  }

  function maskObject(obj) {
    const out = Array.isArray(obj) ? [] : {};
    for (const [k, v] of Object.entries(obj)) {
      // Configured SSO logout URL is not live telemetry — leave it alone.
      if (k === 'logoutUrl') {
        out[k] = v;
        continue;
      }
      if (k === 'id' && typeof v === 'string' && (obj.object === 'model' || obj.ownedBy || obj.owned_by || v.includes('/') || /^lmstudio/i.test(v))) {
        out[k] = maskModel(v);
        continue;
      }
      if ((k === 'hostId' || k === 'siteId' || k === 'consoleId') && typeof v === 'string' && v) {
        out[k] = maskHost(v);
        continue;
      }
      if (k === 'id' && typeof v === 'string' && /^(site|peer|gw):/i.test(v)) {
        // Keep topology / graph ids aligned with masked siteId/hostId / peer ids.
        out[k] = maskGraphId(v);
        continue;
      }
      if (k === 'id' && typeof v === 'string' && (obj.reportedState || obj.ipAddress || obj.type === 'console')) {
        out[k] = maskHost(v);
        continue;
      }
      if ((k === 'from' || k === 'to' || k === 'source' || k === 'target') && typeof v === 'string' && /^(site|peer|gw):/i.test(v)) {
        out[k] = maskGraphId(v);
        continue;
      }
      if ((k === 'label' || k === 'name') && typeof v === 'string' && isTopologyHubObject(obj)) {
        out[k] = fixedHubLabel(obj) || v;
        continue;
      }
      if (k === 'ispInfo' && v && typeof v === 'object' && !Array.isArray(v)) {
        const ispOut = maskObject(v);
        if (v.name != null) ispOut.name = maskIsp(String(v.name));
        out[k] = ispOut;
        continue;
      }
      if ((k === 'name' || k === 'label' || k === 'displayName' || k === 'desc') && typeof v === 'string') {
        out[k] = maskDisplayName(v, obj);
        continue;
      }
      if ((k === 'note' || k === 'summary' || k === 'detail') && typeof v === 'string' && isAgentLikeObject(obj)) {
        // Agent notes may mention sites — keep as free text (no site-name factory).
        out[k] = maskFreeText(v);
        continue;
      }
      out[k] = maskValue(k, v);
    }
    return out;
  }

  function maskNode(node) {
    if (node === null || node === undefined) return node;
    if (Array.isArray(node)) return node.map((item) => maskNode(item));
    if (typeof node === 'object') return maskObject(node);
    if (typeof node === 'string') return maskFreeText(node);
    return node;
  }

  return {
    maskPayload: maskNode,
    maskName,
    maskIp,
    maskMac,
    maskEmail,
    maskHost,
    maskAgent,
    maskIsp,
    maskFreeText,
  };
}

function maskPayload(payload) {
  return createMasker().maskPayload(payload);
}

function deepMask(payload) {
  return maskPayload(payload);
}

function containsKnownRealIdentifiers(value) {
  const blob = typeof value === 'string' ? value : JSON.stringify(value);
  return /\bMorpheus\b/.test(blob)
    || /\bNeo\b/.test(blob)
    || /voa-argus01/i.test(blob)
    || /voa-billing01/i.test(blob)
    || /nijemtech/i.test(blob);
}

module.exports = {
  maskPayload,
  deepMask,
  createMasker,
  fnv1a,
  looksLikeIpv4,
  looksLikeMac,
  isDocumentationIpv4,
  containsKnownRealIdentifiers,
};
