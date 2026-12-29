'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildTopology } = require('../collector/topology');

describe('honest topology', () => {
  it('links every site to the WAN hub and never invents tailnet links to UniFi sites', () => {
    const topology = buildTopology({
      hosts: {
        data: [
          { id: 'H1', reportedState: { name: 'Harbor Point Clinic', hostname: 'UCGULTRA' } },
          { id: 'H2', reportedState: { name: 'Maple Street Office', hostname: 'UDR7' } },
        ],
      },
      sites: {
        data: [
          {
            siteId: 's1',
            hostId: 'H1',
            statistics: { counts: { totalDevice: 4, offlineDevice: 0 } },
          },
          {
            siteId: 's2',
            hostId: 'H2',
            statistics: { counts: { totalDevice: 3, offlineDevice: 3 } },
          },
        ],
      },
      devices: { data: [] },
      tailnet: {
        ok: true,
        devices: [
          { id: 'peer-a', name: 'Atlas Core', hostname: 'atlas-core', online: true, connectionType: 'direct' },
        ],
      },
      traffic: {
        sites: [
          { id: 's1', bytesPerSecTx: 100, bytesPerSecRx: 250 },
          { id: 's2', bytesPerSecTx: 0, bytesPerSecRx: 0 },
        ],
        devices: [
          { id: 'peer-a', bytesPerSecTx: 10, bytesPerSecRx: 40 },
        ],
      },
    });

    const wan = topology.nodes.find((n) => n.id === 'wan-hub');
    assert.ok(wan);
    assert.equal(wan.kind, 'wan');
    assert.equal(wan.label, 'Internet');
    assert.equal(topology.nodes.filter((n) => n.kind === 'gateway').length, 0);

    const wanLinks = topology.links.filter((l) => l.kind === 'wan');
    assert.equal(wanLinks.length, 2);
    assert.ok(wanLinks.every((l) => l.to === 'wan-hub' || l.from === 'wan-hub'));
    const s1 = wanLinks.find((l) => l.from === 'site:s1' || l.to === 'site:s1');
    assert.equal(s1.bytesPerSec, 350);
    const s2 = wanLinks.find((l) => l.from === 'site:s2' || l.to === 'site:s2');
    assert.equal(s2.status, 'offline');

    const tailLinks = topology.links.filter((l) => l.kind === 'tailnet');
    assert.equal(tailLinks.length, 1);
    assert.equal(tailLinks[0].to, 'peer:peer-a');
    assert.equal(tailLinks[0].bytesPerSec, 50);
    assert.equal(topology.links.some((l) => {
      const ends = [l.from, l.to].join(' ');
      return l.kind === 'tailnet' && (ends.includes('site:') || ends.includes('gw:'));
    }), false);
  });
});
