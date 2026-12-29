'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { startServer } = require('../server/index');
const { loadConfig } = require('../collector/config');

const REAL_MARKERS = [
  'Morpheus',
  'Neo',
  'voa-argus01',
  'voa-billing01',
  'nijemtech',
];

const LIVE_SECRETS = [
  'Morpheus',
  'Neo',
  'voa-argus01',
  'voa-billing01',
  'nijemtech.com',
  'noc.nijemtech.com',
  'core-router.nijemtech.ts.net',
  '10.44.12.9',
  '192.168.77.14',
  '8.8.4.4',
  'A1:B2:C3:D4:E5:F6',
  'noc@nijemtech.com',
  'Comcast Business Real',
  'REALHOSTID999',
  'Morpheus-local-llama',
];

const API_PATHS = [
  '/api/runtime',
  '/api/overview',
  '/api/sites',
  '/api/devices',
  '/api/protect',
  '/api/access',
  '/api/topology',
  '/api/tailnet',
  '/api/traffic',
  '/api/agents',
  '/api/activity',
  '/api/lmstudio/models',
  '/api/does-not-exist',
];

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on('error', reject);
  });
}

function request(port, method, urlPath, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: headers || {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function scrubAllowedConfigUrls(blob) {
  // Public SSO logout endpoint is configured, not live telemetry.
  return String(blob)
    .replace(/https:\/\/auth\.nijemtech\.com\/logout/gi, 'https://auth.example.com/logout')
    .replace(/"logoutUrl"\s*:\s*"[^"]*"/g, '"logoutUrl":"ALLOWED"');
}

function assertNoMarkers(blob, markers, label) {
  const text = scrubAllowedConfigUrls(blob);
  for (const marker of markers) {
    if (marker === 'Neo') {
      assert.equal(/\bNeo\b/.test(text), false, label + ' leaked Neo');
    } else {
      assert.equal(text.toLowerCase().includes(marker.toLowerCase()), false, label + ' leaked ' + marker);
    }
  }
}

function liveSnapshot() {
  return {
    runtime: {
      language: 'Node',
      demoMode: false,
      consoleTitle: 'UNIFI COMMAND',
      reason: 'Collected from Morpheus for noc.nijemtech.com',
    },
    hosts: {
      data: [{
        id: 'REALHOSTID999',
        ipAddress: '10.44.12.9',
        reportedState: { name: 'Morpheus', hostname: 'morpheus.nijemtech.ts.net' },
      }],
    },
    sites: {
      data: [{
        siteId: 'live-site-1',
        hostId: 'REALHOSTID999',
        meta: { desc: 'Neo', name: 'voa-argus01' },
        statistics: {
          counts: { totalDevice: 2, offlineDevice: 0 },
          ispInfo: { name: 'Comcast Business Real' },
          wans: { WAN: { externalIp: '8.8.4.4', ispInfo: { name: 'Comcast Business Real' } } },
        },
      }],
    },
    devices: {
      data: [{
        hostName: 'Morpheus',
        devices: [{ id: 'cam1', name: 'voa-billing01', mac: 'A1:B2:C3:D4:E5:F6', ip: '192.168.77.14' }],
      }],
    },
    protect: {
      configured: true,
      cameras: [{ id: 'cam1', name: 'Neo Cam', mac: 'A1:B2:C3:D4:E5:F6' }],
      reason: 'Protect on Morpheus at 10.44.12.9',
    },
    access: { note: 'Access owner noc@nijemtech.com on voa-argus01' },
    topology: {
      nodes: [{ id: 'site:live-site-1', label: 'Morpheus', kind: 'site', status: 'online' }],
      links: [],
    },
    tailnet: {
      configured: true,
      ok: true,
      devices: [{
        id: 'peer-1',
        name: 'Morpheus',
        hostname: 'morpheus',
        dnsName: 'core-router.nijemtech.ts.net',
        addresses: ['100.101.22.9'],
        online: true,
        connectionType: 'direct',
      }],
    },
    traffic: { sites: [{ id: 'live-site-1', name: 'Neo' }], devices: [] },
    agents: {
      items: [{
        id: 'agent-1',
        name: 'Morpheus collector',
        status: 'failed',
        failureReason: 'Health check failed on voa-billing01 / noc.nijemtech.com',
        history: [{ at: '2026-12-29T00:00:00Z', status: 'failed', durationMs: 12, note: 'Neo timeout' }],
      }],
    },
    activity: {
      events: [{
        id: 'ev1',
        summary: 'Morpheus is now offline',
        detail: 'Contact noc@nijemtech.com about 192.168.77.14',
      }],
    },
    lmstudio: {
      configured: true,
      available: true,
      baseUrl: 'http://morpheus.nijemtech.ts.net:1234/v1',
      models: [{ id: 'Morpheus-local-llama', ownedBy: 'nijemtech' }],
      reason: 'LM Studio on Morpheus',
    },
    cloudUrl: 'https://unifi.ui.com/consoles/REALHOSTID999/network/default/dashboard',
    siteManager: { available: false, reason: 'Site Manager auth failed for Morpheus / nijemtech' },
  };
}

describe('demo privacy', () => {
  let demoServer;
  let demoPort;
  let liveServer;
  let livePort;
  let mockLm;
  let mockLmPort;
  let tmp;

  before(async () => {
    demoPort = await freePort();
    demoServer = await startServer({
      config: loadConfig({
        UNIFI_DEMO_MODE: '1',
        UNIFI_PORT: String(demoPort),
        UNIFI_WEB_DIR: './web',
        UNIFI_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-demo-privacy-')),
        UNIFI_CACHE_TTL_SEC: '60',
      }),
    });

    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-live-privacy-'));
    fs.mkdirSync(path.join(tmp, 'snapshots'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'snapshots', 'latest.json'), JSON.stringify(liveSnapshot(), null, 2));

    mockLmPort = await freePort();
    mockLm = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [{ id: 'Morpheus-local-llama', object: 'model', owned_by: 'nijemtech-lab' }],
        }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        req.on('data', () => {});
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{ message: { content: 'pong from Morpheus' } }],
            usage: { completion_tokens: 3 },
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => mockLm.listen(mockLmPort, '127.0.0.1', resolve));

    livePort = await freePort();
    liveServer = await startServer({
      config: loadConfig({
        UNIFI_PORT: String(livePort),
        UNIFI_WEB_DIR: './web',
        UNIFI_DATA_DIR: tmp,
        UNIFI_CACHE_TTL_SEC: '60',
        LM_STUDIO_BASE_URL: 'http://127.0.0.1:' + mockLmPort + '/v1',
      }),
    });
  });

  after(async () => {
    if (demoServer) await new Promise((resolve) => demoServer.close(resolve));
    if (liveServer) await new Promise((resolve) => liveServer.close(resolve));
    if (mockLm) await new Promise((resolve) => mockLm.close(resolve));
  });

  it('env demo mode never returns known real host names or nijemtech domains', async () => {
    for (const p of API_PATHS) {
      const res = await request(demoPort, 'GET', p);
      assertNoMarkers(res.body, REAL_MARKERS, 'env demo ' + p);
    }
    const speed = await request(demoPort, 'POST', '/api/lmstudio/speedtest', { 'Content-Type': 'application/json' }, JSON.stringify({ model: 'demo' }));
    assertNoMarkers(speed.body, REAL_MARKERS, 'env demo speedtest');
    assert.equal(JSON.parse(speed.body).available, false);
  });

  it('masks live-shaped snapshot data for ?demo=1 and the demo cookie', async () => {
    const modes = [
      { pathSuffix: '?demo=1', headers: {} },
      { pathSuffix: '', headers: { Cookie: 'unifi_console_demo=1' } },
    ];
    for (const mode of modes) {
      for (const p of API_PATHS) {
        const res = await request(livePort, 'GET', p + mode.pathSuffix, mode.headers);
        assertNoMarkers(res.body, LIVE_SECRETS, 'live mask ' + p + ' ' + JSON.stringify(mode));
        assert.equal(res.body.includes('unifi.ui.com/consoles/'), false, 'cloud deep link leaked on ' + p);
      }
      const speed = await request(
        livePort,
        'POST',
        '/api/lmstudio/speedtest' + mode.pathSuffix,
        Object.assign({ 'Content-Type': 'application/json' }, mode.headers),
        JSON.stringify({ model: 'Morpheus-local-llama' })
      );
      assert.equal(speed.status, 200);
      assert.equal(speed.headers['x-demo-mode'], 'true');
      assertNoMarkers(speed.body, LIVE_SECRETS, 'live mask speedtest ' + JSON.stringify(mode));
      const speedJson = JSON.parse(speed.body);
      assert.equal(speedJson.available, false, speed.body);
      assert.match(String(speedJson.reason || ''), /demo mode/i);
    }
  });
});
