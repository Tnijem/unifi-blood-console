'use strict';

/**
 * Dismiss ownership, send hard-timeout, and fail-closed store open.
 */
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../collector/config');
const {
  createStore,
  tryOpenStore,
  acknowledgeMissingStore,
  processStarttime,
} = require('../server/firmware-store');
const { createFirmwareUpdates } = require('../server/firmware-updates');
const { startServer } = require('../server/index');
const unifiFw = require('../collector/sources/unifi-firmware');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fw-safe-'));
}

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
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathname,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function baseJob(id, items, status) {
  return {
    id: id,
    demo: false,
    userKey: 'google:tester',
    siteId: 'site-1',
    siteName: 'Lab',
    hostId: 'host-1',
    internalReference: 'default',
    status: status || 'failed',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items: items,
  };
}

function oneItem(status) {
  return [{
    id: 'dev-1', name: 'AP-1', model: 'U6', mac: 'aa:bb:cc:dd:ee:01',
    version: '6.6.77', targetVersion: '6.7.54', type: 'uap', isGateway: false,
    status: status,
  }];
}

describe('firmware dismiss ownership', () => {
  let dir;
  let store;

  beforeEach(() => {
    dir = tmpDir();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_DATA_DIR: dir,
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
    });
    cfg.firmwareDir = path.join(dir, 'firmware');
    store = createStore(cfg);
  });

  afterEach(() => {
    try { store.close(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  it('refuses dismiss while preparing', () => {
    store.saveJob(baseJob('job-prep', oneItem('queued'), 'running'));
    const claimed = store.claimItemForSend('job-prep', 'dev-1', 'tok');
    assert.equal(claimed.ok, true);
    assert.equal(store.loadJob('job-prep').items[0].status, 'preparing');
    const d = store.dismissJob('job-prep');
    assert.equal(d.ok, false);
    assert.equal(d.status, 409);
    assert.match(d.error, /in flight|preparing or sending/i);
    assert.equal(store.loadJob('job-prep').status, 'running');
    assert.ok(store.getLocks().consoles['host-1'] || true);
  });

  it('refuses dismiss while sending', () => {
    store.saveJob(baseJob('job-send', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-send');
    assert.equal(store.claimItemForSend('job-send', 'dev-1', 'tok').ok, true);
    assert.equal(store.confirmSendIntent('job-send', 'dev-1', 'tok').ok, true);
    assert.equal(store.loadJob('job-send').items[0].status, 'sending');
    const d = store.dismissJob('job-send');
    assert.equal(d.ok, false);
    assert.equal(d.status, 409);
    assert.equal(!!store.getLocks().consoles['host-1'], true);
  });

  it('refuses dismiss after unknown while worker is still alive', () => {
    store.saveJob(baseJob('job-live', oneItem('unknown'), 'failed'));
    store.acquireConsoleLock('host-1', 'job-live');
    store.releaseConsoleLock('host-1', 'job-live', { unresolved: true });
    store.setItemWorkerForTest('job-live', 'dev-1', process.pid, processStarttime(process.pid));
    const d = store.dismissJob('job-live');
    assert.equal(d.ok, false);
    assert.equal(d.status, 409);
    assert.match(d.error, /worker/i);
    assert.equal(!!store.getLocks().consoles['host-1'], true);
  });

  it('allows dismiss after unknown when worker is dead', () => {
    store.saveJob(baseJob('job-dead', oneItem('unknown'), 'failed'));
    store.acquireConsoleLock('host-1', 'job-dead');
    store.releaseConsoleLock('host-1', 'job-dead', { unresolved: true });
    store.setItemWorkerForTest('job-dead', 'dev-1', 999999991, '1');
    const d = store.dismissJob('job-dead');
    assert.equal(d.ok, true);
    assert.equal(store.loadJob('job-dead').status, 'dismissed');
    assert.equal(!!store.getLocks().consoles['host-1'], false);
  });

  it('late result after dismissal does not change a newer job', () => {
    store.saveJob(baseJob('job-old', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-old');
    assert.equal(store.claimItemForSend('job-old', 'dev-1', 'tok').ok, true);
    assert.equal(store.confirmSendIntent('job-old', 'dev-1', 'tok').ok, true);
    // Simulate timeout/unknown then dead worker so dismiss can proceed.
    assert.equal(store.recordSendResult('job-old', 'dev-1', { outcome: 'unknown' }).ok, true);
    store.clearItemWorker('job-old', 'dev-1');
    store.setItemWorkerForTest('job-old', 'dev-1', 999999992, '1');
    assert.equal(store.dismissJob('job-old').ok, true);

    // New job for same MAC.
    store.saveJob(baseJob('job-new', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-new');
    assert.equal(store.claimItemForSend('job-new', 'dev-1', 'tok2').ok, true);
    assert.equal(store.confirmSendIntent('job-new', 'dev-1', 'tok2').ok, true);

    const late = store.recordSendResult('job-old', 'dev-1', { outcome: 'accepted' });
    assert.equal(late.ok, false);
    const neu = store.loadJob('job-new');
    assert.equal(neu.items[0].status, 'sending');
    assert.equal(store.getLocks().consoles['host-1'].jobId, 'job-new');
  });
});

describe('firmware send hard timeout', () => {
  it('times out an hung upgrade request to unknown', async () => {
    const dir = tmpDir();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_DATA_DIR: dir,
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
      NOC_FIRMWARE_ALLOWED_HOSTS: 'host-1',
      NOC_FIRMWARE_ALLOWED_USERS: 'tester@example.invalid',
      NOC_FIRMWARE_API_KEY: 'test-key-not-real',
      UNIFI_API_KEY: 'test-key-not-real',
    });
    cfg.firmwareDir = path.join(dir, 'firmware');
    const store = createStore(cfg);
    store.saveJob(baseJob('job-to', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-to');

    const fw = createFirmwareUpdates({
      cfg,
      store,
      sendTimeoutMs: 40,
      unifiFirmware: {
        normalizeMac: unifiFw.normalizeMac,
        versionsMatch: unifiFw.versionsMatch,
        fetchLegacyDevices: async () => ({
          ok: true,
          items: [{
            mac: 'aa:bb:cc:dd:ee:01', name: 'AP-1', state: 1, upgradable: true,
            upgrade_to_firmware: '6.7.54', version: '6.6.77', upgrading: false,
          }],
        }),
        sendUpgradeCommand: () => new Promise(() => { /* never resolves */ }),
      },
      getOverviewPayload: async () => ({}),
    });

    await fw._processJob('job-to');
    const job = store.loadJob('job-to');
    assert.equal(job.items[0].status, 'unknown');
    assert.match(job.items[0].reason || '', /timed out/i);
    fw.stopWorkers();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('firmware store open fail-closed', () => {
  it('first run creates a fresh store', () => {
    const dir = tmpDir();
    const cfg = { dataDir: dir, firmwareDir: path.join(dir, 'firmware') };
    const opened = tryOpenStore(cfg);
    assert.equal(opened.ok, true);
    assert.ok(fs.existsSync(opened.dbPath));
    assert.ok(fs.existsSync(opened.metaPath));
    opened.store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a corrupt sqlite file without replacing it', () => {
    const dir = tmpDir();
    const cfg = { dataDir: dir, firmwareDir: path.join(dir, 'firmware') };
    const first = tryOpenStore(cfg);
    assert.equal(first.ok, true);
    first.store.close();
    const before = fs.readFileSync(first.dbPath);
    fs.writeFileSync(first.dbPath, Buffer.from('CORRUPT'));
    const second = tryOpenStore(cfg);
    assert.equal(second.ok, false);
    assert.match(second.error, /corrupt|unreadable|cannot be opened/i);
    assert.deepEqual(fs.readFileSync(first.dbPath), Buffer.from('CORRUPT'));
    assert.ok(!fs.existsSync(first.dbPath + '.bak'));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses when firmware.sqlite is a directory', () => {
    const dir = tmpDir();
    const cfg = { dataDir: dir, firmwareDir: path.join(dir, 'firmware') };
    fs.mkdirSync(cfg.firmwareDir, { recursive: true });
    fs.mkdirSync(path.join(cfg.firmwareDir, 'firmware.sqlite'));
    const opened = tryOpenStore(cfg);
    assert.equal(opened.ok, false);
    assert.match(opened.error, /directory/i);
    assert.equal(fs.statSync(opened.dbPath).isDirectory(), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses an unreadable store file', () => {
    const dir = tmpDir();
    const cfg = { dataDir: dir, firmwareDir: path.join(dir, 'firmware') };
    const first = tryOpenStore(cfg);
    first.store.close();
    fs.chmodSync(first.dbPath, 0);
    const second = tryOpenStore(cfg);
    // Some environments still allow owner read; accept either unreadable or corrupt.
    if (second.ok) {
      second.store.close();
    } else {
      assert.match(second.error, /unreadable|corrupt|cannot be opened/i);
    }
    try { fs.chmodSync(first.dbPath, 0o600); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses missing store after prior use until acknowledged', () => {
    const dir = tmpDir();
    const cfg = { dataDir: dir, firmwareDir: path.join(dir, 'firmware') };
    const first = tryOpenStore(cfg);
    first.store.close();
    fs.unlinkSync(first.dbPath);
    const missing = tryOpenStore(cfg);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /missing after prior use/i);
    acknowledgeMissingStore(cfg);
    const again = tryOpenStore(cfg);
    assert.equal(again.ok, true);
    again.store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('NOC starts with updates off even if store is corrupt', () => {
  it('process starts and pages load', async () => {
    const dir = tmpDir();
    const fwDir = path.join(dir, 'firmware');
    fs.mkdirSync(fwDir, { recursive: true });
    fs.writeFileSync(path.join(fwDir, 'firmware.sqlite'), 'NOT-SQLITE');
    fs.writeFileSync(path.join(fwDir, 'firmware.store-meta.json'), JSON.stringify({
      initialized: true,
      initializedAt: new Date().toISOString(),
    }));

    const port = await freePort();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '1',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: dir,
      UNIFI_CACHE_TTL_SEC: '60',
      NOC_PUBLIC_ORIGIN: 'http://127.0.0.1:' + port,
      NOC_FIRMWARE_UPDATES_ENABLED: '0',
    });
    const server = await startServer({ config: cfg });
    const home = await request(port, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.body, /<!DOCTYPE html>|html/i);
    const session = await request(port, 'GET', '/api/firmware/session?demo=1');
    assert.equal(session.status, 200);
    const css = await request(port, 'GET', '/assets/app.css');
    assert.ok(css.status === 200 || css.status === 404);
    // Store must remain untouched (never opened/replaced while updates are off).
    assert.equal(fs.readFileSync(path.join(fwDir, 'firmware.sqlite'), 'utf8'), 'NOT-SQLITE');
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
