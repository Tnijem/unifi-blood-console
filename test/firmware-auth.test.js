'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const {
  loadConfig,
  isFirmwareLiveEnabled,
  parseFirmwareAllowedUsers,
  firmwareEnabledExact,
} = require('../collector/config');
const auth = require('../server/firmware-auth');

describe('firmware config gates', () => {
  it('only exact 1 enables', () => {
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: '1' }), true);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: 'true' }), false);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: 'yes' }), false);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: ' 1' }), false);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: '1 ' }), false);
    assert.equal(firmwareEnabledExact({ NOC_FIRMWARE_UPDATES_ENABLED: '1\n' }), false);
    assert.equal(firmwareEnabledExact({}), false);
  });

  it('disable file turns live off', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-cfg-'));
    const disable = path.join(dir, 'disabled');
    const cfg = loadConfig({
      NOC_FIRMWARE_UPDATES_ENABLED: '1',
      NOC_FIRMWARE_DISABLE_FILE: disable,
      UNIFI_DATA_DIR: dir,
    });
    assert.equal(isFirmwareLiveEnabled(cfg), true);
    fs.writeFileSync(disable, '1');
    assert.equal(isFirmwareLiveEnabled(cfg), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('empty allowlist means nobody', () => {
    assert.deepEqual(parseFirmwareAllowedUsers(''), []);
    const cfg = loadConfig({ NOC_FIRMWARE_ALLOWED_USERS: '' });
    assert.equal(auth.isUserAllowed(cfg, { provider: 'google', user: 'a@b.com', key: 'google:a@b.com' }), false);
  });

  it('case-folds emails in allowlist', () => {
    const cfg = loadConfig({ NOC_FIRMWARE_ALLOWED_USERS: 'google:Tommy@Example.COM' });
    assert.equal(auth.isUserAllowed(cfg, {
      provider: 'google',
      user: 'tommy@example.com',
      email: 'tommy@example.com',
      key: 'google:tommy@example.com',
    }), true);
  });
});

describe('firmware auth CSRF and origin', () => {
  before(() => auth.clearCsrfForTests());

  it('issues and validates CSRF for same binding', () => {
    const cfg = loadConfig({ UNIFI_DEMO_MODE: '1' });
    const user = { provider: 'demo', user: 'demo', key: 'demo:demo' };
    const req = { headers: { cookie: 'nijemtech_sso=abc' } };
    const token = auth.issueCsrf(cfg, user, req);
    assert.equal(token.length, 64);
    assert.equal(auth.validateCsrf(cfg, user, req, token), true);
    assert.equal(auth.validateCsrf(cfg, user, req, '0'.repeat(64)), false);
  });

  it('rejects wrong origin', () => {
    const cfg = loadConfig({ NOC_PUBLIC_ORIGIN: 'https://noc.nijemtech.com' });
    const bad = auth.assertBrowserPost(cfg, {
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    });
    assert.equal(bad.ok, false);
    const good = auth.assertBrowserPost(cfg, {
      headers: { origin: 'https://noc.nijemtech.com', 'content-type': 'application/json' },
    });
    assert.equal(good.ok, true);
  });

  it('rejects cross-site Sec-Fetch-Site', () => {
    const cfg = loadConfig({ NOC_PUBLIC_ORIGIN: 'https://noc.nijemtech.com' });
    const bad = auth.assertBrowserPost(cfg, {
      headers: {
        origin: 'https://noc.nijemtech.com',
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site',
      },
    });
    assert.equal(bad.ok, false);
  });
});

describe('verifyAuth ignores forged X-Auth headers', () => {
  let server;
  let port;

  before(async () => {
    server = http.createServer((req, res) => {
      // Real auth service returns identity in response headers
      res.writeHead(200, {
        'X-Auth-Provider': 'google',
        'X-Auth-User': 'real-user',
        'X-Auth-Email': 'real@example.invalid',
      });
      res.end('{}');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
  });

  it('uses auth check response, not request X-Auth-*', async () => {
    const cfg = loadConfig({
      NOC_AUTH_CHECK_URL: 'http://127.0.0.1:' + port + '/auth/check',
      NOC_PUBLIC_ORIGIN: 'https://noc.nijemtech.com',
    });
    const verified = await auth.verifyAuth(cfg, {
      headers: {
        'x-auth-user': 'forged',
        'x-auth-provider': 'evil',
        cookie: 'nijemtech_sso=test',
      },
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.user.user, 'real-user');
    assert.notEqual(verified.user.user, 'forged');
  });
});
