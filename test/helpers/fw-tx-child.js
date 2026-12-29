'use strict';

/**
 * Child process for transactional firmware send-safety tests.
 * Pause hooks come from a barrier dir path via FW_TEST_BARRIER_DIR — the store
 * only receives hooks when this test helper constructs it (not from production).
 */
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../../collector/config');
const { createStore } = require('../../server/firmware-store');
const { createFirmwareUpdates } = require('../../server/firmware-updates');
const { makeHooks } = require('./fw-tx-barrier');
const unifiFw = require('../../collector/sources/unifi-firmware');

const dataDir = process.env.FW_TEST_DATA_DIR;
const jobId = process.env.FW_TEST_JOB_ID;
const mode = process.env.FW_TEST_MODE || 'process';
const barrierDir = process.env.FW_TEST_BARRIER_DIR || '';
const sendDelay = Number(process.env.FW_TEST_SEND_DELAY_MS || 0);

if (!dataDir) {
  process.exit(2);
}

const sendsLog = path.join(dataDir, 'sends.jsonl');
const resultLog = path.join(dataDir, 'child-' + process.pid + '.json');

function appendSend(rec) {
  fs.appendFileSync(sendsLog, JSON.stringify(Object.assign({ pid: process.pid, at: Date.now() }, rec)) + '\n');
}

const cfg = loadConfig({
  UNIFI_DEMO_MODE: '0',
  UNIFI_DATA_DIR: dataDir,
  NOC_FIRMWARE_UPDATES_ENABLED: '1',
  NOC_FIRMWARE_ALLOWED_HOSTS: 'host-1',
  NOC_FIRMWARE_ALLOWED_USERS: 'tester@example.invalid',
  NOC_FIRMWARE_API_KEY: 'test-key-not-real',
  UNIFI_API_KEY: 'test-key-not-real',
});
cfg.firmwareDir = path.join(dataDir, 'firmware');

const hooks = barrierDir ? makeHooks(barrierDir) : null;
const store = createStore(cfg, { hooks: hooks });

const legacyDevices = [
  {
    mac: 'aa:bb:cc:dd:ee:01', name: 'AP-1', state: 1, upgradable: true,
    upgrade_to_firmware: '6.7.54', version: '6.6.77', upgrading: false,
  },
  {
    mac: 'aa:bb:cc:dd:ee:02', name: 'SW-1', state: 1, upgradable: true,
    upgrade_to_firmware: '7.0.1', version: '6.9.0', upgrading: false,
  },
];

const unifiFirmware = {
  normalizeMac: unifiFw.normalizeMac,
  versionsMatch: unifiFw.versionsMatch,
  fetchLegacyDevices: async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { ok: true, items: legacyDevices };
  },
  sendUpgradeCommand: async (_cfg, params) => {
    appendSend({ mac: params && params.mac, hostId: params && params.hostId });
    if (sendDelay > 0) await new Promise((r) => setTimeout(r, sendDelay));
    return { ok: true, accepted: true, failed: false, unknown: false };
  },
};

const fw = createFirmwareUpdates({
  cfg,
  store,
  unifiFirmware,
  testHooks: hooks,
  getOverviewPayload: async () => ({}),
});

async function main() {
  const out = { pid: process.pid, mode: mode, ok: false };
  try {
    if (mode === 'recover') {
      // Recover only — do not start the send worker (would auto-send queued items).
      out.recovered = store.recoverOrphanedState();
      out.job = store.loadJob(jobId);
      out.locks = store.getLocks();
      out.ok = true;
    } else if (mode === 'confirm') {
      const planId = process.env.FW_TEST_PLAN_ID;
      const idem = process.env.FW_TEST_IDEM || ('idem-' + process.pid);
      const plan = store.loadPlan(planId);
      const chosen = (plan && plan.eligible) || [];
      const created = store.createConfirmedJob({
        userKey: 'google:tester',
        user: { provider: 'google', user: 'tester' },
        idempotencyKey: idem,
        requestHash: 'hash-' + planId,
        planId: planId,
        hostId: 'host-1',
        siteId: 'site-1',
        siteName: 'Lab',
        internalReference: 'default',
        items: chosen,
        maxActiveConsoles: 8,
      });
      out.created = {
        ok: created.ok,
        status: created.status,
        error: created.error || null,
        jobId: created.job && created.job.id,
        existingJobId: created.existingJobId || null,
      };
      out.ok = true;
    } else if (mode === 'stop') {
      out.stop = store.stopJob(jobId, 'Stopped by user');
      out.ok = true;
    } else {
      await fw._processJob(jobId);
      out.job = store.loadJob(jobId);
      out.ok = true;
    }
  } catch (err) {
    out.error = String(err && err.stack || err);
  }
  fs.writeFileSync(resultLog, JSON.stringify(out, null, 2));
  try { fw.stopWorkers(); } catch (_) {}
  try { store.close(); } catch (_) {}
  process.exit(out.error ? 1 : 0);
}

main();
