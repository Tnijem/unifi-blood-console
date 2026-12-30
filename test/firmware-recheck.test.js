'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../collector/config');
const { createStore } = require('../server/firmware-store');
const { createFirmwareUpdates } = require('../server/firmware-updates');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fw-recheck-'));
}

describe('firmware processJob pre-send recheck', () => {
  let dir;
  let fw;
  let store;
  let lastUpgrade = null;
  let legacyDevices = [];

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
    const transport = {
      getJson: async () => ({ ok: true, status: 200, data: { data: legacyDevices }, headers: {} }),
      postJson: async () => ({ ok: true, status: 200, data: { meta: { rc: 'ok' } }, headers: {} }),
    };
    const unifiFirmware = {
      normalizeMac: (m) => String(m || '').toLowerCase().replace(/[^a-f0-9]/g, '').replace(/(.{2})/g, '$1:').replace(/:$/, ''),
      versionsMatch: (a, b) => {
        const dig = (v) => String(v || '').match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
        const aa = dig(a); const bb = dig(b);
        return !!(aa && bb && aa[1] === bb[1]);
      },
      fetchLegacyDevices: async () => ({ ok: true, items: legacyDevices }),
      sendUpgradeCommand: async (_cfg, params) => {
        lastUpgrade = params;
        return { ok: true, accepted: true, failed: false, unknown: false };
      },
    };
    fw = createFirmwareUpdates({
      cfg,
      store,
      transport,
      unifiFirmware,
      getOverviewPayload: async () => ({}),
    });
  });

  after(() => {
    if (fw) fw.stopWorkers();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  function baseJob(overrides) {
    return Object.assign({
      id: 'job-recheck-1',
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
    }, overrides || {});
  }

  it('skips and never sends when the device is offline', async () => {
    lastUpgrade = null;
    legacyDevices = [{
      mac: 'aa:bb:cc:dd:ee:01',
      name: 'AP-1',
      state: 0,
      upgradable: true,
      upgrade_to_firmware: '6.7.54',
      version: '6.6.77',
      upgrading: false,
    }];
    const job = baseJob();
    store.saveJob(job);
    await fw._processJob(job.id);
    const after = store.loadJob(job.id);
    assert.equal(after.items[0].status, 'skipped');
    assert.match(after.items[0].reason || '', /not online/i);
    assert.equal(lastUpgrade, null);
  });

  it('skips when the offered target no longer matches', async () => {
    lastUpgrade = null;
    legacyDevices = [{
      mac: 'aa:bb:cc:dd:ee:01',
      name: 'AP-1',
      state: 1,
      upgradable: true,
      upgrade_to_firmware: '6.8.0',
      version: '6.6.77',
      upgrading: false,
    }];
    const job = baseJob({ id: 'job-recheck-2', items: [Object.assign({}, baseJob().items[0])] });
    store.saveJob(job);
    await fw._processJob(job.id);
    const after = store.loadJob(job.id);
    assert.equal(after.items[0].status, 'skipped');
    assert.match(after.items[0].reason || '', /target version/i);
    assert.equal(lastUpgrade, null);
  });

  it('sends only after a passing recheck', async () => {
    lastUpgrade = null;
    legacyDevices = [{
      mac: 'aa:bb:cc:dd:ee:01',
      name: 'AP-1',
      state: 1,
      upgradable: true,
      upgrade_to_firmware: '6.7.54',
      version: '6.6.77',
      upgrading: false,
    }];
    const job = baseJob({ id: 'job-recheck-3', items: [Object.assign({}, baseJob().items[0])] });
    store.saveJob(job);
    await fw._processJob(job.id);
    const after = store.loadJob(job.id);
    assert.ok(lastUpgrade, 'upgrade command should have been sent');
    assert.equal(lastUpgrade.mac, 'aa:bb:cc:dd:ee:01');
    assert.equal(after.items[0].status, 'accepted');
  });
});

describe('firmware live job create idempotency after plan consume', () => {
  let dir;
  let fw;
  let store;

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
      UNIFI_PUBLIC_ORIGIN: 'http://127.0.0.1',
    });
    store = createStore(cfg);
    fw = createFirmwareUpdates({
      cfg,
      store,
      transport: {
        getJson: async () => ({ ok: true, status: 200, data: { data: [] }, headers: {} }),
        postJson: async () => ({ ok: true, status: 200, data: { meta: { rc: 'ok' } }, headers: {} }),
      },
      getOverviewPayload: async () => ({}),
    });
  });

  after(() => {
    if (fw) fw.stopWorkers();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });

  it('returns the original job when the plan is already consumed', async () => {
    const plan = {
      id: 'plan-live-1',
      demo: false,
      userKey: 'google:tester',
      siteId: 'site-1',
      siteName: 'Lab',
      hostId: 'host-1',
      internalReference: 'default',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      eligible: [{
        id: 'dev-1',
        name: 'AP-1',
        model: 'U6',
        mac: 'aa:bb:cc:dd:ee:01',
        version: '6.6.77',
        targetVersion: '6.7.54',
        type: 'uap',
        isGateway: false,
      }],
      excluded: [],
    };
    store.savePlan(plan);

    const job = {
      id: 'job-live-idem-1',
      demo: false,
      userKey: 'google:tester',
      user: { provider: 'google', user: 'tester' },
      idempotencyKey: 'live-idem-1',
      requestHash: require('crypto').createHash('sha256').update(JSON.stringify({
        planId: plan.id,
        selected: ['dev-1'],
        acknowledgeReboot: true,
        acknowledgeSiteOutage: false,
      })).digest('hex'),
      siteId: plan.siteId,
      siteName: plan.siteName,
      hostId: plan.hostId,
      internalReference: plan.internalReference,
      status: 'running',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [Object.assign({}, plan.eligible[0], { status: 'queued' })],
    };
    store.saveJob(job);
    store.rememberIdempotency(job.userKey, job.idempotencyKey, job.id, job.requestHash);
    store.consumePlan(plan.id);

    assert.equal(store.loadPlan(plan.id), null);

    // Simulate the live handler order: idempotency lookup must win before plan 404.
    const existingIdem = store.lookupIdempotency(job.userKey, job.idempotencyKey);
    assert.ok(existingIdem);
    assert.equal(existingIdem.jobId, job.id);
    const existingJob = store.loadJob(existingIdem.jobId);
    assert.equal(existingJob.id, job.id);
  });
});
