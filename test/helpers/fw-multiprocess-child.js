'use strict';

/**
 * Child worker for cross-process firmware send-safety tests.
 * Shares dataDir with siblings; UniFi is fully mocked; records every send.
 *
 * Env:
 *   FW_TEST_DATA_DIR, FW_TEST_JOB_ID
 *   FW_TEST_BARRIERS=1
 *   FW_TEST_MODE=process|recover|claim-only|lock-only
 *   FW_TEST_SEND_DELAY_MS (optional pause inside sendUpgradeCommand)
 */
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../../collector/config');
const { createStore } = require('../../server/firmware-store');
const { createFirmwareUpdates } = require('../../server/firmware-updates');
const unifiFw = require('../../collector/sources/unifi-firmware');

const dataDir = process.env.FW_TEST_DATA_DIR;
const jobId = process.env.FW_TEST_JOB_ID;
const mode = process.env.FW_TEST_MODE || 'process';
const sendDelay = Number(process.env.FW_TEST_SEND_DELAY_MS || 0);
const barriers = process.env.FW_TEST_BARRIERS === '1';

if (!dataDir) {
  console.error('FW_TEST_DATA_DIR required');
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
cfg.firmwareTestBarriers = barriers;
cfg.firmwareDir = path.join(dataDir, 'firmware');

const store = createStore(cfg);

const legacyDevices = [
  {
    mac: 'aa:bb:cc:dd:ee:01',
    name: 'AP-1',
    state: 1,
    upgradable: true,
    upgrade_to_firmware: '6.7.54',
    version: '6.6.77',
    upgrading: false,
  },
  {
    mac: 'aa:bb:cc:dd:ee:02',
    name: 'SW-1',
    state: 1,
    upgradable: true,
    upgrade_to_firmware: '7.0.1',
    version: '6.9.0',
    upgrading: false,
  },
];

const unifiFirmware = {
  normalizeMac: unifiFw.normalizeMac,
  versionsMatch: unifiFw.versionsMatch,
  fetchLegacyDevices: async () => {
    // Slow enough that stop/sibling can interleave during recheck.
    await new Promise((r) => setTimeout(r, 40));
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
  getOverviewPayload: async () => ({}),
});

async function main() {
  const out = { pid: process.pid, mode: mode, ok: false };
  try {
    if (mode === 'lock-only') {
      out.acquired = store.tryAcquireProcessLock();
      out.lock = store.readProcessLock();
      // Hold briefly so a sibling can race recovery.
      await new Promise((r) => setTimeout(r, Number(process.env.FW_TEST_HOLD_MS || 200)));
      if (out.acquired) store.releaseProcessLock();
      out.ok = true;
    } else if (mode === 'recover') {
      // Take over worker lock and run ensureWorkers recovery via startWorkers.
      fw.startWorkers();
      await new Promise((r) => setTimeout(r, 150));
      fw.stopWorkers();
      out.job = store.loadJob(jobId);
      out.ok = true;
    } else if (mode === 'claim-only') {
      const token = 'child-' + process.pid;
      out.claim = store.claimItemForSend(jobId, process.env.FW_TEST_ITEM_ID || 'dev-1', token);
      out.ok = true;
    } else {
      // Default: process the job once (no background interval ownership required).
      await fw._processJob(jobId);
      out.job = store.loadJob(jobId);
      out.ok = true;
    }
  } catch (err) {
    out.error = String(err && err.stack || err);
  }
  fs.writeFileSync(resultLog, JSON.stringify(out, null, 2));
  try { fw.stopWorkers(); } catch (_) {}
  process.exit(out.error ? 1 : 0);
}

main();
