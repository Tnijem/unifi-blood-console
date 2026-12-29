'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { maskPayload } = require('../collector/mask');

const LIVE = {
  name: 'Acme Production HQ',
  hostname: 'udm-acme-core.internal',
  ipAddress: '10.44.12.9',
  mac: 'A1:B2:C3:D4:E5:F6',
  email: 'noc@acme-realcorp.example',
  nested: {
    hostName: 'Branch Office West',
    ip: '192.168.77.14',
    externalIp: '8.8.4.4',
    addresses: ['100.101.22.9', 'fd7a:115c:a1e0::1234'],
  },
  note: 'WAN 203.0.113.10 should still be rewritten if it were live 9.9.9.9 and mac aa:bb:cc:dd:ee:ff',
};

describe('mask.js', () => {
  it('returns the same fake values for the same input', () => {
    const a = maskPayload(LIVE);
    const b = maskPayload(LIVE);
    assert.deepEqual(a, b);
  });

  it('does not leak original IPs, MACs, emails, or names', () => {
    const masked = maskPayload(LIVE);
    const blob = JSON.stringify(masked);
    assert.equal(blob.includes('10.44.12.9'), false);
    assert.equal(blob.includes('192.168.77.14'), false);
    assert.equal(blob.includes('8.8.4.4'), false);
    assert.equal(blob.includes('100.101.22.9'), false);
    assert.equal(blob.includes('9.9.9.9'), false);
    assert.equal(blob.includes('A1:B2:C3:D4:E5:F6'), false);
    assert.equal(blob.includes('aa:bb:cc:dd:ee:ff'), false);
    assert.equal(blob.includes('noc@acme-realcorp.example'), false);
    assert.equal(blob.includes('Acme Production HQ'), false);
    assert.equal(blob.includes('udm-acme-core.internal'), false);
    assert.equal(blob.includes('Branch Office West'), false);
  });

  it('keeps distinct inputs distinct after masking', () => {
    const masked = maskPayload({
      a: { ip: '10.0.0.1', name: 'Site Alpha' },
      b: { ip: '10.0.0.2', name: 'Site Beta' },
    });
    assert.notEqual(masked.a.ip, masked.b.ip);
    assert.notEqual(masked.a.name, masked.b.name);
  });

  it('masks ISP labels, tailnet domains, emails, reasons, and cloud links', () => {
    const masked = maskPayload({
      ispInfo: { name: 'Comcast Business Real' },
      isp: 'Comcast Business Real',
      accountLabel: 'acct-998877-real',
      dnsName: 'core-router.tailnet-real.ts.net',
      email: 'noc@real-customer.example',
      reason: 'Tailscale peer core-router.tailnet-real.ts.net at 10.9.8.7 failed for noc@real-customer.example',
      nested: {
        unexpected: 'Contact noc@real-customer.example about 10.9.8.7',
        cloudUrl: 'https://unifi.ui.com/consoles/REALHOSTID999/network/default/dashboard',
      },
      model: 'Morpheus-local-llama-real',
    });
    const blob = JSON.stringify(masked);
    assert.equal(blob.includes('Comcast Business Real'), false);
    assert.equal(blob.includes('acct-998877-real'), false);
    assert.equal(blob.includes('core-router.tailnet-real.ts.net'), false);
    assert.equal(blob.includes('noc@real-customer.example'), false);
    assert.equal(blob.includes('10.9.8.7'), false);
    assert.equal(blob.includes('REALHOSTID999'), false);
    assert.equal(blob.includes('Morpheus-local-llama-real'), false);
    assert.match(masked.nested.cloudUrl, /^https:\/\/unifi\.ui\.com\/?$/);
    assert.match(masked.ispInfo.name, /Fiber|Broadband|Cable|Telecom|ISP|Uplink/i);
    assert.match(masked.isp, /Fiber|Broadband|Cable|Telecom|ISP|Uplink/i);
  });

  it('keeps topology hub labels fixed and aligns site: ids with masked siteId', () => {
    const masked = maskPayload({
      sites: {
        data: [{
          siteId: 'demosite1',
          hostId: 'host-abc',
          meta: { desc: 'Acme HQ', name: 'default' },
          statistics: { ispInfo: { name: 'Comcast Business Real' } },
        }],
      },
      topology: {
        nodes: [
          { id: 'wan-hub', label: 'Internet', kind: 'wan' },
          { id: 'tailnet-hub', label: 'Tailnet', kind: 'tailnet' },
          { id: 'site:demosite1', label: 'Acme HQ', kind: 'site' },
          { id: 'peer:core-box', label: 'core-box', kind: 'tailnet' },
        ],
        links: [
          { from: 'site:demosite1', to: 'wan-hub', kind: 'wan' },
          { from: 'tailnet-hub', to: 'peer:core-box', kind: 'tailnet' },
        ],
      },
      agents: {
        items: [{
          id: 'agent-collect',
          name: 'Snapshot Collector',
          status: 'idle',
          lastRunAt: '2026-01-01T00:00:00Z',
          nextRunAt: '2026-01-01T01:00:00Z',
          history: [],
        }],
      },
      tailnet: {
        devices: [{
          id: 'core-box',
          name: 'core-box',
          hostname: 'core-box',
          connectionType: 'direct',
          online: true,
        }],
      },
    });
    const wan = masked.topology.nodes.find((n) => n.id === 'wan-hub');
    const tn = masked.topology.nodes.find((n) => n.id === 'tailnet-hub');
    assert.equal(wan.label, 'Internet');
    assert.equal(tn.label, 'Tailnet');
    const siteId = masked.sites.data[0].siteId;
    const siteNode = masked.topology.nodes.find((n) => n.kind === 'site');
    assert.equal(siteNode.id, 'site:' + siteId);
    assert.equal(masked.topology.links[0].from, siteNode.id);
    assert.equal(masked.sites.data[0].statistics.ispInfo.name.includes('Clinic'), false);
    assert.equal(masked.sites.data[0].statistics.ispInfo.name.includes('Bistro'), false);
    assert.match(masked.agents.items[0].name, /Collector|Writer|Runner|Watch|Export|Shipper|Rollup|Relay|Sync|Renewer|Probe|Diff|Pinger|Guard|Scout/i);
    assert.equal(masked.agents.items[0].name.includes('Clinic'), false);
    assert.equal(masked.agents.items[0].name.includes('Loft'), false);
    assert.match(masked.tailnet.devices[0].name, /^[a-z]+-\d+/i);
  });
});
