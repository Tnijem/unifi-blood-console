'use strict';

const { execFile } = require('child_process');
const { httpGetJson, asArray } = require('../http');
const { metricOrUnavailable } = require('../unavailable');

function runStatusJson(cmd) {
  return new Promise((resolve) => {
    execFile(cmd, ['status', '--json'], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        resolve({ ok: false, reason: err.code === 'ENOENT' ? cmd + ' not found' : (err.message || 'tailscale status failed') });
        return;
      }
      try {
        resolve({ ok: true, data: JSON.parse(String(stdout || '')) });
      } catch {
        resolve({ ok: false, reason: 'tailscale status --json returned invalid JSON' });
      }
    });
  });
}

function connectionTypeFromPeer(peer) {
  const online = peer.Online === true || peer.online === true || peer.connectedToControl === true;
  if (!online) return 'offline';
  const cur = peer.CurAddr || peer.curAddr || '';
  if (cur && String(cur).trim()) return 'direct';
  const relay = peer.Relay || peer.relay || '';
  if (relay && String(relay).trim()) return 'relay';
  if (peer.PeerAPIURL || peer.peerApiUrl) return 'relay';
  return 'relay';
}

function pickMetric(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

function metricsFromPeer(peer) {
  const src = peer.metrics || peer.Hostinfo || peer.hostinfo || peer;
  const cpu = pickMetric(src, ['cpu', 'cpuPercent', 'CPU']);
  const ram = pickMetric(src, ['ram', 'ramPercent', 'memory', 'mem']);
  const storage = pickMetric(src, ['storage', 'disk', 'diskPercent']);
  const uptimeSec = pickMetric(src, ['uptimeSec', 'uptime', 'Uptime']);
  const metrics = {};
  metrics.cpu = metricOrUnavailable(cpu, 'CPU metrics are not present on this Tailscale peer');
  metrics.ram = metricOrUnavailable(ram, 'RAM metric not present on this Tailscale peer');
  metrics.storage = metricOrUnavailable(storage, 'Storage metric not present on this Tailscale peer');
  metrics.uptimeSec = metricOrUnavailable(uptimeSec, 'Uptime metric not present on this Tailscale peer');
  return metrics;
}

function normalizePeer(id, peer) {
  const hostname = peer.HostName || peer.hostname || peer.name || id;
  const dns = peer.DNSName || peer.dnsName || '';
  const name = peer.HostName || peer.name || hostname;
  const os = peer.OS || peer.os || '';
  const addresses = peer.TailscaleIPs || peer.addresses || peer.tailscaleIps || [];
  const online = peer.Online === true || peer.online === true;
  const connectionType = connectionTypeFromPeer(Object.assign({ Online: online }, peer));
  const rx = peer.RxBytes ?? peer.rxBytes;
  const tx = peer.TxBytes ?? peer.txBytes;
  return {
    id: String(peer.ID || peer.id || peer.PublicKey || id),
    name: String(name),
    hostname: String(hostname),
    dnsName: dns ? String(dns).replace(/\.$/, '') : '',
    os: String(os),
    addresses: Array.isArray(addresses) ? addresses.map(String) : [],
    connectionType,
    online,
    rxBytes: typeof rx === 'number' ? rx : null,
    txBytes: typeof tx === 'number' ? tx : null,
    metrics: metricsFromPeer(peer),
  };
}

function devicesFromStatus(status) {
  const devices = [];
  if (status && status.Self) {
    devices.push(normalizePeer(status.Self.ID || 'self', Object.assign({ Online: true }, status.Self)));
  }
  const peers = (status && status.Peer) || {};
  for (const [key, peer] of Object.entries(peers)) {
    devices.push(normalizePeer(key, peer || {}));
  }
  return devices;
}

function devicesFromApi(payload) {
  const list = asArray(payload && (payload.devices || payload));
  return list.map((d, i) => {
    const online = d.connectedToControl === true || d.online === true;
    const addresses = d.addresses || [];
    return {
      id: String(d.nodeId || d.id || d.deviceId || i),
      name: String(d.name || d.hostname || 'device-' + i),
      hostname: String(d.hostname || d.name || ''),
      dnsName: '',
      os: String(d.os || ''),
      addresses: Array.isArray(addresses) ? addresses.map(String) : [],
      connectionType: online ? (d.clientConnectivity && d.clientConnectivity.mappingVariesByDestIP ? 'direct' : 'relay') : 'offline',
      online,
      rxBytes: typeof d.rxBytes === 'number' ? d.rxBytes : null,
      txBytes: typeof d.txBytes === 'number' ? d.txBytes : null,
      metrics: metricsFromPeer(d),
    };
  });
}

async function fetchTailscaleApi(cfg) {
  const tailnet = encodeURIComponent(cfg.tailscaleTailnet);
  const url = 'https://api.tailscale.com/api/v2/tailnet/' + tailnet + '/devices';
  const res = await httpGetJson(url, { Authorization: 'Bearer ' + cfg.tailscaleApiKey });
  if (!res.ok) {
    return { configured: true, ok: false, available: false, reason: 'Tailscale API: ' + res.reason, devices: [] };
  }
  return {
    configured: true,
    ok: true,
    available: true,
    source: 'api',
    devices: devicesFromApi(res.data),
  };
}

async function fetchTailnet(cfg) {
  const cli = await runStatusJson(cfg.tailscaleStatusCmd);
  if (cli.ok) {
    return {
      configured: true,
      ok: true,
      available: true,
      source: 'cli',
      devices: devicesFromStatus(cli.data),
    };
  }

  if (cfg.tailscaleApiKey && cfg.tailscaleTailnet) {
    return fetchTailscaleApi(cfg);
  }

  const configured = !!(cfg.tailscaleApiKey || cfg.tailscaleTailnet);
  return {
    configured,
    ok: false,
    available: false,
    reason: cli.reason + (configured ? '; Tailscale API requires both TAILSCALE_API_KEY and TAILSCALE_TAILNET' : '; set TAILSCALE_API_KEY and TAILSCALE_TAILNET or install the tailscale CLI'),
    devices: [],
  };
}

module.exports = {
  fetchTailnet,
  devicesFromStatus,
  devicesFromApi,
  connectionTypeFromPeer,
  normalizePeer,
};
