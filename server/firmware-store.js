'use strict';

/**
 * Atomic persistence for firmware jobs, plans, locks, idempotency, and audit.
 * Directory 0700, files 0600. Fail closed on I/O errors for writes.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (_) { /* best effort */ }
}

function atomicWrite(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  const body = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) { /* best effort */ }
  fs.renameSync(tmp, filePath);
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function createStore(cfg) {
  const root = cfg.firmwareDir || path.join(cfg.dataDir, 'firmware');
  ensureDir(root);
  const jobsDir = path.join(root, 'jobs');
  const plansDir = path.join(root, 'plans');
  const locksFile = path.join(root, 'locks.json');
  const idemFile = path.join(root, 'idempotency.json');
  const auditFile = path.join(root, 'audit.jsonl');
  const wakeFile = path.join(root, 'wake.json');
  const processLockFile = path.join(root, 'worker.lock');
  ensureDir(jobsDir);
  ensureDir(plansDir);

  let processLockFd = null;

  function tryAcquireProcessLock() {
    try {
      processLockFd = fs.openSync(processLockFile, 'wx', 0o600);
      fs.writeFileSync(processLockFd, String(process.pid));
      return true;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        // Stale lock from dead process?
        try {
          const pid = parseInt(fs.readFileSync(processLockFile, 'utf8').trim(), 10);
          if (pid > 0) {
            try {
              process.kill(pid, 0);
              return false; // still alive
            } catch {
              fs.unlinkSync(processLockFile);
              return tryAcquireProcessLock();
            }
          }
        } catch {
          return false;
        }
      }
      return false;
    }
  }

  function releaseProcessLock() {
    if (processLockFd != null) {
      try { fs.closeSync(processLockFd); } catch (_) {}
      processLockFd = null;
    }
    try { fs.unlinkSync(processLockFile); } catch (_) {}
  }

  function jobPath(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe || safe !== id) return null;
    return path.join(jobsDir, safe + '.json');
  }

  function saveJob(job) {
    const p = jobPath(job.id);
    if (!p) throw new Error('invalid job id');
    atomicWrite(p, job);
    return job;
  }

  function loadJob(id) {
    const p = jobPath(id);
    if (!p) return null;
    return readJson(p, null);
  }

  function listJobs() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync(jobsDir); } catch { return out; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const j = readJson(path.join(jobsDir, name), null);
      if (j && j.id) out.push(j);
    }
    return out;
  }

  function savePlan(plan) {
    const id = plan.id || crypto.randomBytes(16).toString('hex');
    plan.id = id;
    atomicWrite(path.join(plansDir, id + '.json'), plan);
    return plan;
  }

  function loadPlan(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe || safe !== id) return null;
    return readJson(path.join(plansDir, safe + '.json'), null);
  }

  function consumePlan(id) {
    const plan = loadPlan(id);
    if (!plan) return null;
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    try { fs.unlinkSync(path.join(plansDir, safe + '.json')); } catch (_) {}
    return plan;
  }

  function getLocks() {
    return readJson(locksFile, { consoles: {} });
  }

  function saveLocks(locks) {
    atomicWrite(locksFile, locks);
  }

  function acquireConsoleLock(hostId, jobId) {
    const locks = getLocks();
    locks.consoles = locks.consoles || {};
    const existing = locks.consoles[hostId];
    if (existing && existing.jobId && existing.jobId !== jobId) {
      const job = loadJob(existing.jobId);
      const active = job && !['succeeded', 'failed', 'stopped', 'dismissed'].includes(job.status);
      if (active || existing.unresolved) {
        return { ok: false, existingJobId: existing.jobId, unresolved: !!existing.unresolved };
      }
    }
    locks.consoles[hostId] = { jobId, at: new Date().toISOString(), unresolved: false };
    saveLocks(locks);
    return { ok: true };
  }

  /**
   * Persistent exclusive claim on a queued item before any async pre-send work.
   * Only one claimToken can own the item; overlapping workers fail closed.
   */
  function claimItemForSend(jobId, itemId, claimToken) {
    const job = loadJob(jobId);
    if (!job || !['running', 'queued'].includes(job.status)) {
      return { ok: false, reason: 'job not runnable' };
    }
    const item = (job.items || []).find((it) => it.id === itemId);
    if (!item) return { ok: false, reason: 'item missing' };
    if (item.status !== 'queued') {
      return { ok: false, reason: 'item not queued', status: item.status };
    }
    item.status = 'preparing';
    item.claimToken = String(claimToken || '');
    item.claimedAt = new Date().toISOString();
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    return { ok: true, job: job, item: item };
  }

  /**
   * Record durable send intent (status=sending) only while this claim still owns
   * the item. Call immediately before the upgrade request — never after.
   */
  function confirmSendIntent(jobId, itemId, claimToken) {
    const job = loadJob(jobId);
    if (!job || !['running', 'queued'].includes(job.status)) {
      return { ok: false, reason: 'job not runnable' };
    }
    const item = (job.items || []).find((it) => it.id === itemId);
    if (!item) return { ok: false, reason: 'item missing' };
    if (item.status !== 'preparing' || item.claimToken !== String(claimToken || '')) {
      return { ok: false, reason: 'claim lost or superseded', status: item.status };
    }
    const now = new Date().toISOString();
    item.status = 'sending';
    item.sentAt = now;
    item.sendIntentAt = now;
    delete item.claimToken;
    job.updatedAt = now;
    saveJob(job);
    return { ok: true, job: job, item: item };
  }

  function releaseItemClaim(jobId, itemId, claimToken, patch) {
    const job = loadJob(jobId);
    if (!job) return { ok: false, reason: 'job missing' };
    const item = (job.items || []).find((it) => it.id === itemId);
    if (!item) return { ok: false, reason: 'item missing' };
    if (item.claimToken && item.claimToken !== String(claimToken || '')) {
      return { ok: false, reason: 'claim not held' };
    }
    Object.assign(item, patch || {});
    delete item.claimToken;
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    return { ok: true, job: job, item: item };
  }

  function releaseConsoleLock(hostId, jobId, opts) {
    opts = opts || {};
    const locks = getLocks();
    locks.consoles = locks.consoles || {};
    const cur = locks.consoles[hostId];
    if (!cur || (jobId && cur.jobId !== jobId)) return;
    if (opts.unresolved) {
      locks.consoles[hostId] = { jobId, at: new Date().toISOString(), unresolved: true };
    } else {
      delete locks.consoles[hostId];
    }
    saveLocks(locks);
  }

  function getIdempotency() {
    return readJson(idemFile, { keys: {} });
  }

  function rememberIdempotency(userKey, idemKey, jobId, requestHash) {
    const store = getIdempotency();
    store.keys = store.keys || {};
    const k = userKey + '::' + idemKey;
    store.keys[k] = {
      jobId,
      requestHash,
      at: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    };
    // prune expired
    const now = Date.now();
    Object.keys(store.keys).forEach((key) => {
      if (new Date(store.keys[key].expiresAt).getTime() < now) delete store.keys[key];
    });
    atomicWrite(idemFile, store);
  }

  function lookupIdempotency(userKey, idemKey) {
    const store = getIdempotency();
    const k = userKey + '::' + idemKey;
    const row = store.keys && store.keys[k];
    if (!row) return null;
    if (new Date(row.expiresAt).getTime() < Date.now()) return null;
    return row;
  }

  function appendAudit(event) {
    ensureDir(root);
    const line = JSON.stringify(Object.assign({ ts: new Date().toISOString() }, event)) + '\n';
    fs.appendFileSync(auditFile, line, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(auditFile, 0o600); } catch (_) {}
  }

  function readRecentAudit(limit) {
    try {
      const text = fs.readFileSync(auditFile, 'utf8');
      const lines = text.trim().split('\n').filter(Boolean);
      const slice = lines.slice(-Math.max(1, limit || 50));
      return slice.map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean).reverse();
    } catch {
      return [];
    }
  }

  function getWake() {
    return readJson(wakeFile, { records: [] });
  }

  function saveWake(data) {
    atomicWrite(wakeFile, data);
  }

  function upsertWake(rec) {
    const data = getWake();
    data.records = (data.records || []).filter((r) => !(r.jobId === rec.jobId && r.kind === rec.kind));
    data.records.push(rec);
    saveWake(data);
  }

  function dueWakeRecords(nowMs) {
    const data = getWake();
    const now = nowMs || Date.now();
    return (data.records || []).filter((r) => {
      const due = new Date(r.dueAt).getTime();
      return due <= now + 30000; // due within Now+30s, including overdue
    });
  }

  return {
    root,
    tryAcquireProcessLock,
    releaseProcessLock,
    saveJob,
    loadJob,
    listJobs,
    savePlan,
    loadPlan,
    consumePlan,
    getLocks,
    acquireConsoleLock,
    releaseConsoleLock,
    claimItemForSend,
    confirmSendIntent,
    releaseItemClaim,
    rememberIdempotency,
    lookupIdempotency,
    appendAudit,
    readRecentAudit,
    upsertWake,
    dueWakeRecords,
    getWake,
    saveWake,
  };
}

module.exports = { createStore, atomicWrite, ensureDir };
