'use strict';

/**
 * Regression: exclusive send claim — no double-send, no send after stop.
 * All UniFi calls are mocked; live enable is only for the mock worker path.
 */
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../collector/config');
const { createStore } = require('../server/firmware-store');
const { createFirmwareUpdates } = require('../server/firmware-updates');
const unifiFw = require('../collector/sources/unifi-firmware');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fw-claim-'));
}

describe('firmware exclusive send claim', () => {
  let dir;
  let fw;
  let store;
  let sendCount;
  let sendGate;
  let legacyDevices;

  function releaseGate() {
    if (sendGate && sendGate.resolve) sendGate.resolve();
    sendGate = null;
  }

  before(() => {
    dir = tmpDir();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '0',
      UNIFI_DATA_DIR: dir,
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
      NOC_FIRMWARE_ALLOWED_HOSTS: 'host-1',
      NOC_FIRMWARE_ALLOWED_USERS: 'tester@example.invalid',
      NOC_FIRMWARE_API_KEY: 'test-key-not-real',
      UNIFI_API_KEY: 'test-key-not-real',
    });
    store = createStore(cfg);
    sendCount = 0;
    legacyDevices = [];
    const unifiFirmware = {
      normalizeMac: unifiFw.normalizeMac,
      versionsMatch: unifiFw.versionsMatch,
      fetchLegacyDevices: async () => {
        // Slow recheck so overlapping processJob / stop can interleave.
        await new Promise((r) => setTimeout(r, 40));
        return { ok: true, items: legacyDevices };
      },
      sendUpgradeCommand: async () => {
        sendCount += 1;
        if (sendGate && sendGate.promise) await sendGate.promise;
        return { ok: true, accepted: true, failed: false, unknown: false };
      },
    };
    fw = createFirmwareUpdates({
      cfg,
      store,
      unifiFirmware,
      getOverviewPayload: async () => ({}),
    });
  });

  after(() => {
    releaseGate();
    if (fw) fw.stopWorkers();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  beforeEach(() => {
    sendCount = 0;
    releaseGate();
    legacyDevices = [{
      mac: 'aa:bb:cc:dd:ee:01',
      name: 'AP-1',
      state: 1,
      upgradable: true,
      upgrade_to_firmware: '6.7.54',
      version: '6.6.77',
      upgrading: false,
    }];
  });

  function saveQueuedJob(id) {
    const job = {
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
      items: [{
        id: 'dev-1',
        name: 'AP-1',
        model: 'U6',
        mac: 'aa:bb:cc:dd:ee:01',
        version: '6.6.77',
        targetVersion: '6.7.54',
        type: 'uap',
        isGateway: false,
        status: 'queued',
      }],
    };
    store.saveJob(job);
    return job;
  }

  it('overlapping processJob calls send the upgrade at most once', async () => {
    saveQueuedJob('job-race-1');
    await Promise.all([
      fw._processJob('job-race-1'),
      fw._processJob('job-race-1'),
      fw._processJob('job-race-1'),
    ]);
    assert.equal(sendCount, 1);
    const after = store.loadJob('job-race-1');
    assert.equal(after.items[0].status, 'accepted');
  });

  it('stop during pre-send recheck prevents the upgrade request', async () => {
    saveQueuedJob('job-stop-1');
    const running = fw._processJob('job-stop-1');
    await new Promise((r) => setTimeout(r, 10));
    const job = store.loadJob('job-stop-1');
    assert.ok(job);
    // Simulate handlePostStop while recheck is in flight.
    (job.items || []).forEach((it) => {
      if (it.status === 'queued' || it.status === 'preparing') {
        it.status = 'skipped';
        it.reason = 'Stopped by user';
        delete it.claimToken;
      }
    });
    job.status = 'stopped';
    job.updatedAt = new Date().toISOString();
    store.saveJob(job);
    await running;
    assert.equal(sendCount, 0);
    const after = store.loadJob('job-stop-1');
    assert.equal(after.status, 'stopped');
    assert.notEqual(after.items[0].status, 'sending');
    assert.notEqual(after.items[0].status, 'accepted');
  });

  it('claimItemForSend is exclusive for the same queued item', () => {
    saveQueuedJob('job-claim-1');
    const a = store.claimItemForSend('job-claim-1', 'dev-1', 'token-a');
    const b = store.claimItemForSend('job-claim-1', 'dev-1', 'token-b');
    assert.equal(a.ok, true);
    assert.equal(b.ok, false);
    const intent = store.confirmSendIntent('job-claim-1', 'dev-1', 'token-a');
    assert.equal(intent.ok, true);
    assert.equal(intent.item.status, 'sending');
    assert.ok(intent.item.sendIntentAt);
    const stolen = store.confirmSendIntent('job-claim-1', 'dev-1', 'token-b');
    assert.equal(stolen.ok, false);
  });

  it('restart recovery marks sending as unknown and never resends', async () => {
    saveQueuedJob('job-restart-1');
    const claimed = store.claimItemForSend('job-restart-1', 'dev-1', 'tok');
    assert.equal(claimed.ok, true);
    store.confirmSendIntent('job-restart-1', 'dev-1', 'tok');
    // Simulate worker restart path
    const job = store.loadJob('job-restart-1');
    (job.items || []).forEach((it) => {
      if (it.status === 'sending') {
        it.status = 'unknown';
        it.reason = 'Interrupted while sending — check UniFi; do not resend automatically';
      }
    });
    store.saveJob(job);
    sendCount = 0;
    await fw._processJob('job-restart-1');
    assert.equal(sendCount, 0);
    assert.equal(store.loadJob('job-restart-1').items[0].status, 'unknown');
  });
});
