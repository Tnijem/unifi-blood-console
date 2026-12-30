'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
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

function request(port, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: headers || {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('API demo server', () => {
  let server;
  let port;

  before(async () => {
    port = await freePort();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '1',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: './data',
      UNIFI_CACHE_TTL_SEC: '60',
    });
    server = await startServer({ config: cfg });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('serves runtime with demoMode and read-only headers', async () => {
    const res = await request(port, 'GET', '/api/runtime');
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-read-only'], 'true');
    assert.equal(res.headers['x-demo-mode'], 'true');
    assert.match(res.headers['cache-control'] || '', /no-store/);
    const json = JSON.parse(res.body);
    assert.equal(json.demoMode, true);
    assert.equal(json.readOnly, true);
    assert.equal(json.language, 'Node');
  });

  it('serves overview and extended endpoints with expected shapes', async () => {
    const overview = JSON.parse((await request(port, 'GET', '/api/overview')).body);
    assert.ok(overview.runtime);
    assert.ok(overview.hosts && Array.isArray(overview.hosts.data));
    assert.ok(overview.sites && Array.isArray(overview.sites.data));
    assert.ok(overview.devices && Array.isArray(overview.devices.data));
    assert.ok(overview.protect);
    assert.ok(overview.access);
    assert.ok(overview.topology && Array.isArray(overview.topology.nodes));
    assert.ok(overview.tailnet && Array.isArray(overview.tailnet.devices));
    assert.ok(overview.traffic && Array.isArray(overview.traffic.sites));
    assert.ok(overview.agents && Array.isArray(overview.agents.items));
    assert.ok(overview.activity && Array.isArray(overview.activity.events));
    assert.equal(overview.lmstudio.configured, false);

    const topology = JSON.parse((await request(port, 'GET', '/api/topology')).body);
    assert.ok(topology.nodes.length >= 8);
    assert.ok(topology.links.length >= 1);
    assert.ok(['site', 'gateway', 'tailnet', 'wan', 'internet'].includes(topology.nodes[0].kind));
    assert.equal(topology.nodes.filter((n) => n.kind === 'gateway').length, 0);

    const tailnet = JSON.parse((await request(port, 'GET', '/api/tailnet')).body);
    const names = tailnet.devices.map((d) => d.name);
    assert.ok(names.includes('Atlas Core'));
    assert.ok(names.includes('Cipher Node'));
    assert.ok(names.includes('harbor-monitor-01'));
    assert.ok(names.includes('ledger-relay-01'));
    assert.ok(!names.includes('Morpheus'));
    assert.ok(!names.includes('Neo'));
    assert.ok(!/nijemtech/i.test(JSON.stringify(tailnet)));
    for (const d of tailnet.devices) {
      assert.ok(['direct', 'relay', 'offline'].includes(d.connectionType));
    }
    assert.ok(overview.sites.data.length >= 22);
    assert.ok(overview.topology.nodes.some((n) => n.kind === 'wan' || n.id === 'wan-hub'));
    assert.ok(!overview.topology.links.some((l) => {
      const a = String(l.from || l.source || '');
      const b = String(l.to || l.target || '');
      return l.kind === 'tailnet' && (a.startsWith('site:') || b.startsWith('site:') || a.startsWith('gw:') || b.startsWith('gw:'));
    }));

    const traffic = JSON.parse((await request(port, 'GET', '/api/traffic')).body);
    assert.ok(traffic.sites[0].series.length > 0);
    assert.ok(typeof traffic.sites[0].series[0].tx === 'number');

    const agents = JSON.parse((await request(port, 'GET', '/api/agents')).body);
    assert.ok(agents.items.length >= 1);
    assert.ok(agents.items.some((a) => (a.lastRunAt || a.lastRun) && (Array.isArray(a.history) || Array.isArray(a.recentRuns))));
    assert.ok(agents.items.some((a) => a.status === 'failed' && a.failureReason));

    const activity = JSON.parse((await request(port, 'GET', '/api/activity')).body);
    assert.ok(activity.events.length >= 1);

    const models = JSON.parse((await request(port, 'GET', '/api/lmstudio/models')).body);
    assert.equal(models.configured, false);

    const sites = JSON.parse((await request(port, 'GET', '/api/sites')).body);
    assert.ok(sites.sites && sites.hosts && sites.runtime);

    const devices = JSON.parse((await request(port, 'GET', '/api/devices')).body);
    assert.ok(devices.devices && devices.runtime);

    const protect = JSON.parse((await request(port, 'GET', '/api/protect')).body);
    assert.ok(Array.isArray(protect.cameras));

    const access = JSON.parse((await request(port, 'GET', '/api/access')).body);
    assert.ok(access.access && access.runtime);
  });

  it('serves the static console', async () => {
    const home = await request(port, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.body, /UniFi Command Console/);
    const css = await request(port, 'GET', '/assets/app.css');
    assert.equal(css.status, 200);
    const head = await request(port, 'HEAD', '/index.html');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
  });

  it('returns 405 for PUT and other write methods', async () => {
    const put = await request(port, 'PUT', '/api/overview');
    assert.equal(put.status, 405);
    const json = JSON.parse(put.body);
    assert.match(json.error, /read-only/i);
    const del = await request(port, 'DELETE', '/api/sites');
    assert.equal(del.status, 405);
  });

  it('disables LM Studio speedtest in demo mode', async () => {
    const res = await request(port, 'POST', '/api/lmstudio/speedtest', { 'Content-Type': 'application/json' }, JSON.stringify({ model: 'demo' }));
    assert.equal(res.status, 200);
    const json = JSON.parse(res.body);
    assert.equal(json.available, false);
    assert.equal(res.headers['x-demo-mode'], 'true');
  });
});
