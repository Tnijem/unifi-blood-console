'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectOnce, buildOverviewPayload } = require('../collector/collect');
const { loadConfig } = require('../collector/config');

describe('collect demo fixtures', () => {
  let cfg;
  let tmp;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-collect-'));
    cfg = loadConfig({
      UNIFI_DEMO_MODE: '1',
      UNIFI_DATA_DIR: tmp,
      UNIFI_WEB_DIR: path.join(__dirname, '..', 'web'),
      UNIFI_PORT: '8787',
    });
  });

  it('buildOverviewPayload loads demo fixtures without live keys', async () => {
    const payload = await buildOverviewPayload({ config: cfg, demo: true });
    assert.equal(payload.runtime.demoMode, true);
    assert.ok(payload.sites.data.length >= 8);
    assert.ok(payload.topology.nodes.length >= 8);
    assert.ok(payload.tailnet.devices.some((d) => d.name === 'Morpheus'));
    assert.equal(payload.lmstudio.configured, false);
  });

  it('collectOnce writes latest.json with the full payload', async () => {
    const payload = await collectOnce({ config: cfg });
    const latest = path.join(tmp, 'snapshots', 'latest.json');
    assert.equal(fs.existsSync(latest), true);
    const disk = JSON.parse(fs.readFileSync(latest, 'utf8'));
    assert.equal(disk.runtime.demoMode, true);
    assert.ok(disk.topology.links.length >= 1);
    assert.ok(disk.traffic.devices.length >= 1);
    assert.ok(disk.agents.items.length >= 1);
    assert.ok(disk.activity.events.length >= 1);
    assert.equal(payload.tailnet.devices.length, disk.tailnet.devices.length);
  });
});
