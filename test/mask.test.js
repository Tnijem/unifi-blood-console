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
});
