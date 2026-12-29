'use strict';

/**
 * Cross-process firmware send-safety regressions.
 * Spawns real Node children that share one data folder — not in-process mocks alone.
 */
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('../collector/config');
const { createStore } = require('../server/firmware-store');

const CHILD = path.join(__dirname, 'helpers', 'fw-multiprocess-child.js');
const CLAIM_CHILD = path.join(__dirname, 'helpers', 'fw-claim-child.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fw-mp-'));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function readSends(dir) {
  const p = path.join(dir, 'sends.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function spawnChild(env, script) {
  // stdio ignore — piped stdout can fill and deadlock a child under load.
  return spawn(process.execPath, [script || CHILD], {
    env: Object.assign({}, process.env, env),
    stdio: 'ignore',
  });
}

function waitExit(child, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) {}
      reject(new Error('child timeout'));
    }, ms || 20000);
    child.on('exit', (code, signal) => {
      clearTimeout(t);
      resolve({ code, signal });
    });
  });
}

async function waitForReady(barrierDir, step, jobId, itemId, count, ms) {
  const id = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '') + '__' +
    String(itemId).replace(/[^a-zA-Z0-9_-]/g, '');
  const deadline = Date.now() + (ms || 15000);
  while (Date.now() < deadline) {
    let names = [];
    try { names = fs.readdirSync(barrierDir); } catch { names = []; }
    const ready = names.filter((n) => n.startsWith(step + '.' + id + '.') && n.endsWith('.ready'));
    if (ready.length >= count) return ready;
    await sleep(20);
  }
  throw new Error('barrier ready timeout: ' + step);
}

function releaseBarrier(barrierDir, step, jobId, itemId) {
  const id = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '') + '__' +
    String(itemId).replace(/[^a-zA-Z0-9_-]/g, '');
  fs.writeFileSync(path.join(barrierDir, step + '.' + id + '.go'), '1');
}

const CLAIM_STEPS = [
  'after-read-queued',
  'after-claim-file',
  'before-write-preparing',
  'before-send-intent',
  'after-send-marker',
];

function releaseAllLater(barrierDir, jobId, itemId, fromStep) {
  const idx = CLAIM_STEPS.indexOf(fromStep);
  const start = idx < 0 ? 0 : idx;
  for (let i = start; i < CLAIM_STEPS.length; i++) {
    releaseBarrier(barrierDir, CLAIM_STEPS[i], jobId, itemId);
  }
}

function childEnv(dir, jobId, extra) {
  return Object.assign({
    FW_TEST_DATA_DIR: dir,
    FW_TEST_JOB_ID: jobId,
    FW_TEST_BARRIERS: '1',
    FW_TEST_MODE: 'process',
  }, extra || {});
}

function baseJob(id, items) {
  return {
    id: id,
    demo: false,
    userKey: 'google:tester',
    siteId: 'site-1',
    siteName: 'Lab',
    hostId: 'host-1',
    internalReference: 'default',
    status: 'running',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items: items,
  };
}

function oneDeviceItems() {
  return [{
    id: 'dev-1',
    name: 'AP-1',
    model: 'U6',
    mac: 'aa:bb:cc:dd:ee:01',
    version: '6.6.77',
    targetVersion: '6.7.54',
    type: 'uap',
    isGateway: false,
    status: 'queued',
  }];
}

function twoDeviceItems() {
  return oneDeviceItems().concat([{
    id: 'dev-2',
    name: 'SW-1',
    model: 'USW',
    mac: 'aa:bb:cc:dd:ee:02',
    version: '6.9.0',
    targetVersion: '7.0.1',
    type: 'usw',
    isGateway: false,
    status: 'queued',
  }]);
}

