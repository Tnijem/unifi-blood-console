'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, readProtectKey, readSmKey } = require('../collector/config');

describe('CREDENTIALS_DIRECTORY key loading', () => {
  it('reads Protect key from CREDENTIALS_DIRECTORY when file env unset', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-cred-'));
    fs.writeFileSync(path.join(dir, 'unifi_protect_api_key'), 'protect-secret-value\n');
    const key = readProtectKey({ CREDENTIALS_DIRECTORY: dir });
    assert.equal(key, 'protect-secret-value');
  });

  it('reads Site Manager key from CREDENTIALS_DIRECTORY', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-cred-'));
    fs.writeFileSync(path.join(dir, 'unifi_sm_api_key'), 'sm-secret-value\n');
    const key = readSmKey({ CREDENTIALS_DIRECTORY: dir });
    assert.equal(key, 'sm-secret-value');
  });

  it('prefers explicit KEY_FILE over credentials directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-cred-'));
    fs.writeFileSync(path.join(dir, 'unifi_protect_api_key'), 'from-cred\n');
    const explicit = path.join(dir, 'explicit.key');
    fs.writeFileSync(explicit, 'from-file\n');
    const key = readProtectKey({
      CREDENTIALS_DIRECTORY: dir,
      UNIFI_PROTECT_API_KEY_FILE: explicit,
    });
    assert.equal(key, 'from-file');
  });

  it('loadConfig resolves UNIFI_FIXTURES_PATH', () => {
    const cfg = loadConfig({
      UNIFI_FIXTURES_PATH: './fixtures/demo-large.json',
      UNIFI_DEMO_MODE: '1',
    });
    assert.match(cfg.fixturesPath, /demo-large\.json$/);
  });
});
