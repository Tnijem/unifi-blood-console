'use strict';

/**
 * Atomic persistence for firmware jobs, plans, locks, idempotency, and audit.
 * Directory 0700, files 0600. Fail closed on I/O errors for writes.
 *
 * Cross-process send safety:
 * - Permanent per-item markers (O_EXCL + fsync): kind "send" or "cancel".
 *   Once created they are never cleared automatically.
 * - Claim files (O_EXCL) serialize preparing ownership.
 * - worker.lock uses pid + starttime to guard PID reuse; takeover is exclusive.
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

function sleepSync(ms) {
  // Yield the CPU — must not busy-spin or sibling processes starve.
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, Math.max(1, ms));
}

function processStarttime(pid) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) return null;
    const rest = stat.slice(closeParen + 2).split(' ');
    // Field 22 (1-based) is starttime; after comm the fields are 3.. — index 19.
    const st = rest[19];
    return st != null ? String(st) : null;
  } catch {
    return null;
  }
}

function processIsAlive(pid, expectedStarttime) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (expectedStarttime == null || expectedStarttime === '') return true;
  const st = processStarttime(pid);
  // If we cannot read starttime, treat as alive to avoid stealing a live lock.
  if (st == null) return true;
  return st === String(expectedStarttime);
}

function safeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function createStore(cfg) {
  const root = cfg.firmwareDir || path.join(cfg.dataDir, 'firmware');
  ensureDir(root);
  const jobsDir = path.join(root, 'jobs');
  const plansDir = path.join(root, 'plans');
  const markersDir = path.join(root, 'item-markers');
  const claimsDir = path.join(root, 'item-claims');
  const barrierDir = path.join(root, 'test-barriers');
  const locksFile = path.join(root, 'locks.json');
  const idemFile = path.join(root, 'idempotency.json');
  const auditFile = path.join(root, 'audit.jsonl');
  const wakeFile = path.join(root, 'wake.json');
  const processLockFile = path.join(root, 'worker.lock');
  ensureDir(jobsDir);
  ensureDir(plansDir);
  ensureDir(markersDir);
  ensureDir(claimsDir);

  let processLockFd = null;
  let processLockToken = null;

  const testBarriers = !!(cfg && (cfg.firmwareTestBarriers || cfg.firmwareTestHooks));

  function fsyncDir(dir) {
    try {
      const dfd = fs.openSync(dir, 'r');
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    } catch (_) { /* best effort on platforms without dir fsync */ }
  }

  function awaitTestBarrier(step, jobId, itemId) {
    if (!testBarriers) return;
    ensureDir(barrierDir);
    const id = safeId(jobId) + '__' + safeId(itemId);
    const go = path.join(barrierDir, step + '.' + id + '.go');
    const ready = path.join(barrierDir, step + '.' + id + '.' + process.pid + '.ready');
    fs.writeFileSync(ready, JSON.stringify({ pid: process.pid, step: step, at: Date.now() }), 'utf8');
    // If the harness already released this step, do not block.
    if (fs.existsSync(go)) return;
    const deadline = Date.now() + 30000;
    while (!fs.existsSync(go)) {
      if (Date.now() > deadline) throw new Error('test barrier timeout: ' + step);
      sleepSync(15);
    }
  }

  function makeLockPayload() {
    const pid = process.pid;
    return {
      pid: pid,
      starttime: processStarttime(pid),
      token: crypto.randomBytes(16).toString('hex'),
      acquiredAt: new Date().toISOString(),
    };
  }

  function readProcessLock() {
    try {
      const raw = fs.readFileSync(processLockFile, 'utf8').trim();
      if (!raw) return null;
      if (raw.startsWith('{')) return JSON.parse(raw);
      // Legacy plain-pid lock
      const pid = parseInt(raw, 10);
      return Number.isFinite(pid) ? { pid: pid, starttime: null, token: null } : null;
    } catch {
      return null;
    }
  }

  function tryAcquireProcessLock() {
    for (let attempt = 0; attempt < 8; attempt++) {
      const payload = makeLockPayload();
      try {
        const fd = fs.openSync(processLockFile, 'wx', 0o600);
        fs.writeFileSync(fd, JSON.stringify(payload));
        fs.fsyncSync(fd);
        fsyncDir(root);
        processLockFd = fd;
        processLockToken = payload.token;
        // Confirm we still own the file contents (lost a rename race → fail closed).
        const check = readProcessLock();
        if (!check || check.token !== payload.token) {
          try { fs.closeSync(fd); } catch (_) {}
          processLockFd = null;
          processLockToken = null;
          return false;
        }
        return true;
      } catch (err) {
        if (!err || err.code !== 'EEXIST') return false;
        const existing = readProcessLock();
        if (existing && processIsAlive(existing.pid, existing.starttime)) {
          return false;
        }
        // Stale or PID-reused lock: remove only if contents are unchanged, then retry wx.
        try {
          const again = readProcessLock();
          if (JSON.stringify(again) !== JSON.stringify(existing)) continue;
          fs.unlinkSync(processLockFile);
        } catch (_) {
          /* retry */
        }
      }
    }
    return false;
  }

  function releaseProcessLock() {
    const token = processLockToken;
    if (processLockFd != null) {
      try { fs.closeSync(processLockFd); } catch (_) {}
      processLockFd = null;
    }
    processLockToken = null;
    // Only unlink if we still own this lock (token match) — never clobber a takeover.
    try {
      const cur = readProcessLock();
      if (token && cur && cur.token === token) {
        fs.unlinkSync(processLockFile);
      } else if (!token && processLockFd == null) {
        /* nothing */
      }
    } catch (_) {}
  }

  function jobPath(id) {
    const safe = safeId(id);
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
    const safe = safeId(id);
    if (!safe || safe !== id) return null;
    return readJson(path.join(plansDir, safe + '.json'), null);
  }

  function consumePlan(id) {
    const plan = loadPlan(id);
    if (!plan) return null;
    const safe = safeId(id);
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

  function markerPath(jobId, itemId) {
    return path.join(markersDir, safeId(jobId) + '__' + safeId(itemId) + '.marker');
  }

  function claimPath(jobId, itemId) {
    return path.join(claimsDir, safeId(jobId) + '__' + safeId(itemId) + '.claim');
  }

  function readItemMarker(jobId, itemId) {
    return readJson(markerPath(jobId, itemId), null);
  }

  /**
   * Permanent exclusive marker. Never cleared automatically.
   * kind is "send" (intent recorded) or "cancel" (stop/supersede).
   */
  function createItemMarker(jobId, itemId, kind, meta) {
    const p = markerPath(jobId, itemId);
    const body = JSON.stringify(Object.assign({
      kind: kind,
      jobId: jobId,
      itemId: itemId,
      at: new Date().toISOString(),
      pid: process.pid,
    }, meta || {}));
    let fd = null;
    try {
      fd = fs.openSync(p, 'wx', 0o600);
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
      fsyncDir(markersDir);
      return { ok: true, kind: kind, path: p };
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        return { ok: false, reason: 'marker exists', existing: readItemMarker(jobId, itemId) };
      }
      return { ok: false, reason: (err && err.message) || 'marker create failed' };
    } finally {
      if (fd != null) {
        try { fs.closeSync(fd); } catch (_) {}
      }
    }
  }

  function releaseClaimFile(jobId, itemId, claimToken) {
    const p = claimPath(jobId, itemId);
    try {
      if (claimToken) {
        const raw = fs.readFileSync(p, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed.claimToken && parsed.claimToken !== claimToken) return false;
      }
      fs.unlinkSync(p);
      return true;
    } catch {
      try { fs.unlinkSync(p); } catch (_) { /* gone */ }
      return false;
    }
  }

  /**
   * Persistent exclusive claim on a queued item before any async pre-send work.
   * Cross-process safe via O_EXCL claim file; respects permanent cancel/send markers.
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

    // Test hook: both workers can pause after observing the same queued row.
    awaitTestBarrier('after-read-queued', jobId, itemId);

    const prior = readItemMarker(jobId, itemId);
    if (prior) {
      return {
        ok: false,
        reason: prior.kind === 'cancel' ? 'cancelled' : 'already marked for send',
        marker: prior,
      };
    }

    const cPath = claimPath(jobId, itemId);
    let cfd = null;
    try {
      cfd = fs.openSync(cPath, 'wx', 0o600);
      fs.writeFileSync(cfd, JSON.stringify({
        claimToken: String(claimToken || ''),
        jobId: jobId,
        itemId: itemId,
        pid: process.pid,
        at: new Date().toISOString(),
      }));
      fs.fsyncSync(cfd);
      fsyncDir(claimsDir);
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        return { ok: false, reason: 'claim held by another worker' };
      }
      return { ok: false, reason: (err && err.message) || 'claim failed' };
    } finally {
      if (cfd != null) {
        try { fs.closeSync(cfd); } catch (_) {}
      }
    }

    awaitTestBarrier('after-claim-file', jobId, itemId);

    // Stop may have won a cancel marker while we created the claim file.
    const raced = readItemMarker(jobId, itemId);
    if (raced) {
      releaseClaimFile(jobId, itemId, claimToken);
      return {
        ok: false,
        reason: raced.kind === 'cancel' ? 'cancelled' : 'already marked for send',
        marker: raced,
      };
    }

    // Re-read job before mutating — stop/other worker may have changed it.
    const latest = loadJob(jobId);
    if (!latest || !['running', 'queued'].includes(latest.status)) {
      releaseClaimFile(jobId, itemId, claimToken);
      return { ok: false, reason: 'job not runnable' };
    }
    const latestItem = (latest.items || []).find((it) => it.id === itemId);
    if (!latestItem || latestItem.status !== 'queued') {
      releaseClaimFile(jobId, itemId, claimToken);
      return { ok: false, reason: 'item not queued', status: latestItem && latestItem.status };
    }

    awaitTestBarrier('before-write-preparing', jobId, itemId);

    latestItem.status = 'preparing';
    latestItem.claimToken = String(claimToken || '');
    latestItem.claimedAt = new Date().toISOString();
    latest.updatedAt = new Date().toISOString();
    saveJob(latest);
    return { ok: true, job: latest, item: latestItem };
  }

  /**
   * Record durable send intent only while this claim still owns the item.
   * Creates the permanent send marker (O_EXCL + fsync) before updating job
   * state and before any upgrade request — never after.
   */
  function confirmSendIntent(jobId, itemId, claimToken) {
    awaitTestBarrier('before-send-intent', jobId, itemId);

    const job = loadJob(jobId);
    if (!job || !['running', 'queued'].includes(job.status)) {
      return { ok: false, reason: 'job not runnable' };
    }
    const item = (job.items || []).find((it) => it.id === itemId);
    if (!item) return { ok: false, reason: 'item missing' };
    if (item.status !== 'preparing' || item.claimToken !== String(claimToken || '')) {
      return { ok: false, reason: 'claim lost or superseded', status: item.status };
    }

    // Final stop/supersede check via permanent marker — atomic with send.
    const marker = createItemMarker(jobId, itemId, 'send', {
      claimToken: String(claimToken || ''),
      mac: item.mac || null,
    });
    if (!marker.ok) {
      const existing = marker.existing;
      if (existing && existing.kind === 'cancel') {
        return { ok: false, reason: 'stopped', marker: existing };
      }
      return { ok: false, reason: 'send marker exists', marker: existing || null };
    }

    awaitTestBarrier('after-send-marker', jobId, itemId);

    // Re-read after marker create; job must still be ours.
    const latest = loadJob(jobId);
    if (!latest || !['running', 'queued'].includes(latest.status)) {
      // Marker already says send — never resend; leave unknown for a person.
      return { ok: false, reason: 'job not runnable after marker', markerCreated: true };
    }
    const latestItem = (latest.items || []).find((it) => it.id === itemId);
    if (!latestItem || latestItem.status !== 'preparing' ||
        latestItem.claimToken !== String(claimToken || '')) {
      return { ok: false, reason: 'claim lost after marker', markerCreated: true };
    }

    const now = new Date().toISOString();
    latestItem.status = 'sending';
    latestItem.sentAt = now;
    latestItem.sendIntentAt = now;
    latestItem.sendMarker = true;
    delete latestItem.claimToken;
    latest.updatedAt = now;
    saveJob(latest);
    releaseClaimFile(jobId, itemId, claimToken);
    return { ok: true, job: latest, item: latestItem };
  }

  /**
   * Atomically cancel a queued/preparing item (stop or batch halt).
   * Creates permanent cancel marker first so a concurrent send intent fails.
   */
  function cancelItem(jobId, itemId, reason) {
    const marker = createItemMarker(jobId, itemId, 'cancel', {
      reason: reason || 'Stopped',
    });
    if (!marker.ok) {
      const existing = marker.existing;
      if (existing && existing.kind === 'send') {
        return { ok: false, reason: 'already sending', alreadySent: true, marker: existing };
      }
      // cancel already present
      return { ok: true, already: true, marker: existing };
    }

    const job = loadJob(jobId);
    if (!job) return { ok: true, markerCreated: true };
    const item = (job.items || []).find((it) => it.id === itemId);
    if (item && (item.status === 'queued' || item.status === 'preparing')) {
      item.status = 'skipped';
      item.reason = reason || 'Stopped';
      delete item.claimToken;
      job.updatedAt = new Date().toISOString();
      saveJob(job);
      releaseClaimFile(jobId, itemId, null);
    }
    return { ok: true, job: job, markerCreated: true };
  }

  function releaseItemClaim(jobId, itemId, claimToken, patch) {
    const job = loadJob(jobId);
    if (!job) return { ok: false, reason: 'job missing' };
    const item = (job.items || []).find((it) => it.id === itemId);
    if (!item) return { ok: false, reason: 'item missing' };
    if (item.claimToken && item.claimToken !== String(claimToken || '')) {
      return { ok: false, reason: 'claim not held' };
    }
    // Recheck skip / soft release must not clear a send marker; for preparing
    // without a send marker, plant a cancel so nobody else can send this attempt.
    // (A later human-confirmed new job uses a new job id → new marker path.)
    if (patch && (patch.status === 'skipped' || patch.status === 'failed')) {
      createItemMarker(jobId, itemId, 'cancel', {
        reason: patch.reason || 'released',
        fromRelease: true,
      });
    }
    Object.assign(item, patch || {});
    delete item.claimToken;
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    releaseClaimFile(jobId, itemId, claimToken);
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
      return due <= now + 30000;
    });
  }

  return {
    root,
    markersDir,
    claimsDir,
    barrierDir,
    processLockFile,
    tryAcquireProcessLock,
    releaseProcessLock,
    readProcessLock,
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
    cancelItem,
    releaseItemClaim,
    readItemMarker,
    createItemMarker,
    releaseClaimFile,
    rememberIdempotency,
    lookupIdempotency,
    appendAudit,
    readRecentAudit,
    upsertWake,
    dueWakeRecords,
    getWake,
    saveWake,
    awaitTestBarrier,
  };
}

module.exports = { createStore, atomicWrite, ensureDir, processStarttime, processIsAlive };
