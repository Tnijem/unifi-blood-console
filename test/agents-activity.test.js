'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { readAgents, normalizeItem, STATUSES } = require('../collector/sources/agents');
const { startServer } = require('../server/index');
const { loadConfig } = require('../collector/config');

const FIXTURE = path.join(__dirname, 'fixtures', 'agents-activity-26.json');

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

function request(port, method, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(body); } catch { json = null; }
        resolve({ status: res.statusCode, json, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('agents activity ingest', () => {
  it('accepts unknown status and activity fields', () => {
    assert.ok(STATUSES.has('unknown'));
    const item = normalizeItem({
      id: 'b1',
      name: 'Bot',
      title: 'Hello',
      status: 'unknown',
      statusBasis: 'activity',
      lastRunAt: '2026-01-01T00:00:00.000Z',
    }, 0);
    assert.equal(item.status, 'unknown');
    assert.equal(item.statusBasis, 'activity');
    assert.equal(item.title, 'Hello');
    assert.equal(item.lastRunAt, '2026-01-01T00:00:00.000Z');
  });

  it('reads 26-bot fixture with long name and empty fields', () => {
    const feed = readAgents(FIXTURE);
    assert.equal(feed.available, true);
    assert.equal(feed.source, 'grok-bots-local');
    assert.equal(feed.staleAfterSec, 720);
    assert.equal(feed.items.length, 26);
    assert.ok(feed.items.some((i) => i.name.length > 70));
    const bare = feed.items.find((i) => i.id === 'bot-25');
    assert.ok(bare);
    assert.equal(bare.title, '');
    assert.equal(bare.lastRunAt, null);
  });

  it('missing file and invalid JSON fail closed', () => {
    const missing = readAgents(path.join(os.tmpdir(), 'no-such-agents-' + Date.now() + '.json'));
    assert.equal(missing.available, false);
    assert.ok(missing.reason);

    const badPath = path.join(os.tmpdir(), 'bad-agents-' + Date.now() + '.json');
    fs.writeFileSync(badPath, '{not json');
    const bad = readAgents(badPath);
    assert.equal(bad.available, false);
    assert.match(bad.reason, /not valid JSON/);
    fs.unlinkSync(badPath);
  });
});

describe('agents API live file read', () => {
  let server;
  let port;
  let dataDir;
  let ingestPath;

  before(async () => {
    port = await freePort();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-api-'));
    ingestPath = path.join(dataDir, 'agents.json');
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    fixture.updatedAt = new Date().toISOString();
    fs.writeFileSync(ingestPath, JSON.stringify(fixture, null, 2));
    const snapDir = path.join(dataDir, 'snapshots');
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(path.join(snapDir, 'latest.json'), JSON.stringify({
      runtime: { language: 'Node', readOnly: true },
      hosts: { data: [] },
      sites: { data: [] },
      devices: { data: [] },
      protect: {},
      access: {},
      topology: { nodes: [], links: [] },
      tailnet: { configured: false, ok: false, devices: [] },
      traffic: { sites: [], devices: [] },
      agents: { source: 'snapshot', items: [] },
      activity: { events: [] },
      lmstudio: { configured: false },
    }));
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: dataDir,
      UNIFI_CACHE_TTL_SEC: '60',
      AGENTS_INGEST_PATH: ingestPath,
      NOC_PUBLIC_ORIGIN: 'http://127.0.0.1:' + port,
    });
    server = await startServer({ config: cfg });
  });

  after(async () => {
    if (server) {
      if (server.state && server.state.firmware) {
        try { server.state.firmware.stopWorkers(); } catch (_) {}
      }
      await new Promise((r) => server.close(r));
    }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  });

  it('serves live agents file on /api/agents and overview', async () => {
    const agents = await request(port, 'GET', '/api/agents');
    assert.equal(agents.status, 200);
    assert.equal(agents.json.source, 'grok-bots-local');
    assert.equal(agents.json.items.length, 26);
    assert.ok(agents.json.servedAt);
    assert.equal(agents.json.staleAfterSec, 720);

    const overview = await request(port, 'GET', '/api/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.json.agents.items.length, 26);
  });

  it('reflects stale updatedAt without waiting for collector', async () => {
    const fixture = JSON.parse(fs.readFileSync(ingestPath, 'utf8'));
    fixture.updatedAt = new Date(Date.now() - 3600_000).toISOString();
    fs.writeFileSync(ingestPath, JSON.stringify(fixture, null, 2));
    const agents = await request(port, 'GET', '/api/agents');
    assert.equal(agents.status, 200);
    const age = Date.now() - Date.parse(agents.json.updatedAt);
    assert.ok(age > 720_000);
  });
});
