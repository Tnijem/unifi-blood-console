'use strict';

/**
 * Transactional firmware invariants — separate processes, mocked UniFi.
 * Pause hooks are injected via createStore options only (never production env).
 */
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('../collector/config');
const { createStore } = require('../server/firmware-store');
const { createFirmwareUpdates } = require('../server/firmware-updates');
const { waitReady, release, releaseAll, sleep } = require('./helpers/fw-tx-barrier');

const CHILD = path.join(__dirname, 'helpers', 'fw-tx-child.js');

const STEPS = [
  'before_claim_write',
  'after_claim',
  'before_intent',
  'after_intent',
  'before_network_send',
  'before_result_save',
  'after_result_save',
];

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fw-tx-'));
}

function readSends(dir) {
  const p = path.join(dir, 'sends.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function spawnChild(env) {
  return spawn(process.execPath, [CHILD], {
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

function oneDeviceItems() {
  return [{
    id: 'dev-1', name: 'AP-1', model: 'U6', mac: 'aa:bb:cc:dd:ee:01',
    version: '6.6.77', targetVersion: '6.7.54', type: 'uap', isGateway: false, status: 'queued',
  }];
}

function twoDeviceItems() {
  return oneDeviceItems().concat([{
    id: 'dev-2', name: 'SW-1', model: 'USW', mac: 'aa:bb:cc:dd:ee:02',
    version: '6.9.0', targetVersion: '7.0.1', type: 'usw', isGateway: false, status: 'queued',
  }]);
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

describe('firmware transactional store', () => {
  let dir;
  let store;
  let barrierDir;
  let children;

  beforeEach(() => {
    dir = tmpDir();
    barrierDir = path.join(dir, 'barriers');
    children = [];
    fs.mkdirSync(barrierDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sends.jsonl'), '');
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_DATA_DIR: dir,
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
    });
    cfg.firmwareDir = path.join(dir, 'firmware');
    // Parent control-plane store: no pause hooks (Stop must not block on barriers).
    store = createStore(cfg);
  });

  afterEach(() => {
    (children || []).forEach((c) => {
      try { c.kill('SIGKILL'); } catch (_) {}
    });
    children = [];
    try { store.releaseProcessLock(); } catch (_) {}
    try { store.close(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  function track(child) {
    children.push(child);
    return child;
  }

  it('stop between intent commit and network never reports stopped then allows send', async () => {
    store.saveJob(baseJob('job-stop-after-intent', oneDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-stop-after-intent');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-stop-after-intent',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    }));

    for (const step of ['before_claim_write', 'after_claim', 'before_intent', 'after_intent']) {
      await waitReady(barrierDir, step, 'job-stop-after-intent', 'dev-1', 1);
      release(barrierDir, step, 'job-stop-after-intent', 'dev-1');
    }
    await waitReady(barrierDir, 'before_network_send', 'job-stop-after-intent', 'dev-1', 1);

    // Intent is committed (sending). Stop must return stopping, not stopped.
    const stop = store.stopJob('job-stop-after-intent', 'Stopped by user');
    assert.equal(stop.status, 'stopping');
    assert.equal(stop.stopped, false);
    assert.equal(store.loadJob('job-stop-after-intent').items[0].status, 'sending');

    release(barrierDir, 'before_network_send', 'job-stop-after-intent', 'dev-1');
    releaseAll(barrierDir, ['before_result_save', 'after_result_save'], 'job-stop-after-intent', 'dev-1');
    await waitExit(child);

    const sends = readSends(dir);
    assert.equal(sends.length, 1, 'intent already committed — one send is allowed');
    const job = store.loadJob('job-stop-after-intent');
    assert.notEqual(job.status, 'running');
    assert.ok(['stopping', 'stopped', 'succeeded', 'failed'].includes(job.status));
  });

  it('stop while preparing (before intent) returns stopped and blocks send', async () => {
    store.saveJob(baseJob('job-stop-prep', twoDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-stop-prep');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-stop-prep',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    }));

    await waitReady(barrierDir, 'before_claim_write', 'job-stop-prep', 'dev-1', 1);
    release(barrierDir, 'before_claim_write', 'job-stop-prep', 'dev-1');
    await waitReady(barrierDir, 'after_claim', 'job-stop-prep', 'dev-1', 1);

    const stop = store.stopJob('job-stop-prep', 'Stopped by user');
    assert.equal(stop.status, 'stopped');
    assert.equal(stop.job.items[0].status, 'skipped');
    assert.equal(stop.job.items[1].status, 'skipped');

    releaseAll(barrierDir, STEPS, 'job-stop-prep', 'dev-1');
    await waitExit(child);

    assert.equal(readSends(dir).length, 0);
    const job = store.loadJob('job-stop-prep');
    assert.equal(job.status, 'stopped');
    assert.ok(job.items.every((i) => i.status === 'skipped'));
  });

  it('stop before preparing write: worker cannot revive skipped items', async () => {
    store.saveJob(baseJob('job-stop-before-prep', twoDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-stop-before-prep');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-stop-before-prep',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    }));

    await waitReady(barrierDir, 'before_claim_write', 'job-stop-before-prep', 'dev-1', 1);
    const stop = store.stopJob('job-stop-before-prep', 'Stopped by user');
    assert.equal(stop.status, 'stopped');

    releaseAll(barrierDir, STEPS, 'job-stop-before-prep', 'dev-1');
    await waitExit(child);

    assert.equal(readSends(dir).length, 0);
    const job = store.loadJob('job-stop-before-prep');
    assert.equal(job.status, 'stopped');
    assert.ok(job.items.every((i) => i.status === 'skipped'));
    // Second stop stays stopped; items remain skipped.
    const again = store.stopJob('job-stop-before-prep', 'Stopped by user');
    assert.equal(again.status, 'stopped');
    assert.ok(again.job.items.every((i) => i.status === 'skipped'));
  });

  it('result save after stop cannot revive sibling devices', async () => {
    store.saveJob(baseJob('job-stop-result', twoDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-stop-result');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-stop-result',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    }));

    for (const step of ['before_claim_write', 'after_claim', 'before_intent', 'after_intent', 'before_network_send']) {
      await waitReady(barrierDir, step, 'job-stop-result', 'dev-1', 1);
      release(barrierDir, step, 'job-stop-result', 'dev-1');
    }
    await waitReady(barrierDir, 'before_result_save', 'job-stop-result', 'dev-1', 1);

    const stop = store.stopJob('job-stop-result', 'Stopped by user');
    assert.equal(stop.status, 'stopping');
    assert.equal(stop.job.items[1].status, 'skipped');

    release(barrierDir, 'before_result_save', 'job-stop-result', 'dev-1');
    release(barrierDir, 'after_result_save', 'job-stop-result', 'dev-1');
    await waitExit(child);

    const job = store.loadJob('job-stop-result');
    assert.equal(job.items[1].status, 'skipped');
    assert.notEqual(job.status, 'running');
  });

  it('kill while preparing (after claim, before intent) requeues with no send', async () => {
    store.saveJob(baseJob('job-kill-while-prep', oneDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-kill-while-prep');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-kill-while-prep',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    }));
    await waitReady(barrierDir, 'before_claim_write', 'job-kill-while-prep', 'dev-1', 1);
    release(barrierDir, 'before_claim_write', 'job-kill-while-prep', 'dev-1');
    await waitReady(barrierDir, 'after_claim', 'job-kill-while-prep', 'dev-1', 1);
    assert.equal(store.loadJob('job-kill-while-prep').items[0].status, 'preparing');
    child.kill('SIGKILL');
    await waitExit(child).catch(() => {});

    for (let i = 0; i < 2; i++) {
      const rec = track(spawnChild({
        FW_TEST_DATA_DIR: dir,
        FW_TEST_JOB_ID: 'job-kill-while-prep',
        FW_TEST_MODE: 'recover',
      }));
      await waitExit(rec);
    }
    const job = store.loadJob('job-kill-while-prep');
    assert.equal(job.items[0].status, 'queued');
    assert.equal(readSends(dir).length, 0);
    assert.ok(['queued', 'running'].includes(job.status));
  });

  it('kill before preparing write recovers by requeue; no permanent lock orphan', async () => {
    store.saveJob(baseJob('job-kill-prep', oneDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-kill-prep');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-kill-prep',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    }));
    await waitReady(barrierDir, 'before_claim_write', 'job-kill-prep', 'dev-1', 1);
    child.kill('SIGKILL');
    await waitExit(child).catch(() => {});

    // Two recovery passes (recover-only — must not auto-send).
    for (let i = 0; i < 2; i++) {
      const rec = track(spawnChild({
        FW_TEST_DATA_DIR: dir,
        FW_TEST_JOB_ID: 'job-kill-prep',
        FW_TEST_MODE: 'recover',
      }));
      await waitExit(rec);
    }
    const job = store.loadJob('job-kill-prep');
    assert.ok(['queued', 'running'].includes(job.status) || job.items[0].status === 'queued');
    assert.equal(job.items[0].status, 'queued');
    assert.equal(readSends(dir).length, 0);
  });

  it('kill after intent: unknown, no auto-continue, unresolved until dismiss', async () => {
    store.saveJob(baseJob('job-kill-intent', twoDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-kill-intent');

    const child = track(spawnChild({
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-kill-intent',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
      FW_TEST_SEND_DELAY_MS: '60000',
    }));
    for (const step of ['before_claim_write', 'after_claim', 'before_intent', 'after_intent']) {
      await waitReady(barrierDir, step, 'job-kill-intent', 'dev-1', 1);
      release(barrierDir, step, 'job-kill-intent', 'dev-1');
    }
    await waitReady(barrierDir, 'before_network_send', 'job-kill-intent', 'dev-1', 1);
    release(barrierDir, 'before_network_send', 'job-kill-intent', 'dev-1');
    sleep(50);
    child.kill('SIGKILL');
    await waitExit(child).catch(() => {});

    for (let i = 0; i < 2; i++) {
      const rec = track(spawnChild({
        FW_TEST_DATA_DIR: dir,
        FW_TEST_JOB_ID: 'job-kill-intent',
        FW_TEST_MODE: 'recover',
      }));
      await waitExit(rec);
    }
    const job = store.loadJob('job-kill-intent');
    assert.equal(job.items[0].status, 'unknown');
    assert.equal(job.items[1].status, 'skipped');
    assert.ok(readSends(dir).length <= 1);
    const locks = store.getLocks();
    assert.equal(!!(locks.consoles['host-1'] && locks.consoles['host-1'].unresolved), true);
  });

  it('two workers: at most one send per device', async () => {
    store.saveJob(baseJob('job-two-workers', oneDeviceItems()));
    store.acquireConsoleLock('host-1', 'job-two-workers');
    const env = {
      FW_TEST_DATA_DIR: dir,
      FW_TEST_JOB_ID: 'job-two-workers',
      FW_TEST_BARRIER_DIR: barrierDir,
      FW_TEST_MODE: 'process',
    };
    const a = track(spawnChild(env));
    const b = track(spawnChild(env));
    await waitReady(barrierDir, 'before_claim_write', 'job-two-workers', 'dev-1', 2);
    releaseAll(barrierDir, STEPS, 'job-two-workers', 'dev-1');
    await Promise.all([waitExit(a), waitExit(b)]);
    assert.equal(readSends(dir).length, 1);
  });

  it('simultaneous confirmations: at most one active job per console over 200 rounds', async () => {
    let bothAccepted = 0;
    let conflicts = 0;
    for (let round = 0; round < 200; round++) {
      const roundDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-conf-'));
      const cfg = loadConfig({
        UNIFI_DEMO_MODE: '0',
        UNIFI_DATA_DIR: roundDir,
        NOC_FIRMWARE_UPDATES_ENABLED: '1',
      });
      cfg.firmwareDir = path.join(roundDir, 'firmware');
      const s = createStore(cfg);
      const planId = 'plan-' + round;
      s.savePlan({
        id: planId,
        userKey: 'google:tester',
        demo: false,
        siteId: 'site-1',
        siteName: 'Lab',
        hostId: 'host-1',
        internalReference: 'default',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        eligible: oneDeviceItems().map((i) => Object.assign({}, i, { status: undefined })),
        excluded: [],
      });
      s.close();

      const envBase = {
        FW_TEST_DATA_DIR: roundDir,
        FW_TEST_MODE: 'confirm',
        FW_TEST_PLAN_ID: planId,
      };
      const a = spawnChild(Object.assign({}, envBase, { FW_TEST_IDEM: 'idem-a-' + round }));
      const b = spawnChild(Object.assign({}, envBase, { FW_TEST_IDEM: 'idem-b-' + round }));
      await Promise.all([waitExit(a, 10000), waitExit(b, 10000)]);

      const results = fs.readdirSync(roundDir).filter((n) => n.startsWith('child-'))
        .map((n) => JSON.parse(fs.readFileSync(path.join(roundDir, n), 'utf8')));
      const oks = results.filter((r) => r.created && r.created.ok && r.created.status === 202);
      const fails = results.filter((r) => r.created && !r.created.ok);
      if (oks.length === 2) bothAccepted += 1;
      if (oks.length === 1 && fails.length === 1) conflicts += 1;

      // Active jobs for console ≤ 1
      const s2 = createStore(cfg);
      const active = s2.listJobs().filter((j) =>
        ['running', 'queued', 'stopping'].includes(j.status));
      assert.ok(active.length <= 1, 'round ' + round + ' active=' + active.length);
      s2.close();
      fs.rmSync(roundDir, { recursive: true, force: true });
    }
    assert.equal(bothAccepted, 0, 'both confirms must never succeed together; got ' + bothAccepted);
    assert.ok(conflicts >= 180, 'expected most rounds to conflict, got ' + conflicts);
  });

  it('exact enable flag rejects trimmed values', () => {
    const { firmwareEnabledExact } = require('../collector/config');
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: '1' }), true);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: ' 1' }), false);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: '1\n' }), false);
  });

  it('production env cannot enable pause hooks', () => {
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_DATA_DIR: dir,
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
      FW_TEST_BARRIERS: '1',
      NOC_FIRMWARE_TEST_HOOKS: '1',
    });
    cfg.firmwareDir = path.join(dir, 'firmware-nopause');
    // createStore without hooks option — pauses must be no-ops even if env is set.
    const s = createStore(cfg);
    s.saveJob(baseJob('job-nopause', oneDeviceItems()));
    const claimed = s.claimItemForSend('job-nopause', 'dev-1', 'tok');
    assert.equal(claimed.ok, true);
    s.close();
  });
});
