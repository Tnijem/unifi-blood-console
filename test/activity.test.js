'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { diffSnapshots, siteName } = require('../collector/sources/activity');

function site(id, hostId, desc, offline, wan) {
  return {
    siteId: id,
    hostId,
    meta: { desc },
    statistics: {
      counts: { offlineDevice: offline },
      percentages: { wanUptime: wan },
    },
  };
}

function host(id, name) {
  return { id, reportedState: { name } };
}

describe('activity siteName', () => {
  it('uses host name when meta.desc is Default', () => {
    const hosts = new Map([['h1', host('h1', 'Harbor Point Clinic')]]);
    assert.equal(siteName(site('s1', 'h1', 'Default', 0, 100), hosts), 'Harbor Point Clinic');
    assert.equal(siteName(site('s1', 'h1', 'default', 0, 100), hosts), 'Harbor Point Clinic');
  });

  it('combines host and non-default desc', () => {
    const hosts = new Map([['h1', host('h1', 'Harbor Point')]]);
    assert.equal(siteName(site('s1', 'h1', 'Clinic wing', 0, 100), hosts), 'Harbor Point · Clinic wing');
  });
});

describe('activity severity + grouping', () => {
  it('marks offline drop and WAN recovery as ok', () => {
    const prev = {
      hosts: { data: [host('h1', 'Maple Lab')] },
      sites: { data: [site('s1', 'h1', 'Default', 2, 0)] },
      devices: { data: [] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const next = {
      hosts: { data: [host('h1', 'Maple Lab')] },
      sites: { data: [site('s1', 'h1', 'Default', 0, 100)] },
      devices: { data: [] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const events = diffSnapshots(prev, next, '2026-01-01T00:00:00.000Z');
    const wan = events.find((e) => e.kind === 'wan');
    const off = events.find((e) => e.id.includes('site-offline'));
    assert.ok(wan);
    assert.equal(wan.severity, 'ok');
    assert.match(wan.summary, /Maple Lab/);
    assert.ok(off);
    assert.equal(off.severity, 'ok');
    assert.doesNotMatch(wan.summary, /^Default/);
  });

  it('groups many device changes at one site', () => {
    const mkDev = (id, status) => ({ id, name: 'AP-' + id, status, mac: id });
    const prev = {
      hosts: { data: [host('h1', 'Cedar Office')] },
      sites: { data: [site('s1', 'h1', 'Default', 0, 100)] },
      devices: { data: [{ hostId: 'h1', hostName: 'Cedar Office', devices: [
        mkDev('d1', 'ONLINE'), mkDev('d2', 'ONLINE'), mkDev('d3', 'ONLINE'),
      ] }] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const next = {
      hosts: { data: [host('h1', 'Cedar Office')] },
      sites: { data: [site('s1', 'h1', 'Default', 3, 100)] },
      devices: { data: [{ hostId: 'h1', hostName: 'Cedar Office', devices: [
        mkDev('d1', 'OFFLINE'), mkDev('d2', 'OFFLINE'), mkDev('d3', 'OFFLINE'),
      ] }] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const events = diffSnapshots(prev, next, '2026-01-01T00:00:00.000Z');
    const group = events.find((e) => e.children && e.children.length === 3);
    assert.ok(group, 'expected grouped device event');
    assert.equal(group.severity, 'crit');
    assert.match(group.summary, /3 devices changed status at Cedar Office/);
  });

  it('emits a single initial snapshot without flooding', () => {
    const next = {
      hosts: { data: [host('h1', 'A')] },
      sites: { data: [site('s1', 'h1', 'Default', 0, 100)] },
      devices: { data: [] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const events = diffSnapshots(null, next, '2026-01-01T00:00:00.000Z');
    assert.equal(events.length, 1);
    assert.equal(events[0].severity, 'ok');
    assert.match(events[0].summary, /Initial snapshot/);
  });

  it('reconciles after identity restart instead of flooding', () => {
    const prev = {
      hosts: { data: [host('old', 'Old')] },
      sites: { data: [site('old-s', 'old', 'Default', 0, 100)] },
      devices: { data: [{ hostId: 'old', hostName: 'Old', devices: [{ id: 'x1', name: 'x', status: 'ONLINE' }] }] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const next = {
      hosts: { data: [host('new', 'New')] },
      sites: { data: [site('new-s', 'new', 'Default', 0, 100)] },
      devices: { data: [{ hostId: 'new', hostName: 'New', devices: [{ id: 'y1', name: 'y', status: 'ONLINE' }] }] },
      tailnet: { devices: [] },
      agents: { items: [] },
    };
    const events = diffSnapshots(prev, next, '2026-01-01T00:00:00.000Z');
    assert.equal(events.length, 1);
    assert.equal(events[0].reconcile, true);
    assert.equal(events[0].severity, 'ok');
  });
});
