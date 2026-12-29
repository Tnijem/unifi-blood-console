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

const NAME_KEYS = new Set([
  'name', 'hostname', 'hostName', 'HostName', 'DNSName', 'desc', 'label',
  'displayName', 'owner', 'user', 'username', 'note', 'summary', 'detail',
  'isp', 'ispName',
]);

const IP_KEYS = new Set([
  'ip', 'ipAddress', 'externalIp', 'wanIp', 'address', 'CurAddr', 'curAddr',
  'relay', 'Relay',
]);

const MAC_KEYS = new Set(['mac', 'Mac', 'MAC', 'hwAddr', 'hardwareAddress']);

const EMAIL_KEYS = new Set(['email', 'mail', 'ownerEmail', 'userEmail']);

const HOST_KEYS = new Set(['hostname', 'HostName', 'DNSName']);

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
    return remember('name', s, fakeName);
  }

  function maskHost(value) {
    const s = String(value);
    if (!s) return s;
    return remember('host', s, fakeHostname);
  }

  function maskFreeText(text) {
    let out = String(text);
    out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => remember('ip4', m, fakeIpv4));
    out = out.replace(/\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g, (m) => remember('mac', m, fakeMac));
    out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => remember('email', m, fakeEmail));
    return out;
  }

  function maskValue(key, value) {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) {
      if (key === 'addresses' || key === 'TailscaleIPs' || key === 'AllowedIPs') {
        return value.map((item) => (typeof item === 'string' ? maskIp(item) : maskNode(item)));
      }
      return value.map((item) => maskNode(item, key));
    }
    if (typeof value === 'object') return maskObject(value);
    if (typeof value !== 'string' && typeof value !== 'number') return value;

    const s = String(value);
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

  return { maskPayload: maskNode, maskName, maskIp, maskMac, maskEmail, maskHost };
}

function maskPayload(payload) {
  return createMasker().maskPayload(payload);
}

module.exports = {
  maskPayload,
  createMasker,
  fnv1a,
  looksLikeIpv4,
  looksLikeMac,
  isDocumentationIpv4,
};
