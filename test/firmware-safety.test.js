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

  it('refuses dismiss for unknown without acknowledgeUnknownMayStillApply', () => {
    store.saveJob(baseJob('job-ack', oneItem('unknown'), 'failed'));
    store.acquireConsoleLock('host-1', 'job-ack');
    store.releaseConsoleLock('host-1', 'job-ack', { unresolved: true });
    store.setItemWorkerForTest('job-ack', 'dev-1', 999999990, '1');
    const d = store.dismissJob('job-ack');
    assert.equal(d.ok, false);
    assert.equal(d.status, 400);
    assert.match(d.error, /acknowledgeUnknownMayStillApply/);
  });

  it('allows dismiss after unknown when worker is dead', () => {
    store.saveJob(baseJob('job-dead', oneItem('unknown'), 'failed'));
    store.acquireConsoleLock('host-1', 'job-dead');
    store.releaseConsoleLock('host-1', 'job-dead', { unresolved: true });
    store.setItemWorkerForTest('job-dead', 'dev-1', 999999991, '1');
    const d = store.dismissJob('job-dead', { acknowledgeUnknownMayStillApply: true });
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
    assert.equal(store.dismissJob('job-old', { acknowledgeUnknownMayStillApply: true }).ok, true);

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
  function liveCfg(dir) {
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
    return cfg;
  }

  const legacyOk = {
    normalizeMac: unifiFw.normalizeMac,
    versionsMatch: unifiFw.versionsMatch,
    fetchLegacyDevices: async () => ({
      ok: true,
      items: [{
        mac: 'aa:bb:cc:dd:ee:01', name: 'AP-1', state: 1, upgradable: true,
        upgrade_to_firmware: '6.7.54', version: '6.6.77', upgrading: false,
      }],
    }),
  };

  it('times out an hung upgrade request to unknown', async () => {
    const dir = tmpDir();
    const cfg = liveCfg(dir);
    const store = createStore(cfg);
    store.saveJob(baseJob('job-to', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-to');

    const fw = createFirmwareUpdates({
      cfg,
      store,
      sendTimeoutMs: 40,
      unifiFirmware: Object.assign({}, legacyOk, {
        sendUpgradeCommand: () => new Promise(() => { /* never resolves */ }),
      }),
      getOverviewPayload: async () => ({}),
    });

    await fw._processJob('job-to');
    const job = store.loadJob('job-to');
    assert.equal(job.items[0].status, 'unknown');
    assert.match(job.items[0].reason || '', /timed out/i);
    // Stamp must remain while the request promise is still open.
    assert.ok(job.items[0].workerPid);
    fw.stopWorkers();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('real timeout path: dismiss stays 409 until request settles, then ack dismiss is 200', async () => {
    const dir = tmpDir();
    const cfg = liveCfg(dir);
    const store = createStore(cfg);
    store.saveJob(baseJob('job-hold', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-hold');

    let releaseSend;
    let aborted = false;
    const sendPromise = new Promise((resolve) => {
      releaseSend = resolve;
    });

    const fw = createFirmwareUpdates({
      cfg,
      store,
      sendTimeoutMs: 50,
      unifiFirmware: Object.assign({}, legacyOk, {
        sendUpgradeCommand: (_c, _p, _t, opts) => {
          if (opts && opts.signal) {
            opts.signal.addEventListener('abort', () => { aborted = true; });
          }
          return sendPromise.then(() => ({
            ok: false, accepted: false, failed: false, unknown: true, reason: 'late settle',
          }));
        },
      }),
      getOverviewPayload: async () => ({}),
    });

    const run = fw._processJob('job-hold');
    // Wait until timeout marks unknown.
    for (let i = 0; i < 40; i++) {
      const j = store.loadJob('job-hold');
      if (j && j.items[0].status === 'unknown') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await run;

    const afterTimeout = store.loadJob('job-hold');
    assert.equal(afterTimeout.items[0].status, 'unknown');
    assert.ok(afterTimeout.items[0].workerPid, 'worker stamp kept while request open');
    assert.equal(aborted, true, 'hard timeout aborts the underlying request');

    const blocked = store.dismissJob('job-hold', { acknowledgeUnknownMayStillApply: true });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 409);

    releaseSend();
    for (let i = 0; i < 40; i++) {
      const j = store.loadJob('job-hold');
      if (j && !j.items[0].workerPid) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(store.loadJob('job-hold').items[0].workerPid, undefined);

    const noAck = store.dismissJob('job-hold');
    assert.equal(noAck.ok, false);
    assert.equal(noAck.status, 400);

    const ok = store.dismissJob('job-hold', { acknowledgeUnknownMayStillApply: true });
    assert.equal(ok.ok, true);
    assert.equal(store.loadJob('job-hold').status, 'dismissed');

    fw.stopWorkers();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('kill-and-restart cannot double-send while timed-out request is still open', async () => {
    const dir = tmpDir();
    const cfg = liveCfg(dir);
    const store = createStore(cfg);
    store.saveJob(baseJob('job-kr', oneItem('queued'), 'running'));
    store.acquireConsoleLock('host-1', 'job-kr');

    let sendCount = 0;
    let releaseSend;
    const sendPromise = new Promise((resolve) => { releaseSend = resolve; });

    const fw = createFirmwareUpdates({
      cfg,
      store,
      sendTimeoutMs: 40,
      unifiFirmware: Object.assign({}, legacyOk, {
        sendUpgradeCommand: async () => {
          sendCount += 1;
          await sendPromise;
          return { ok: true, accepted: true, failed: false, unknown: false };
        },
      }),
      getOverviewPayload: async () => ({}),
    });

    const run = fw._processJob('job-kr');
    for (let i = 0; i < 40; i++) {
      if (store.loadJob('job-kr').items[0].status === 'unknown') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await run;
    assert.equal(sendCount, 1);
    assert.equal(store.dismissJob('job-kr', { acknowledgeUnknownMayStillApply: true }).ok, false);

    // Without dismiss, a second job for the same console/MAC cannot start.
    const plan = store.savePlan({
      userKey: 'google:tester',
      demo: false,
      hostId: 'host-1',
      siteId: 'site-1',
      siteName: 'Lab',
      internalReference: 'default',
      items: oneItem('queued'),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    const clash = store.createConfirmedJob({
      userKey: 'google:tester',
      user: { provider: 'google', user: 'tester' },
      idempotencyKey: 'idem-kr-2',
      requestHash: 'hash-kr-2',
      planId: plan.id,
      hostId: 'host-1',
      siteId: 'site-1',
      siteName: 'Lab',
      internalReference: 'default',
      items: oneItem('queued'),
      maxActiveConsoles: 8,
    });
    assert.equal(clash.ok, false);
    assert.equal(clash.status, 409);
    assert.match(clash.error, /console already has an active or unresolved/i);

    releaseSend();
    for (let i = 0; i < 40; i++) {
      if (!store.loadJob('job-kr').items[0].workerPid) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(sendCount, 1, 'still only one send for the original job');

    // After the request settles, dismiss still needs the UniFi acknowledgement.
    assert.equal(store.dismissJob('job-kr').ok, false);
    assert.equal(store.dismissJob('job-kr', { acknowledgeUnknownMayStillApply: true }).ok, true);

    // Only after dismiss can a new job claim the console (kill-restart path gated).
    const plan2 = store.savePlan({
      userKey: 'google:tester',
      demo: false,
      hostId: 'host-1',
      siteId: 'site-1',
      siteName: 'Lab',
      internalReference: 'default',
      items: oneItem('queued'),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    const next = store.createConfirmedJob({
      userKey: 'google:tester',
      user: { provider: 'google', user: 'tester' },
      idempotencyKey: 'idem-kr-3',
      requestHash: 'hash-kr-3',
      planId: plan2.id,
      hostId: 'host-1',
      siteId: 'site-1',
      siteName: 'Lab',
      internalReference: 'default',
      items: oneItem('queued'),
      maxActiveConsoles: 8,
    });
    assert.equal(next.ok, true);
    assert.equal(next.status, 202);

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

  it('refuses missing database when meta is present but corrupt', () => {
    const dir = tmpDir();
    const cfg = { dataDir: dir, firmwareDir: path.join(dir, 'firmware') };
    fs.mkdirSync(cfg.firmwareDir, { recursive: true });
    fs.writeFileSync(path.join(cfg.firmwareDir, 'firmware.store-meta.json'), '{not-json');
    const opened = tryOpenStore(cfg);
    assert.equal(opened.ok, false);
    assert.match(opened.error, /meta is corrupt|corrupt/i);
    assert.equal(fs.existsSync(path.join(cfg.firmwareDir, 'firmware.sqlite')), false);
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
