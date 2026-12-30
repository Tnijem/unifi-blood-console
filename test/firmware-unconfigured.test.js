'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { startServer } = require('../server/index');
const { loadConfig } = require('../collector/config');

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

function request(port, method, pathname, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathname,
      headers: headers || {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(buf); } catch { json = null; }
        resolve({ status: res.statusCode, body: buf, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('firmware unconfigured live GETs', () => {
  let server;
  let port;
  let dataDir;
  let origin;

  before(async () => {
    port = await freePort();
    origin = 'http://127.0.0.1:' + port;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-unconf-'));
    // Live-shaped: no demo, no auth check URL, firmware writes remain off.
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: dataDir,
      NOC_PUBLIC_ORIGIN: origin,
      NOC_FIRMWARE_UPDATES_ENABLED: '0',
      // Explicitly clear auth — loadConfig may inherit nothing in tests.
      AUTH_CHECK_URL: '',
      NOC_AUTH_CHECK_URL: '',
    });
    // Ensure auth check is absent even if env leaked into the process.
    cfg.authCheckUrl = '';
    cfg.demoMode = false;
    cfg.firmwareUpdatesEnabled = false;
    server = await startServer({ config: cfg });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  });

  it('GET session returns 200 not-configured instead of 503', async () => {
    const res = await request(port, 'GET', '/api/firmware/session');
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.configured, false);
    assert.match(String(res.json.reason || ''), /not configured/i);
    assert.equal(res.json.liveEnabled, false);
    assert.equal(res.json.capabilities.canStartUpdates, false);
  });

  it('GET status returns 200 not-configured instead of 503', async () => {
    const res = await request(port, 'GET', '/api/firmware/status');
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.configured, false);
    assert.deepEqual(res.json.jobs, []);
  });

  it('runtime reports firmwareConfigured false', async () => {
    const res = await request(port, 'GET', '/api/runtime');
    assert.equal(res.status, 200);
    assert.equal(res.json.firmwareConfigured, false);
    assert.equal(res.json.firmwareUpdatesLive, false);
  });

  it('POST preview still fails closed', async () => {
    const res = await request(port, 'POST', '/api/firmware/preview', {
      Origin: origin,
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'same-origin',
    }, JSON.stringify({ siteId: 'x' }));
    assert.ok(res.status === 403 || res.status === 401 || res.status === 503, 'write must fail closed, got ' + res.status);
  });
});
