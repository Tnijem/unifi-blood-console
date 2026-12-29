'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../server/firmware-store');

function tmpCfg() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-store-'));
  return {
    dir,
    cfg: { dataDir: dir, firmwareDir: path.join(dir, 'firmware') },
  };
}

describe('firmware store', () => {
  it('persists jobs and wakes, recovers after restart', () => {
    const { dir, cfg } = tmpCfg();
    const a = createStore(cfg);
    const job = {
      id: 'job-abc123',
      status: 'running',
      siteId: 'default',
      deviceIds: ['dev-1'],
      startedBy: { key: 'google:a@b.com', provider: 'google', user: 'a', email: 'a@b.com' },
      summary: { total: 1 },
      events: [{ type: 'queued', message: 'Queued', at: new Date().toISOString() }],
      createdAt: new Date().toISOString(),
    };
    a.saveJob(job);
    a.upsertWake({
      jobId: job.id,
      kind: 'device',
      deviceId: 'dev-1',
      siteId: 'default',
      dueAt: new Date(Date.now() - 1000).toISOString(),
    });
    const b = createStore(cfg);
    const recovered = b.loadJob(job.id);
    assert.ok(recovered);
    assert.equal(recovered.status, 'running');
    assert.equal(b.dueWakeRecords().length, 1);
    assert.ok((recovered.events || []).some((e) => e.type === 'queued'));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects overlapping console locks for same host', () => {
    const { dir, cfg } = tmpCfg();
    const store = createStore(cfg);
    store.saveJob({
      id: 'job-1',
      status: 'running',
      siteId: 'default',
      createdAt: new Date().toISOString(),
    });
    const first = store.acquireConsoleLock('host-a', 'job-1');
    assert.equal(first.ok, true);
    const second = store.acquireConsoleLock('host-a', 'job-2');
    assert.equal(second.ok, false);
    assert.equal(second.existingJobId, 'job-1');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('idempotency remembers and looks up job ids', () => {
    const { dir, cfg } = tmpCfg();
    const store = createStore(cfg);
    store.rememberIdempotency('google:u', 'idem-1', 'job-xyz', 'hash');
    const hit = store.lookupIdempotency('google:u', 'idem-1');
    assert.equal(hit.jobId, 'job-xyz');
    assert.equal(store.lookupIdempotency('google:u', 'missing'), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