describe('firmware cross-process send safety', () => {
  let dir;
  let store;
  let barrierDir;

  beforeEach(() => {
    dir = tmpDir();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_DATA_DIR: dir,
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
    });
    cfg.firmwareTestBarriers = true;
    cfg.firmwareDir = path.join(dir, 'firmware');
    store = createStore(cfg);
    barrierDir = store.barrierDir;
    fs.mkdirSync(barrierDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sends.jsonl'), '');
  });

  afterEach(() => {
    try { store.releaseProcessLock(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  it('two processes after shared queued-read still send at most once', async () => {
    store.saveJob(baseJob('job-race-read', oneDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-race-read');

    const a = spawnChild(childEnv(dir, 'job-race-read'));
    const b = spawnChild(childEnv(dir, 'job-race-read'));

    await waitForReady(barrierDir, 'after-read-queued', 'job-race-read', 'dev-1', 2);
    // Sync point done — release this and every later step so the winner cannot stick.
    releaseAllLater(barrierDir, 'job-race-read', 'dev-1', 'after-read-queued');

    const [ea, eb] = await Promise.all([waitExit(a, 25000), waitExit(b, 25000)]);
    assert.ok(ea.code === 0 || ea.code === 1);
    assert.ok(eb.code === 0 || eb.code === 1);
    const sends = readSends(dir);
    assert.equal(sends.length, 1, 'expected exactly one send, got ' + JSON.stringify(sends));
    const job = store.loadJob('job-race-read');
    assert.ok(['accepted', 'sending', 'updating', 'succeeded'].includes(job.items[0].status));
    assert.equal(store.readItemMarker('job-race-read', 'dev-1').kind, 'send');
  });

  it('two processes racing claim file still produce one send marker', async () => {
    store.saveJob(baseJob('job-race-claim', oneDeviceItems()));
    const env = {
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-race-claim',
      FW_TEST_ITEM_ID: 'dev-1',
      FW_TEST_BARRIERS: '1',
    };
    const a = spawnChild(env, CLAIM_CHILD);
    const b = spawnChild(env, CLAIM_CHILD);
    await waitForReady(barrierDir, 'after-read-queued', 'job-race-claim', 'dev-1', 2);
    releaseAllLater(barrierDir, 'job-race-claim', 'dev-1', 'after-read-queued');
    const [ra, rb] = await Promise.all([waitExit(a, 10000), waitExit(b, 10000)]);
    assert.equal(ra.code, 0, 'child a exit');
    assert.equal(rb.code, 0, 'child b exit');
    const results = fs.readdirSync(dir).filter((n) => n.startsWith('child-') && n.endsWith('.json'))
      .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
    const wins = results.filter((r) => r.claim && r.claim.ok);
    assert.equal(wins.length, 1, 'results=' + JSON.stringify(results));
  });

  it('stop during after-read-queued prevents any send', async () => {
    store.saveJob(baseJob('job-stop-read', oneDeviceItems()));
    const child = spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-stop-read',
      FW_TEST_BARRIERS: '1',
      FW_TEST_MODE: 'process',
    });
    await waitForReady(barrierDir, 'after-read-queued', 'job-stop-read', 'dev-1', 1);
    store.cancelItem('job-stop-read', 'dev-1', 'Stopped by user');
    let job = store.loadJob('job-stop-read');
    job.status = 'stopped';
    store.saveJob(job);
    releaseBarrier(barrierDir, 'after-read-queued', 'job-stop-read', 'dev-1');
    releaseBarrier(barrierDir, 'after-claim-file', 'job-stop-read', 'dev-1');
    releaseBarrier(barrierDir, 'before-write-preparing', 'job-stop-read', 'dev-1');
    releaseBarrier(barrierDir, 'before-send-intent', 'job-stop-read', 'dev-1');
    releaseBarrier(barrierDir, 'after-send-marker', 'job-stop-read', 'dev-1');
    await waitExit(child);
    assert.equal(readSends(dir).length, 0);
    assert.equal(store.readItemMarker('job-stop-read', 'dev-1').kind, 'cancel');
  });

  it('stop during before-send-intent prevents the upgrade request', async () => {
    store.saveJob(baseJob('job-stop-intent', oneDeviceItems()));
    const child = spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-stop-intent',
      FW_TEST_BARRIERS: '1',
      FW_TEST_MODE: 'process',
    });
    // Let claim proceed through preparing.
    for (const step of ['after-read-queued', 'after-claim-file', 'before-write-preparing']) {
      await waitForReady(barrierDir, step, 'job-stop-intent', 'dev-1', 1);
      releaseBarrier(barrierDir, step, 'job-stop-intent', 'dev-1');
    }
    await waitForReady(barrierDir, 'before-send-intent', 'job-stop-intent', 'dev-1', 1);
    store.cancelItem('job-stop-intent', 'dev-1', 'Stopped by user');
    let job = store.loadJob('job-stop-intent');
    job.status = 'stopped';
    store.saveJob(job);
    releaseBarrier(barrierDir, 'before-send-intent', 'job-stop-intent', 'dev-1');
    releaseBarrier(barrierDir, 'after-send-marker', 'job-stop-intent', 'dev-1');
    await waitExit(child);
    assert.equal(readSends(dir).length, 0);
    assert.equal(store.readItemMarker('job-stop-intent', 'dev-1').kind, 'cancel');
  });

  it('kill after send marker then recover marks unknown and does not continue batch', async () => {
    store.saveJob(baseJob('job-kill-marker', twoDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-kill-marker');
    const child = spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-kill-marker',
      FW_TEST_BARRIERS: '1',
      FW_TEST_MODE: 'process',
      FW_TEST_SEND_DELAY_MS: '60000',
    });
    for (const step of ['after-read-queued', 'after-claim-file', 'before-write-preparing', 'before-send-intent']) {
      await waitForReady(barrierDir, step, 'job-kill-marker', 'dev-1', 1);
      releaseBarrier(barrierDir, step, 'job-kill-marker', 'dev-1');
    }
    await waitForReady(barrierDir, 'after-send-marker', 'job-kill-marker', 'dev-1', 1);
    // Marker exists; kill before / during the request.
    releaseBarrier(barrierDir, 'after-send-marker', 'job-kill-marker', 'dev-1');
    await sleep(80);
    child.kill('SIGKILL');
    await waitExit(child).catch(() => {});

    // Simulate crash mid-send: ensure status is sending if child wrote it.
    let job = store.loadJob('job-kill-marker');
    const marker = store.readItemMarker('job-kill-marker', 'dev-1');
    assert.ok(marker && marker.kind === 'send');

    // Recovery via a fresh child.
    const rec = spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-kill-marker',
      FW_TEST_BARRIERS: '0',
      FW_TEST_MODE: 'recover',
    });
    await waitExit(rec);
    job = store.loadJob('job-kill-marker');
    assert.equal(job.items[0].status, 'unknown');
    assert.equal(job.items[1].status, 'skipped');
    // No automatic second-device send after unknown.
    const sends = readSends(dir);
    assert.ok(sends.length <= 1, 'must not continue to device 2 after unknown');
    const locks = store.getLocks();
    assert.equal(!!(locks.consoles['host-1'] && locks.consoles['host-1'].unresolved), true);
  });

  it('preparing item blocks job completion and next-device send', async () => {
    const job = baseJob('job-prep-block', twoDeviceItems());
    job.items[0].status = 'preparing';
    job.items[0].claimToken = 'held-by-a';
    store.saveJob(job);
    store.acquireConsoleLock('host-1', 'job-prep-block');

    const child = spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-prep-block',
      FW_TEST_BARRIERS: '0',
      FW_TEST_MODE: 'process',
    });
    await waitExit(child);
    const after = store.loadJob('job-prep-block');
    assert.equal(after.items[0].status, 'preparing');
    assert.equal(after.items[1].status, 'queued');
    assert.notEqual(after.status, 'succeeded');
    assert.equal(readSends(dir).length, 0);
    assert.ok(store.getLocks().consoles['host-1'], 'console lock must remain');
  });

  it('simultaneous dead worker.lock recovery: exactly one winner', async () => {
    // Plant a stale lock from a dead pid.
    const stalePid = 999999;
    fs.writeFileSync(store.processLockFile, JSON.stringify({
      pid: stalePid,
      starttime: '1',
      token: 'stale-token',
      acquiredAt: new Date().toISOString(),
    }));

    const env = {
      FW_TEST_DATA_DIR: dir,
      FW_TEST_MODE: 'lock-only',
      FW_TEST_HOLD_MS: '300',
      FW_TEST_BARRIERS: '0',
    };
    const a = spawnChild(env);
    const b = spawnChild(env);
    await Promise.all([waitExit(a), waitExit(b)]);
    const results = fs.readdirSync(dir).filter((n) => n.startsWith('child-') && n.endsWith('.json'))
      .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
    const winners = results.filter((r) => r.acquired);
    assert.equal(winners.length, 1, 'exactly one process must take over the lock');
  });

  it('unknown recovery never auto-sends the next device', async () => {
    const job = baseJob('job-unk-next', twoDeviceItems());
    job.items[0].status = 'sending';
    job.items[0].sentAt = new Date().toISOString();
    job.items[0].sendIntentAt = job.items[0].sentAt;
    store.saveJob(job);
    store.createItemMarker('job-unk-next', 'dev-1', 'send', { claimToken: 'x' });
    store.acquireConsoleLock('host-1', 'job-unk-next');

    const rec = spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-unk-next',
      FW_TEST_BARRIERS: '0',
      FW_TEST_MODE: 'recover',
    });
    await waitExit(rec);
    const after = store.loadJob('job-unk-next');
    assert.equal(after.items[0].status, 'unknown');
    assert.equal(after.items[1].status, 'skipped');
    assert.equal(readSends(dir).length, 0);
  });
});
