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
      hostId: 'host-1',
      siteId: 'default',
      items: [{ id: 'dev-1', mac: 'aa:bb:cc:dd:ee:01', status: 'queued', name: 'AP' }],
      summary: { total: 1, succeeded: 0, failed: 0, unknown: 0, skipped: 0 },
      createdAt: new Date().toISOString(),
    };
    a.saveJob(job);
    a.upsertWake({
      jobId: job.id,
      kind: 'execute',
      dueAt: new Date(Date.now() - 1000).toISOString(),
    });
    a.close();
    const b = createStore(cfg);
    const recovered = b.loadJob(job.id);
    assert.ok(recovered);
    assert.equal(recovered.status, 'running');
    assert.equal(b.dueWakeRecords().length, 1);
    assert.equal(recovered.items[0].id, 'dev-1');
    b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects overlapping console locks for same host', () => {
    const { dir, cfg } = tmpCfg();
    const store = createStore(cfg);
    store.saveJob({
      id: 'job-1',
      status: 'running',
      hostId: 'host-a',
      siteId: 'default',
      items: [],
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
