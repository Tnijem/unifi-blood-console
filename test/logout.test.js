'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const { startServer } = require('../server/index');
const { loadConfig, resolveLogoutUrl, DEFAULT_LOGOUT_URL } = require('../collector/config');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on('error', reject);
  });
}

function request(port, method, pathName) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathName,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function logoutHref(html) {
  const m = html.match(/<a\b[^>]*\bid=["']logout-link["'][^>]*>/i);
  assert.ok(m, 'logout-link anchor missing');
  const href = m[0].match(/\bhref=["']([^"']*)["']/i);
  assert.ok(href, 'logout-link href missing');
  return href[1];
}

describe('resolveLogoutUrl', () => {
  it('defaults to auth.nijemtech.com/logout', () => {
    assert.equal(resolveLogoutUrl(''), DEFAULT_LOGOUT_URL);
    assert.equal(resolveLogoutUrl(undefined), DEFAULT_LOGOUT_URL);
    assert.equal(DEFAULT_LOGOUT_URL, 'https://auth.nijemtech.com/logout');
  });

  it('accepts https URLs and same-origin paths', () => {
    assert.equal(resolveLogoutUrl('https://auth.example.com/out'), 'https://auth.example.com/out');
    assert.equal(resolveLogoutUrl('/sso/logout'), '/sso/logout');
  });

  it('rejects http, protocol-relative, and junk', () => {
    assert.equal(resolveLogoutUrl('http://auth.nijemtech.com/logout'), DEFAULT_LOGOUT_URL);
    assert.equal(resolveLogoutUrl('//evil.example/logout'), DEFAULT_LOGOUT_URL);
    assert.equal(resolveLogoutUrl('javascript:alert(1)'), DEFAULT_LOGOUT_URL);
    assert.equal(resolveLogoutUrl('ftp://x/y'), DEFAULT_LOGOUT_URL);
  });
});

describe('logout control on every page', () => {
  let server;
  let port;

  before(async () => {
    port = await freePort();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '1',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: './data',
      UNIFI_CACHE_TTL_SEC: '60',
    });
    server = await startServer({ config: cfg });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('renders Log out with the default href on / and /index.html', async () => {
    for (const pathName of ['/', '/index.html']) {
      const res = await request(port, 'GET', pathName);
      assert.equal(res.status, 200, pathName);
      assert.match(res.body, /id=["']logout-link["']/);
      assert.match(res.body, />\s*Log out\s*</);
      assert.equal(logoutHref(res.body), DEFAULT_LOGOUT_URL);
      assert.match(res.body, /title="Log out of NOC, Brains, and Fleet/);
    }
  });

  it('exposes logoutUrl on /api/runtime', async () => {
    const res = await request(port, 'GET', '/api/runtime');
    assert.equal(res.status, 200);
    const json = JSON.parse(res.body);
    assert.equal(json.logoutUrl, DEFAULT_LOGOUT_URL);
  });
});

describe('LOGOUT_URL override', () => {
  let server;
  let port;

  before(async () => {
    port = await freePort();
    const cfg = loadConfig({
      UNIFI_DEMO_MODE: '1',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      UNIFI_DATA_DIR: './data',
      UNIFI_CACHE_TTL_SEC: '60',
      LOGOUT_URL: 'https://auth.example.net/session/end',
    });
    assert.equal(cfg.logoutUrl, 'https://auth.example.net/session/end');
    server = await startServer({ config: cfg });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('injects the override href into the shared header', async () => {
    const page = await request(port, 'GET', '/');
    assert.equal(logoutHref(page.body), 'https://auth.example.net/session/end');
    const runtime = JSON.parse((await request(port, 'GET', '/api/runtime')).body);
    assert.equal(runtime.logoutUrl, 'https://auth.example.net/session/end');
  });

  it('accepts a same-origin path override', async () => {
    const cfg = loadConfig({ LOGOUT_URL: '/logout' });
    assert.equal(cfg.logoutUrl, '/logout');
  });
});
