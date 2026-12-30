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
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8'), json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('firmware API demo flow', () => {
  let server;
  let port;
  let origin;
  let dataDir;

  before(async () => {
    port = await freePort();
    origin = 'http://127.0.0.1:' + port;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-api-'));
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '1',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: dataDir,
      UNIFI_CACHE_TTL_SEC: '60',
      NOC_PUBLIC_ORIGIN: origin,
      NOC_FIRMWARE_UPDATES_ENABLED: '0',
    });
    server = await startServer({ config: cfg });
  });

  after(async () => {
    if (server) {
      if (server.state && server.state.firmware && server.state.firmware.stopWorkers) {
        try { server.state.firmware.stopWorkers(); } catch (_) {}
      }
      await new Promise((resolve) => server.close(resolve));
    }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  });

  function browserHeaders(extra) {
    return Object.assign({
      Origin: origin,
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'same-origin',
      Cookie: 'nijemtech_sso=demo-session',
    }, extra || {});
  }

  async function session() {
    const res = await request(port, 'GET', '/api/firmware/session?demo=1', {
      Cookie: 'nijemtech_sso=demo-session',
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.csrfToken);
    assert.equal(res.json.capabilities.canStartUpdates, true);
    return res.json;
  }

  it('serves demo firmware status with fake devices only', async () => {
    const res = await request(port, 'GET', '/api/firmware/status?demo=1', {
      Cookie: 'nijemtech_sso=demo-session',
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.demo, true);
    assert.ok(Array.isArray(res.json.devices));
    assert.ok(res.json.devices.some((d) => d.id === 'demo-dev-ap-lobby'));
    assert.ok(!JSON.stringify(res.json).includes('nijemtech'));
  });

  it('rejects POST without Origin / CSRF', async () => {
    const noOrigin = await request(port, 'POST', '/api/firmware/preview?demo=1', {
      'Content-Type': 'application/json',
      Cookie: 'nijemtech_sso=demo-session',
    }, JSON.stringify({ siteId: 'demo-site-north', deviceIds: ['demo-dev-ap-lobby'], demo: true }));
    assert.equal(noOrigin.status, 403);

    const sess = await session();
    const badCsrf = await request(port, 'POST', '/api/firmware/preview?demo=1', browserHeaders({
      'X-NOC-CSRF': '0'.repeat(64),
    }), JSON.stringify({ siteId: 'demo-site-north', deviceIds: ['demo-dev-ap-lobby'], demo: true }));
    assert.equal(badCsrf.status, 403);
    assert.ok(sess.csrfToken);
  });

  it('previews and runs a demo job to success', async () => {
    const sess = await session();
    const preview = await request(port, 'POST', '/api/firmware/preview?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify({
      siteId: 'demo-site-north',
      deviceIds: ['demo-dev-ap-lobby'],
      demo: true,
    }));
    assert.equal(preview.status, 200, preview.body);
    assert.ok(preview.json.planId);
    assert.equal(preview.json.eligible.length, 1);

    const jobRes = await request(port, 'POST', '/api/firmware/jobs?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify({
      planId: preview.json.planId,
      selectedItemIds: ['demo-dev-ap-lobby'],
      acknowledgeReboot: true,
      acknowledgeSiteOutage: false,
      demo: true,
      idempotencyKey: 'demo-success-1',
    }));
    assert.equal(jobRes.status, 202, jobRes.body);
    assert.ok(jobRes.json.id);

    let final = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const poll = await request(port, 'GET', '/api/firmware/jobs/' + jobRes.json.id + '?demo=1', {
        Cookie: 'nijemtech_sso=demo-session',
      });
      assert.equal(poll.status, 200);
      if (poll.json.status === 'succeeded' || poll.json.status === 'failed') {
        final = poll.json;
        break;
      }
    }
    assert.ok(final, 'job did not finish');
    assert.equal(final.status, 'succeeded');
    assert.equal(final.items[0].status, 'succeeded');
  });

  it('demo failure path marks job failed', async () => {
    const sess = await session();
    const preview = await request(port, 'POST', '/api/firmware/preview?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify({
      siteId: 'demo-site-south',
      deviceIds: ['demo-dev-ap-fail'],
      demo: true,
    }));
    assert.equal(preview.status, 200, preview.body);

    const jobRes = await request(port, 'POST', '/api/firmware/jobs?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify({
      planId: preview.json.planId,
      selectedItemIds: ['demo-dev-ap-fail'],
      acknowledgeReboot: true,
      acknowledgeSiteOutage: false,
      demo: true,
      idempotencyKey: 'demo-fail-1',
    }));
    assert.equal(jobRes.status, 202, jobRes.body);

    let final = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const poll = await request(port, 'GET', '/api/firmware/jobs/' + jobRes.json.id + '?demo=1', {
        Cookie: 'nijemtech_sso=demo-session',
      });
      if (poll.json.status === 'succeeded' || poll.json.status === 'failed') {
        final = poll.json;
        break;
      }
    }
    assert.ok(final);
    assert.equal(final.status, 'failed');
  });

  it('live firmware stays off without exact enable flag', async () => {
    const runtime = await request(port, 'GET', '/api/runtime');
    assert.equal(runtime.status, 200);
    assert.equal(runtime.json.firmwareUpdatesLive, false);
  });

  it('demo job create is idempotent after the plan is consumed', async () => {
    const sess = await session();
    const preview = await request(port, 'POST', '/api/firmware/preview?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify({
      siteId: 'demo-site-north',
      deviceIds: ['demo-dev-sw-core'],
      demo: true,
    }));
    assert.equal(preview.status, 200, preview.body);
    const body = {
      planId: preview.json.planId,
      selectedItemIds: ['demo-dev-sw-core'],
      acknowledgeReboot: true,
      acknowledgeSiteOutage: false,
      demo: true,
      idempotencyKey: 'demo-idem-retry-1',
    };
    const first = await request(port, 'POST', '/api/firmware/jobs?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify(body));
    assert.equal(first.status, 202, first.body);
    const second = await request(port, 'POST', '/api/firmware/jobs?demo=1', browserHeaders({
      'X-NOC-CSRF': sess.csrfToken,
    }), JSON.stringify(body));
    assert.equal(second.status, 202, second.body);
    assert.equal(second.json.id, first.json.id);
    assert.notEqual(second.status, 404);
  });

  it('demo runtime stays readOnly while canStartFirmwareUpdates is true', async () => {
    const runtime = await request(port, 'GET', '/api/runtime');
    assert.equal(runtime.json.demoMode, true);
    assert.equal(runtime.json.readOnly, true);
    assert.equal(runtime.json.canStartFirmwareUpdates, true);
    assert.equal(runtime.json.firmwareUpdatesLive, false);
  });
});

describe('firmware live remains fail-closed', () => {
  it('does not enable live with truthy-looking values other than 1', () => {
    const cfg = loadConfig({ NOC_FIRMWARE_UPDATES_ENABLED: 'true' });
    assert.equal(cfg.firmwareUpdatesEnabled, false);
  });
});
