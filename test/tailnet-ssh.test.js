'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// Minimal localStorage for Node tests
const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(String(k), String(v)); },
  removeItem: (k) => { store.delete(String(k)); },
  clear: () => store.clear(),
};

const ssh = require('../web/tailnet-ssh.js');

describe('tailnet SSH helpers', () => {
  beforeEach(() => {
    store.clear();
    ssh.clearUsername('node-a');
  });

  it('validates usernames', () => {
    assert.equal(ssh.isValidUsername('tommy'), true);
    assert.equal(ssh.isValidUsername('_svc'), true);
    assert.equal(ssh.isValidUsername('a.b-c_1'), true);
    assert.equal(ssh.isValidUsername('1bad'), false);
    assert.equal(ssh.isValidUsername('has space'), false);
    assert.equal(ssh.isValidUsername('x'.repeat(33)), false);
    assert.equal(ssh.isValidUsername(''), false);
  });

  it('accepts only Tailscale CGNAT and fd7a prefix', () => {
    assert.equal(ssh.isTailscaleIPv4('100.64.0.1'), true);
    assert.equal(ssh.isTailscaleIPv4('100.127.255.255'), true);
    assert.equal(ssh.isTailscaleIPv4('100.63.0.1'), false);
    assert.equal(ssh.isTailscaleIPv4('100.128.0.1'), false);
    assert.equal(ssh.isTailscaleIPv4('8.8.8.8'), false);
    assert.equal(ssh.isTailscaleIPv6('fd7a:115c:a1e0::1'), true);
    assert.equal(ssh.isTailscaleIPv6('fd7a:115c:a1e0:abcd::2'), true);
    assert.equal(ssh.isTailscaleIPv6('2001:db8::1'), false);
    assert.equal(ssh.isTailscaleIPv6('fe80::1'), false);
  });

  it('only accepts server-reported addresses', () => {
    const ok = ssh.normalizeReportedIp('100.64.0.10', ['100.64.0.10', 'fd7a:115c:a1e0::a'], { demo: false });
    assert.ok(ok);
    assert.equal(ok.family, 'v4');
    assert.equal(ssh.normalizeReportedIp('100.64.0.99', ['100.64.0.10'], { demo: false }), null);
    assert.equal(ssh.normalizeReportedIp('8.8.8.8', ['8.8.8.8'], { demo: false }), null);
  });

  it('accepts masked demo documentation IPs only in demo', () => {
    assert.equal(ssh.normalizeReportedIp('198.51.100.10', ['198.51.100.10'], { demo: false }), null);
    const demo = ssh.normalizeReportedIp('198.51.100.10', ['198.51.100.10'], { demo: true });
    assert.ok(demo);
    assert.equal(demo.ip, '198.51.100.10');
  });

  it('builds URL and command with encoding and IPv6 brackets', () => {
    const v4 = ssh.normalizeReportedIp('100.64.0.10', ['100.64.0.10']);
    assert.equal(ssh.buildSshUrl('tommy', v4), 'ssh://tommy@100.64.0.10');
    assert.equal(ssh.buildSshCommand('tommy', v4), 'ssh tommy@100.64.0.10');

    const v6 = ssh.normalizeReportedIp('fd7a:115c:a1e0::1', ['fd7a:115c:a1e0::1']);
    assert.equal(ssh.buildSshUrl('ops', v6), 'ssh://ops@[fd7a%3A115c%3Aa1e0%3A%3A1]');
    assert.equal(ssh.buildSshCommand('ops', v6), 'ssh ops@[fd7a:115c:a1e0::1]');

    assert.equal(ssh.buildSshUrl('bad user', v4), null);
    assert.equal(ssh.buildSshCommand('tommy', null), null);
  });

  it('saves usernames by stable node id in localStorage', () => {
    assert.equal(ssh.loadUsername('node-a'), '');
    assert.equal(ssh.saveUsername('node-a', 'tommy'), true);
    assert.equal(ssh.loadUsername('node-a'), 'tommy');
    assert.equal(ssh.saveUsername('node-a', 'bad user'), false);
    assert.equal(ssh.loadUsername('node-a'), 'tommy');
    ssh.clearUsername('node-a');
    assert.equal(ssh.loadUsername('node-a'), '');
  });

  it('detects mobile OS for copy-only', () => {
    assert.equal(ssh.isMobileOs('iOS'), true);
    assert.equal(ssh.isMobileOs('Android'), true);
    assert.equal(ssh.isMobileOs('tvOS'), true);
    assert.equal(ssh.isMobileOs('linux'), false);
    assert.equal(ssh.isMobileOs('macOS'), false);
  });

  it('renders IP control markup with data attributes', () => {
    const html = ssh.renderIpControl({
      nodeId: 'demo-atlas-core',
      ip: '100.64.0.10',
      addresses: ['100.64.0.10'],
      os: 'linux',
      online: true,
    });
    assert.match(html, /data-ssh-root/);
    assert.match(html, /data-ssh-ip="100\.64\.0\.10"/);
    assert.match(html, /data-ssh-node="demo-atlas-core"/);
    assert.match(html, /100\.64\.0\.10/);
  });
});
