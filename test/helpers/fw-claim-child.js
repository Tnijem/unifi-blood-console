'use strict';

/** Minimal child: only store.claimItemForSend against a shared data dir. */
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../../collector/config');
const { createStore } = require('../../server/firmware-store');

const dataDir = process.env.FW_TEST_DATA_DIR;
const jobId = process.env.FW_TEST_JOB_ID;
const itemId = process.env.FW_TEST_ITEM_ID || 'dev-1';

const cfg = loadConfig({
  UNIFI_DEMO_MODE: '0',
  UNIFI_DATA_DIR: dataDir,
  NOC_FIRMWARE_UPDATES_ENABLED: '1',
});
cfg.firmwareTestBarriers = process.env.FW_TEST_BARRIERS === '1';
cfg.firmwareDir = path.join(dataDir, 'firmware');

const store = createStore(cfg);
const token = 'child-' + process.pid;
const claim = store.claimItemForSend(jobId, itemId, token);
fs.writeFileSync(
  path.join(dataDir, 'child-' + process.pid + '.json'),
  JSON.stringify({ pid: process.pid, claim: claim }, null, 2)
);
process.exit(0);
