'use strict';

/**
 * Transactional firmware state store (node:sqlite).
 *
 * Single source of truth for jobs, items, console locks, idempotency, plans,
 * and wakes. Every mutation uses BEGIN IMMEDIATE + conditional UPDATEs
 * (expected status/version). Whole-job overwrite saves are not used for
 * live transitions.
 *
 * Durability: journal_mode=DELETE, synchronous=FULL, busy_timeout set.
 * DELETE+FULL keeps a single committed snapshot on disk before any network
 * send (the send-intent commit is the point of no return). WAL is not used
 * so a crash never leaves an uncheckpointed WAL as a second truth source.
 *
 * Legacy JSON/marker/claim files under firmware/ are left untouched and are
 * never resumed — live updates were never enabled in production.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (_) { /* best effort */ }
}

function nowIso() {
  return new Date().toISOString();
}

function safeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function processStarttime(pid) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) return null;
    const rest = stat.slice(closeParen + 2).split(' ');
    const st = rest[19];
    return st != null ? String(st) : null;
  } catch {
    return null;
  }
}

function processIsAlive(pid, expectedStarttime) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); } catch { return false; }
  if (expectedStarttime == null || expectedStarttime === '') return true;
  const st = processStarttime(pid);
  if (st == null) return true;
  return st === String(expectedStarttime);
}

function summarizeItems(items) {
  const list = items || [];
  return {
    succeeded: list.filter((i) => i.status === 'succeeded').length,
    failed: list.filter((i) => i.status === 'failed').length,
    unknown: list.filter((i) => i.status === 'unknown').length,
    skipped: list.filter((i) => i.status === 'skipped').length,
    total: list.length,
  };
}

/** Test-only sync pause. Production code never passes hooks.pause. */
function invokePause(hooks, step, detail) {
  if (hooks && typeof hooks.pause === 'function') {
    hooks.pause(step, detail || {});
  }
}

const META_NAME = 'firmware.store-meta.json';
const DB_NAME = 'firmware.sqlite';

function firmwarePaths(cfg) {
  const root = (cfg && cfg.firmwareDir) || path.join((cfg && cfg.dataDir) || '.', 'firmware');
  return {
    root: root,
    dbPath: path.join(root, DB_NAME),
    metaPath: path.join(root, META_NAME),
  };
}

/**
 * @returns {{ ok: true, missing: true, meta: null }
 *         | { ok: true, missing: false, meta: object }
 *         | { ok: false, corrupt: true, meta: null }}
 */
function readStoreMetaResult(metaPath) {
  try {
    if (!fs.existsSync(metaPath)) return { ok: true, missing: true, meta: null };
  } catch (err) {
    return { ok: false, corrupt: true, meta: null, reason: String(err && err.message || err) };
  }
  try {
    const raw = fs.readFileSync(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, corrupt: true, meta: null, reason: 'meta is not a JSON object' };
    }
    return { ok: true, missing: false, meta: parsed };
  } catch (err) {
    return {
      ok: false,
      corrupt: true,
      meta: null,
      reason: String(err && err.message || err),
    };
  }
}

function readStoreMeta(metaPath) {
  const result = readStoreMetaResult(metaPath);
  return result.ok ? result.meta : null;
}

function writeStoreMeta(metaPath, patch) {
  const prev = readStoreMeta(metaPath) || {};
  const next = Object.assign({}, prev, patch || {}, { updatedAt: nowIso() });
  atomicWrite(metaPath, next);
  return next;
}

/**
 * Acknowledge a missing store after prior use so a fresh DB may be created.
 * Never deletes or recreates a damaged file — only clears the missing gate.
 */
function acknowledgeMissingStore(cfg) {
  const paths = firmwarePaths(cfg);
  ensureDir(paths.root);
  writeStoreMeta(paths.metaPath, {
    initialized: false,
    missingAcknowledged: true,
    acknowledgedMissingAt: nowIso(),
  });
  return { ok: true, metaPath: paths.metaPath };
}

/**
 * Open the firmware store without throwing. Never deletes/replaces a damaged DB.
 */
function tryOpenStore(cfg, options) {
  options = options || {};
  const paths = firmwarePaths(cfg);
  try {
    ensureDir(paths.root);
  } catch (err) {
    return {
      ok: false,
      error: 'firmware store directory unavailable',
      reason: String(err && err.message || err),
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  const metaResult = readStoreMetaResult(paths.metaPath);
  let st = null;
  try {
    st = fs.existsSync(paths.dbPath) ? fs.lstatSync(paths.dbPath) : null;
  } catch (err) {
    return {
      ok: false,
      error: 'firmware store is unreadable',
      reason: String(err && err.message || err),
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  if (st && st.isDirectory()) {
    return {
      ok: false,
      error: 'firmware store path is a directory',
      reason: 'firmware.sqlite is a directory; refusing to open or replace it',
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  if (!st) {
    // Meta present but corrupt → unavailable (do not silently create an empty DB).
    if (!metaResult.ok && metaResult.corrupt) {
      return {
        ok: false,
        error: 'firmware store meta is corrupt',
        reason: metaResult.reason || 'firmware.store-meta.json is present but unreadable',
        dbPath: paths.dbPath,
        metaPath: paths.metaPath,
      };
    }
    const meta = metaResult.meta;
    if (meta && meta.initialized && !meta.missingAcknowledged) {
      return {
        ok: false,
        error: 'firmware store is missing after prior use',
        reason: 'An unresolved firmware job may have been lost. An operator must acknowledge before a new store is created.',
        dbPath: paths.dbPath,
        metaPath: paths.metaPath,
      };
    }
    // Both DB and meta missing (or meta acknowledges missing) → first run OK.
  }

  const meta = metaResult.ok ? metaResult.meta : null;

  let db;
  try {
    db = new DatabaseSync(paths.dbPath);
  } catch (err) {
    return {
      ok: false,
      error: 'firmware store cannot be opened',
      reason: String(err && err.message || err),
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  try {
    try { fs.chmodSync(paths.dbPath, 0o600); } catch (_) { /* best effort */ }
    db.exec('PRAGMA busy_timeout = 8000;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA journal_mode = DELETE;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.prepare('SELECT 1 AS ok').get();
  } catch (err) {
    try { db.close(); } catch (_) { /* ignore */ }
    return {
      ok: false,
      error: 'firmware store is corrupt or unreadable',
      reason: String(err && err.message || err),
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  let store;
  try {
    store = buildStore(db, paths, options);
  } catch (err) {
    try { db.close(); } catch (_) { /* ignore */ }
    return {
      ok: false,
      error: 'firmware store failed to initialize',
      reason: String(err && err.message || err),
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  try {
    writeStoreMeta(paths.metaPath, {
      initialized: true,
      initializedAt: (meta && meta.initializedAt) || nowIso(),
      missingAcknowledged: false,
    });
  } catch (err) {
    try { store.close(); } catch (_) { /* ignore */ }
    return {
      ok: false,
      error: 'firmware store meta cannot be written',
      reason: String(err && err.message || err),
      dbPath: paths.dbPath,
      metaPath: paths.metaPath,
    };
  }

  return {
    ok: true,
    store: store,
    dbPath: paths.dbPath,
    metaPath: paths.metaPath,
  };
}

function createStore(cfg, options) {
  const opened = tryOpenStore(cfg, options);
  if (!opened.ok) {
    const err = new Error(opened.error + (opened.reason ? ': ' + opened.reason : ''));
    err.code = 'FIRMWARE_STORE_UNAVAILABLE';
    err.reason = opened.reason;
    throw err;
  }
  return opened.store;
}

function buildStore(db, paths, options) {
  options = options || {};
  // hooks.pause is injectable only via this options object (tests). It is NOT
  // read from environment variables — production env cannot enable pauses.
  const hooks = options.hooks || options.testHooks || null;
  const root = paths.root;
  const dbPath = paths.dbPath;

  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1,
      demo INTEGER NOT NULL DEFAULT 0,
      user_key TEXT,
      user_json TEXT,
      idempotency_key TEXT,
      request_hash TEXT,
      site_id TEXT,
      site_name TEXT,
      host_id TEXT NOT NULL,
      internal_reference TEXT,
      status TEXT NOT NULL,
      stop_requested INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      summary_json TEXT
    );

    CREATE TABLE IF NOT EXISTS items (
      job_id TEXT NOT NULL,
      id TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      position INTEGER NOT NULL DEFAULT 0,
      name TEXT,
      model TEXT,
      mac TEXT NOT NULL,
      fw_version TEXT,
      target_version TEXT,
      type TEXT,
      is_gateway INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      reason TEXT,
      claim_token TEXT,
      claimed_at TEXT,
      sent_at TEXT,
      send_intent_at TEXT,
      observed_version TEXT,
      worker_pid INTEGER,
      worker_starttime TEXT,
      PRIMARY KEY (job_id, id),
      FOREIGN KEY (job_id) REFERENCES jobs(id)
    );

    CREATE TABLE IF NOT EXISTS console_locks (
      host_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      unresolved INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS active_device_macs (
      mac TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      item_id TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      user_key TEXT,
      demo INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS idempotency (
      user_key TEXT NOT NULL,
      idem_key TEXT NOT NULL,
      job_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (user_key, idem_key)
    );

    CREATE TABLE IF NOT EXISTS wakes (
      job_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      due_at TEXT NOT NULL,
      PRIMARY KEY (job_id, kind)
    );

    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS worker_lock (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      pid INTEGER NOT NULL,
      starttime TEXT,
      token TEXT NOT NULL,
      acquired_at TEXT NOT NULL
    );
  `);

  // Migrate older DBs that predate worker ownership columns.
  (function migrateItemWorkerColumns() {
    const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
    if (!cols.includes('worker_pid')) {
      db.exec('ALTER TABLE items ADD COLUMN worker_pid INTEGER');
    }
    if (!cols.includes('worker_starttime')) {
      db.exec('ALTER TABLE items ADD COLUMN worker_starttime TEXT');
    }
  })();

  let closed = false;

  function withImmediate(fn) {
    if (closed) {
      const err = new Error('firmware store is closed');
      err.code = 'STORE_CLOSED';
      throw err;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
      throw err;
    }
  }

  function rowToItem(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      model: row.model,
      mac: row.mac,
      version: row.fw_version,
      targetVersion: row.target_version,
      type: row.type,
      isGateway: !!row.is_gateway,
      status: row.status,
      reason: row.reason || undefined,
      claimToken: row.claim_token || undefined,
      claimedAt: row.claimed_at || undefined,
      sentAt: row.sent_at || undefined,
      sendIntentAt: row.send_intent_at || undefined,
      observedVersion: row.observed_version || undefined,
      workerPid: row.worker_pid != null ? row.worker_pid : undefined,
      workerStarttime: row.worker_starttime || undefined,
      versionNum: row.version,
      position: row.position,
    };
  }

  function rowToJob(row, items) {
    if (!row) return null;
    let user = null;
    try { user = row.user_json ? JSON.parse(row.user_json) : null; } catch { user = null; }
    let summary = null;
    try { summary = row.summary_json ? JSON.parse(row.summary_json) : null; } catch { summary = null; }
    const itemList = items || loadItems(row.id);
    return {
      id: row.id,
      version: row.version,
      demo: !!row.demo,
      userKey: row.user_key,
      user: user,
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      siteId: row.site_id,
      siteName: row.site_name,
      hostId: row.host_id,
      internalReference: row.internal_reference,
      status: row.status,
      stopRequested: !!row.stop_requested,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      summary: summary || summarizeItems(itemList),
      items: itemList,
    };
  }

  function loadItems(jobId) {
    return db.prepare(
      'SELECT * FROM items WHERE job_id = ? ORDER BY position ASC, id ASC'
    ).all(jobId).map(rowToItem);
  }

  function loadJobRow(jobId) {
    return db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) || null;
  }

  function loadJob(id) {
    const row = loadJobRow(id);
    if (!row) return null;
    return rowToJob(row);
  }

  function listJobs() {
    return db.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all()
      .map((row) => rowToJob(row));
  }

  function bumpJob(jobId) {
    db.prepare(
      'UPDATE jobs SET version = version + 1, updated_at = ? WHERE id = ?'
    ).run(nowIso(), jobId);
  }

  function setJobSummary(jobId) {
    const items = loadItems(jobId);
    const summary = summarizeItems(items);
    db.prepare('UPDATE jobs SET summary_json = ? WHERE id = ?')
      .run(JSON.stringify(summary), jobId);
    return summary;
  }

  /**
   * Seed / test helper — inserts a full job in one transaction.
   * Live confirm path must use createConfirmedJob instead.
   */
  function nn(v, fallback) {
    return v === undefined ? (fallback === undefined ? null : fallback) : v;
  }

  function saveJob(job) {
    return withImmediate(() => {
      const existing = loadJobRow(job.id);
      const hostId = nn(job.hostId, '');
      if (existing) {
        db.prepare('DELETE FROM active_device_macs WHERE job_id = ?').run(job.id);
        db.prepare('DELETE FROM items WHERE job_id = ?').run(job.id);
        db.prepare(`
          UPDATE jobs SET version = version + 1, demo = ?, user_key = ?, user_json = ?,
            idempotency_key = ?, request_hash = ?, site_id = ?, site_name = ?, host_id = ?,
            internal_reference = ?, status = ?, stop_requested = ?, updated_at = ?, summary_json = ?
          WHERE id = ?
        `).run(
          job.demo ? 1 : 0,
          nn(job.userKey),
          job.user ? JSON.stringify(job.user) : null,
          nn(job.idempotencyKey),
          nn(job.requestHash),
          nn(job.siteId),
          nn(job.siteName),
          hostId,
          nn(job.internalReference),
          nn(job.status, 'running'),
          job.stopRequested ? 1 : 0,
          nn(job.updatedAt, nowIso()),
          job.summary ? JSON.stringify(job.summary) : null,
          job.id
        );
      } else {
        db.prepare(`
          INSERT INTO jobs (
            id, version, demo, user_key, user_json, idempotency_key, request_hash,
            site_id, site_name, host_id, internal_reference, status, stop_requested,
            created_at, updated_at, summary_json
          ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          job.id,
          job.demo ? 1 : 0,
          nn(job.userKey),
          job.user ? JSON.stringify(job.user) : null,
          nn(job.idempotencyKey),
          nn(job.requestHash),
          nn(job.siteId),
          nn(job.siteName),
          hostId,
          nn(job.internalReference),
          nn(job.status, 'running'),
          job.stopRequested ? 1 : 0,
          nn(job.createdAt, nowIso()),
          nn(job.updatedAt, nowIso()),
          job.summary ? JSON.stringify(job.summary) : null
        );
      }
      (job.items || []).forEach((it, idx) => {
        db.prepare(`
          INSERT INTO items (
            job_id, id, version, position, name, model, mac, fw_version, target_version,
            type, is_gateway, status, reason, claim_token, claimed_at, sent_at,
            send_intent_at, observed_version
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          job.id, it.id, idx, nn(it.name), nn(it.model), nn(it.mac, ''),
          nn(it.version), nn(it.targetVersion), nn(it.type),
          it.isGateway ? 1 : 0, nn(it.status, 'queued'), nn(it.reason),
          nn(it.claimToken), nn(it.claimedAt), nn(it.sentAt),
          nn(it.sendIntentAt), nn(it.observedVersion)
        );
        if (['queued', 'preparing', 'sending', 'accepted', 'updating'].includes(it.status) && it.mac) {
          try {
            db.prepare(
              'INSERT INTO active_device_macs (mac, job_id, item_id) VALUES (?, ?, ?)'
            ).run(String(it.mac).toLowerCase(), job.id, it.id);
          } catch (_) { /* unique — test seed may conflict */ }
        }
      });
      return loadJob(job.id);
    });
  }

  function savePlan(plan) {
    const id = plan.id || crypto.randomBytes(16).toString('hex');
    plan.id = id;
    db.prepare(`
      INSERT OR REPLACE INTO plans (id, user_key, demo, payload_json, expires_at, consumed)
      VALUES (?, ?, ?, ?, ?, 0)
    `).run(
      id,
      plan.userKey || null,
      plan.demo ? 1 : 0,
      JSON.stringify(plan),
      plan.expiresAt || nowIso()
    );
    return plan;
  }

  function loadPlan(id) {
    const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(safeId(id) === id ? id : '');
    if (!row || row.consumed) return null;
    try {
      return JSON.parse(row.payload_json);
    } catch {
      return null;
    }
  }

  function consumePlan(id) {
    const info = db.prepare(
      'UPDATE plans SET consumed = 1 WHERE id = ? AND consumed = 0'
    ).run(id);
    return info.changes > 0;
  }

  function lookupIdempotency(userKey, idemKey) {
    const row = db.prepare(
      'SELECT * FROM idempotency WHERE user_key = ? AND idem_key = ?'
    ).get(userKey, idemKey);
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) return null;
    return { jobId: row.job_id, requestHash: row.request_hash };
  }

  function rememberIdempotency(userKey, idemKey, jobId, requestHash) {
    db.prepare(`
      INSERT OR REPLACE INTO idempotency (user_key, idem_key, job_id, request_hash, at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      userKey, idemKey, jobId, requestHash, nowIso(),
      new Date(Date.now() + 24 * 3600 * 1000).toISOString()
    );
  }

  /**
   * Single transaction: idempotency + consume plan + console lock + create job.
   * Uniqueness: one active/unresolved lock per host; one active MAC globally.
   */
  function createConfirmedJob(input) {
    invokePause(hooks, 'before_confirm_commit', { hostId: input.hostId });
    const created = withImmediate(() => {
      const existingIdem = lookupIdempotency(input.userKey, input.idempotencyKey);
      if (existingIdem) {
        if (existingIdem.requestHash !== input.requestHash) {
          return { ok: false, status: 409, error: 'idempotency key reused with different content' };
        }
        const job = loadJob(existingIdem.jobId);
        return { ok: true, status: 202, job: job, idempotent: true };
      }

      const planRow = db.prepare('SELECT * FROM plans WHERE id = ?').get(input.planId);
      if (!planRow || planRow.consumed) {
        return { ok: false, status: 404, error: 'plan not found or expired' };
      }
      if (planRow.user_key && planRow.user_key !== input.userKey) {
        return { ok: false, status: 404, error: 'plan not found or expired' };
      }
      if (new Date(planRow.expires_at).getTime() < Date.now()) {
        return { ok: false, status: 410, error: 'plan expired' };
      }
      let plan;
      try { plan = JSON.parse(planRow.payload_json); } catch {
        return { ok: false, status: 404, error: 'plan not found or expired' };
      }
      if (plan.demo) {
        return { ok: false, status: 409, error: 'demo plan cannot be used live' };
      }

      const lock = db.prepare('SELECT * FROM console_locks WHERE host_id = ?').get(input.hostId);
      if (lock) {
        const other = loadJobRow(lock.job_id);
        const active = other && ['running', 'queued', 'stopping'].includes(other.status);
        if (active || lock.unresolved) {
          return {
            ok: false,
            status: 409,
            error: 'console already has an active or unresolved firmware job',
            existingJobId: lock.job_id,
          };
        }
        db.prepare('DELETE FROM console_locks WHERE host_id = ?').run(input.hostId);
      }

      const activeCount = db.prepare(
        "SELECT COUNT(*) AS n FROM jobs WHERE status IN ('running','queued','stopping')"
      ).get().n;
      if (activeCount >= (input.maxActiveConsoles || 3)) {
        return { ok: false, status: 429, error: 'too many active console update jobs' };
      }

      const chosen = input.items || [];
      for (const it of chosen) {
        const mac = String(it.mac || '').toLowerCase();
        if (!mac) continue;
        const clash = db.prepare('SELECT * FROM active_device_macs WHERE mac = ?').get(mac);
        if (clash) {
          return {
            ok: false,
            status: 409,
            error: 'device already in an active firmware job',
            existingJobId: clash.job_id,
            mac: mac,
          };
        }
      }

      const jobId = input.jobId || crypto.randomBytes(12).toString('hex');
      const ts = nowIso();
      db.prepare(`
        INSERT INTO jobs (
          id, version, demo, user_key, user_json, idempotency_key, request_hash,
          site_id, site_name, host_id, internal_reference, status, stop_requested,
          created_at, updated_at, summary_json
        ) VALUES (?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'running', 0, ?, ?, ?)
      `).run(
        jobId,
        input.userKey,
        input.user ? JSON.stringify(input.user) : null,
        input.idempotencyKey,
        input.requestHash,
        plan.siteId || input.siteId || null,
        plan.siteName || input.siteName || null,
        input.hostId,
        plan.internalReference || input.internalReference || null,
        ts, ts,
        JSON.stringify(summarizeItems(chosen.map((c) => ({ status: 'queued' }))))
      );

      chosen.forEach((it, idx) => {
        db.prepare(`
          INSERT INTO items (
            job_id, id, version, position, name, model, mac, fw_version, target_version,
            type, is_gateway, status
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')
        `).run(
          jobId, it.id, idx, it.name || null, it.model || null,
          String(it.mac || '').toLowerCase(), it.version || null, it.targetVersion || null,
          it.type || null, it.isGateway ? 1 : 0
        );
        db.prepare(
          'INSERT INTO active_device_macs (mac, job_id, item_id) VALUES (?, ?, ?)'
        ).run(String(it.mac || '').toLowerCase(), jobId, it.id);
      });

      db.prepare(
        'INSERT INTO console_locks (host_id, job_id, unresolved, at) VALUES (?, ?, 0, ?)'
      ).run(input.hostId, jobId, ts);

      db.prepare('UPDATE plans SET consumed = 1 WHERE id = ? AND consumed = 0').run(input.planId);
      rememberIdempotency(input.userKey, input.idempotencyKey, jobId, input.requestHash);

      db.prepare(
        'INSERT OR REPLACE INTO wakes (job_id, kind, due_at) VALUES (?, ?, ?)'
      ).run(jobId, 'execute', new Date(Date.now() + 100).toISOString());

      return { ok: true, status: 202, job: loadJob(jobId) };
    });
    if (created.ok && !created.idempotent) {
      invokePause(hooks, 'after_confirm_commit', {
        jobId: created.job && created.job.id,
        hostId: input.hostId,
      });
    }
    return created;
  }

  function acquireConsoleLock(hostId, jobId) {
    // Compatibility wrapper — prefer createConfirmedJob for live confirms.
    return withImmediate(() => {
      const lock = db.prepare('SELECT * FROM console_locks WHERE host_id = ?').get(hostId);
      if (lock && lock.job_id !== jobId) {
        const other = loadJobRow(lock.job_id);
        const active = other && ['running', 'queued', 'stopping'].includes(other.status);
        if (active || lock.unresolved) {
          return { ok: false, existingJobId: lock.job_id, unresolved: !!lock.unresolved };
        }
      }
      db.prepare(
        'INSERT OR REPLACE INTO console_locks (host_id, job_id, unresolved, at) VALUES (?, ?, 0, ?)'
      ).run(hostId, jobId, nowIso());
      return { ok: true };
    });
  }

  function releaseConsoleLock(hostId, jobId, opts) {
    opts = opts || {};
    withImmediate(() => {
      const cur = db.prepare('SELECT * FROM console_locks WHERE host_id = ?').get(hostId);
      if (!cur || (jobId && cur.job_id !== jobId)) return;
      if (opts.unresolved) {
        db.prepare(
          'UPDATE console_locks SET unresolved = 1, at = ? WHERE host_id = ?'
        ).run(nowIso(), hostId);
      } else {
        db.prepare('DELETE FROM console_locks WHERE host_id = ?').run(hostId);
      }
    });
  }

  function getLocks() {
    const rows = db.prepare('SELECT * FROM console_locks').all();
    const consoles = {};
    rows.forEach((r) => {
      consoles[r.host_id] = { jobId: r.job_id, at: r.at, unresolved: !!r.unresolved };
    });
    return { consoles: consoles };
  }

  /**
   * Claim queued → preparing. Conditional; fails if stop requested or not queued.
   */
  function claimItemForSend(jobId, itemId, claimToken) {
    // Pause OUTSIDE the transaction so Stop/siblings are not blocked on the DB lock.
    invokePause(hooks, 'before_claim_write', { jobId: jobId, itemId: itemId });
    const result = withImmediate(() => {
      const job = loadJobRow(jobId);
      if (!job || !['running', 'queued'].includes(job.status) || job.stop_requested) {
        return { ok: false, reason: 'job not runnable' };
      }
      const item = db.prepare(
        'SELECT * FROM items WHERE job_id = ? AND id = ?'
      ).get(jobId, itemId);
      if (!item) return { ok: false, reason: 'item missing' };
      if (item.status !== 'queued') {
        return { ok: false, reason: 'item not queued', status: item.status };
      }
      const workerPid = process.pid;
      const workerStart = processStarttime(process.pid);
      const info = db.prepare(`
        UPDATE items SET status = 'preparing', claim_token = ?, claimed_at = ?,
          worker_pid = ?, worker_starttime = ?, version = version + 1
        WHERE job_id = ? AND id = ? AND status = 'queued'
          AND EXISTS (
            SELECT 1 FROM jobs j
            WHERE j.id = ? AND j.status IN ('running','queued') AND j.stop_requested = 0
          )
      `).run(
        String(claimToken || ''), nowIso(), workerPid, workerStart,
        jobId, itemId, jobId
      );
      if (info.changes !== 1) {
        return { ok: false, reason: 'claim lost or superseded' };
      }
      bumpJob(jobId);
      return { ok: true, job: loadJob(jobId), item: rowToItem(
        db.prepare('SELECT * FROM items WHERE job_id = ? AND id = ?').get(jobId, itemId)
      ) };
    });
    if (result.ok) invokePause(hooks, 'after_claim', { jobId: jobId, itemId: itemId });
    return result;
  }

  /**
   * Point of no return: preparing → sending in one committed transaction.
   * Requires job running, stop_requested=0, and matching claim token.
   */
  function confirmSendIntent(jobId, itemId, claimToken) {
    invokePause(hooks, 'before_intent', { jobId: jobId, itemId: itemId });
    const result = withImmediate(() => {
      const job = loadJobRow(jobId);
      if (!job || !['running', 'queued'].includes(job.status) || job.stop_requested) {
        return { ok: false, reason: job && job.stop_requested ? 'stopped' : 'job not runnable' };
      }
      const item = db.prepare(
        'SELECT * FROM items WHERE job_id = ? AND id = ?'
      ).get(jobId, itemId);
      if (!item) return { ok: false, reason: 'item missing' };
      if (item.status !== 'preparing' || item.claim_token !== String(claimToken || '')) {
        return { ok: false, reason: 'claim lost or superseded', status: item && item.status };
      }

      const ts = nowIso();
      const info = db.prepare(`
        UPDATE items SET
          status = 'sending',
          sent_at = ?,
          send_intent_at = ?,
          claim_token = NULL,
          version = version + 1
        WHERE job_id = ? AND id = ? AND status = 'preparing' AND claim_token = ?
          AND EXISTS (
            SELECT 1 FROM jobs j
            WHERE j.id = ? AND j.status IN ('running','queued') AND j.stop_requested = 0
          )
      `).run(ts, ts, jobId, itemId, String(claimToken || ''), jobId);

      if (info.changes !== 1) {
        return { ok: false, reason: 'intent rejected' };
      }
      bumpJob(jobId);
      const full = loadJob(jobId);
      return {
        ok: true,
        job: full,
        item: (full.items || []).find((i) => i.id === itemId),
      };
    });
    if (result.ok) invokePause(hooks, 'after_intent', { jobId: jobId, itemId: itemId });
    return result;
  }

  /**
   * Soft-release preparing (recheck skip) — only if still preparing with token.
   * Plants skipped; removes active MAC so a future job can use the device.
   */
  function releaseItemClaim(jobId, itemId, claimToken, patch) {
    return withImmediate(() => {
      const item = db.prepare(
        'SELECT * FROM items WHERE job_id = ? AND id = ?'
      ).get(jobId, itemId);
      if (!item) return { ok: false, reason: 'item missing' };
      if (item.claim_token && item.claim_token !== String(claimToken || '')) {
        return { ok: false, reason: 'claim not held' };
      }
      if (item.status !== 'preparing' && item.status !== 'queued') {
        return { ok: false, reason: 'not releasable', status: item.status };
      }
      const nextStatus = (patch && patch.status) || 'skipped';
      const reason = (patch && patch.reason) || null;
      db.prepare(`
        UPDATE items SET status = ?, reason = ?, claim_token = NULL, version = version + 1
        WHERE job_id = ? AND id = ? AND status IN ('queued','preparing')
      `).run(nextStatus, reason, jobId, itemId);
      if (nextStatus === 'skipped' || nextStatus === 'failed') {
        db.prepare(
          'DELETE FROM active_device_macs WHERE job_id = ? AND item_id = ?'
        ).run(jobId, itemId);
      }
      bumpJob(jobId);
      setJobSummary(jobId);
      return { ok: true, job: loadJob(jobId) };
    });
  }

  /**
   * Stop in one transaction.
   * - queued/preparing → skipped (can never send)
   * - if any sending/accepted/updating → status 'stopping' (not 'stopped')
   * - else → 'stopped'
   */
  function stopJob(jobId, reason) {
    invokePause(hooks, 'before_stop', { jobId: jobId });
    const result = withImmediate(() => {
      const job = loadJobRow(jobId);
      if (!job) return { ok: false, reason: 'job missing' };

      // Idempotent: already terminal → report stopped without reviving.
      if (['stopped', 'succeeded', 'failed', 'dismissed'].includes(job.status)) {
        return {
          ok: true,
          status: job.status === 'stopped' || job.stop_requested ? 'stopped' : job.status,
          stopping: false,
          stopped: true,
          job: loadJob(jobId),
          summary: setJobSummary(jobId),
        };
      }

      db.prepare(
        'UPDATE jobs SET stop_requested = 1, version = version + 1, updated_at = ? WHERE id = ?'
      ).run(nowIso(), jobId);

      db.prepare(`
        UPDATE items SET status = 'skipped', reason = ?, claim_token = NULL,
          worker_pid = NULL, worker_starttime = NULL, version = version + 1
        WHERE job_id = ? AND status IN ('queued','preparing')
      `).run(reason || 'Stopped by user', jobId);

      // Free MACs for skipped items.
      const skipped = db.prepare(
        "SELECT id FROM items WHERE job_id = ? AND status = 'skipped'"
      ).all(jobId);
      skipped.forEach((s) => {
        db.prepare(
          'DELETE FROM active_device_macs WHERE job_id = ? AND item_id = ?'
        ).run(jobId, s.id);
      });

      const inFlight = db.prepare(`
        SELECT COUNT(*) AS n FROM items
        WHERE job_id = ? AND status IN ('sending','accepted','updating')
      `).get(jobId).n;

      const nextStatus = inFlight > 0 ? 'stopping' : 'stopped';
      db.prepare(
        'UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?'
      ).run(nextStatus, nowIso(), jobId);
      const summary = setJobSummary(jobId);

      if (nextStatus === 'stopped') {
        // Console lock can clear unless unresolved unknowns remain.
        const unk = db.prepare(
          "SELECT COUNT(*) AS n FROM items WHERE job_id = ? AND status = 'unknown'"
        ).get(jobId).n;
        if (unk > 0) {
          db.prepare(
            'UPDATE console_locks SET unresolved = 1, at = ? WHERE host_id = ? AND job_id = ?'
          ).run(nowIso(), job.host_id, jobId);
        } else {
          db.prepare(
            'DELETE FROM console_locks WHERE host_id = ? AND job_id = ? AND unresolved = 0'
          ).run(job.host_id, jobId);
        }
      }

      return {
        ok: true,
        status: nextStatus,
        stopping: nextStatus === 'stopping',
        stopped: nextStatus === 'stopped',
        job: loadJob(jobId),
        summary: summary,
      };
    });
    if (result.ok) invokePause(hooks, 'after_stop', { jobId: jobId, status: result.status });
    return result;
  }

  /** @deprecated use stopJob — kept for older call sites during transition */
  function cancelItem(jobId, itemId, reason) {
    return withImmediate(() => {
      const info = db.prepare(`
        UPDATE items SET status = 'skipped', reason = ?, claim_token = NULL, version = version + 1
        WHERE job_id = ? AND id = ? AND status IN ('queued','preparing')
      `).run(reason || 'Stopped', jobId, itemId);
      if (info.changes === 1) {
        db.prepare(
          'DELETE FROM active_device_macs WHERE job_id = ? AND item_id = ?'
        ).run(jobId, itemId);
        bumpJob(jobId);
        setJobSummary(jobId);
      }
      return { ok: info.changes === 1, job: loadJob(jobId) };
    });
  }

  /**
   * Record outcome after the network request. Only from status=sending.
   * Never revives skipped siblings or a stopped/stopping job back to running.
   */
  function recordSendResult(jobId, itemId, outcome) {
    const result = typeof outcome === 'string'
      ? { outcome: outcome }
      : (outcome || {});
    const kind = result.outcome || 'unknown';
    invokePause(hooks, 'before_result_save', { jobId: jobId, itemId: itemId, outcome: kind });
    const out = withImmediate(() => {
      const item = db.prepare(
        'SELECT * FROM items WHERE job_id = ? AND id = ?'
      ).get(jobId, itemId);
      if (!item || item.status !== 'sending') {
        return { ok: false, reason: 'not sending', status: item && item.status };
      }

      // Isolate late results: only this job's sending item; never touch other jobs' MACs.
      const jobRow = loadJobRow(jobId);
      if (!jobRow || jobRow.status === 'dismissed') {
        return { ok: false, reason: 'job dismissed or missing', status: jobRow && jobRow.status };
      }

      if (kind === 'accepted') {
        db.prepare(`
          UPDATE items SET status = 'accepted', worker_pid = NULL, worker_starttime = NULL,
            version = version + 1
          WHERE job_id = ? AND id = ? AND status = 'sending'
        `).run(jobId, itemId);
      } else if (kind === 'failed') {
        db.prepare(`
          UPDATE items SET status = 'failed', reason = ?, version = version + 1
          WHERE job_id = ? AND id = ? AND status = 'sending'
        `).run(result.reason || 'Update rejected', jobId, itemId);
        db.prepare(`
          UPDATE items SET status = 'skipped', reason = ?, claim_token = NULL,
            worker_pid = NULL, worker_starttime = NULL, version = version + 1
          WHERE job_id = ? AND status IN ('queued','preparing')
        `).run('Stopped after failure', jobId);
        db.prepare(
          "DELETE FROM active_device_macs WHERE job_id = ? AND item_id IN (SELECT id FROM items WHERE job_id = ? AND status = 'skipped')"
        ).run(jobId, jobId);
      } else {
        // unknown — keep worker_pid until clearItemWorker so dismiss can see a live owner
        db.prepare(`
          UPDATE items SET status = 'unknown', reason = ?, version = version + 1
          WHERE job_id = ? AND id = ? AND status = 'sending'
        `).run(
          result.reason || 'No confirmation from controller',
          jobId, itemId
        );
        db.prepare(`
          UPDATE items SET status = 'skipped', reason = ?, claim_token = NULL,
            worker_pid = NULL, worker_starttime = NULL, version = version + 1
          WHERE job_id = ? AND status IN ('queued','preparing')
        `).run('Stopped after unknown result — confirm in UniFi before a new job', jobId);
        db.prepare(
          "DELETE FROM active_device_macs WHERE job_id = ? AND item_id IN (SELECT id FROM items WHERE job_id = ? AND status IN ('skipped','unknown','failed','succeeded'))"
        ).run(jobId, jobId);
        const job = loadJobRow(jobId);
        if (job) {
          db.prepare(
            'UPDATE console_locks SET unresolved = 1, at = ? WHERE host_id = ? AND job_id = ?'
          ).run(nowIso(), job.host_id, jobId);
          // Do not set running — keep stopped/stopping/failed as-is; if still
          // running, mark failed so we never continue the batch.
          if (['running', 'queued'].includes(job.status)) {
            db.prepare(
              "UPDATE jobs SET status = 'failed', updated_at = ? WHERE id = ?"
            ).run(nowIso(), jobId);
          }
        }
      }

      // Never move stopping/stopped back to running.
      const jobAfter = loadJobRow(jobId);
      if (jobAfter && jobAfter.status === 'stopping') {
        const still = db.prepare(`
          SELECT COUNT(*) AS n FROM items
          WHERE job_id = ? AND status IN ('sending','accepted','updating')
        `).get(jobId).n;
        if (still === 0) {
          db.prepare(
            "UPDATE jobs SET status = 'stopped', updated_at = ? WHERE id = ? AND status = 'stopping'"
          ).run(nowIso(), jobId);
        }
      }

      bumpJob(jobId);
      setJobSummary(jobId);
      return { ok: true, job: loadJob(jobId) };
    });
    if (out.ok) invokePause(hooks, 'after_result_save', { jobId: jobId, itemId: itemId });
    return out;
  }

  function updateItemStatus(jobId, itemId, fromStatuses, toStatus, patch) {
    return withImmediate(() => {
      const item = db.prepare(
        'SELECT * FROM items WHERE job_id = ? AND id = ?'
      ).get(jobId, itemId);
      if (!item || !fromStatuses.includes(item.status)) {
        return { ok: false, reason: 'status mismatch', status: item && item.status };
      }
      db.prepare(`
        UPDATE items SET status = ?, reason = COALESCE(?, reason),
          observed_version = COALESCE(?, observed_version), version = version + 1
        WHERE job_id = ? AND id = ? AND status = ?
      `).run(
        toStatus,
        patch && patch.reason || null,
        patch && patch.observedVersion || null,
        jobId, itemId, item.status
      );
      if (['succeeded', 'failed', 'unknown', 'skipped'].includes(toStatus)) {
        db.prepare(
          'DELETE FROM active_device_macs WHERE job_id = ? AND item_id = ?'
        ).run(jobId, itemId);
      }
      bumpJob(jobId);
      setJobSummary(jobId);
      return { ok: true, job: loadJob(jobId) };
    });
  }

  /**
   * Dismiss releases console lock + MAC reservations in one transaction.
   * Refused (409) while any item is preparing/sending, or while a live worker
   * still owns a non-terminal item (pid + starttime). Allowed only when every
   * item is terminal or unknown AND no live worker owns it.
   */
  function clearItemWorker(jobId, itemId) {
    return withImmediate(() => {
      db.prepare(
        'UPDATE items SET worker_pid = NULL, worker_starttime = NULL WHERE job_id = ? AND id = ?'
      ).run(jobId, itemId);
      return { ok: true };
    });
  }

  /** Test helper: stamp worker ownership without sending. */
  function setItemWorkerForTest(jobId, itemId, pid, starttime) {
    return withImmediate(() => {
      db.prepare(
        'UPDATE items SET worker_pid = ?, worker_starttime = ? WHERE job_id = ? AND id = ?'
      ).run(pid == null ? null : pid, starttime == null ? null : String(starttime), jobId, itemId);
      return { ok: true, job: loadJob(jobId) };
    });
  }

  function dismissJob(jobId, opts) {
    opts = opts || {};
    return withImmediate(() => {
      const job = loadJobRow(jobId);
      if (!job) return { ok: false, status: 404, reason: 'job missing', error: 'job not found' };

      const items = db.prepare('SELECT * FROM items WHERE job_id = ?').all(jobId);

      for (const it of items) {
        const live = processIsAlive(it.worker_pid, it.worker_starttime);
        if (it.status === 'preparing' || it.status === 'sending') {
          return {
            ok: false,
            status: 409,
            reason: 'in_flight',
            error: live
              ? 'Cannot dismiss while a device update request may still be in flight'
              : 'Cannot dismiss while a device is still preparing or sending; wait until it is unknown or finished',
          };
        }
        if (live) {
          return {
            ok: false,
            status: 409,
            reason: 'worker_alive',
            error: 'Cannot dismiss while a worker may still own this device; wait for the worker to exit',
          };
        }
      }

      const hasUnknown = items.some((it) => it.status === 'unknown');
      if (hasUnknown && opts.acknowledgeUnknownMayStillApply !== true) {
        return {
          ok: false,
          status: 400,
          reason: 'ack_required',
          error: 'acknowledgeUnknownMayStillApply required',
        };
      }

      db.prepare(
        "UPDATE jobs SET status = 'dismissed', updated_at = ?, version = version + 1 WHERE id = ?"
      ).run(nowIso(), jobId);
      db.prepare(
        'UPDATE items SET worker_pid = NULL, worker_starttime = NULL WHERE job_id = ?'
      ).run(jobId);
      db.prepare('DELETE FROM console_locks WHERE host_id = ? AND job_id = ?').run(job.host_id, jobId);
      db.prepare('DELETE FROM active_device_macs WHERE job_id = ?').run(jobId);
      setJobSummary(jobId);
      return { ok: true, status: 200, job: loadJob(jobId) };
    });
  }

  function finalizeJobIfComplete(jobId) {
    return withImmediate(() => {
      const job = loadJobRow(jobId);
      if (!job || !['running', 'queued', 'stopping'].includes(job.status)) {
        return { ok: false, job: job ? loadJob(jobId) : null };
      }
      const items = loadItems(jobId);
      const inFlight = items.some((i) =>
        ['queued', 'preparing', 'sending', 'accepted', 'updating'].includes(i.status));
      if (inFlight) return { ok: false, job: rowToJob(job, items) };

      const hasUnknown = items.some((i) => i.status === 'unknown');
      const hasFailed = items.some((i) => i.status === 'failed');
      let next;
      if (job.status === 'stopping' || job.stop_requested) next = 'stopped';
      else if (hasUnknown) next = 'failed';
      else if (hasFailed) next = 'failed';
      else next = 'succeeded';

      db.prepare(
        'UPDATE jobs SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?'
      ).run(next, nowIso(), jobId);
      setJobSummary(jobId);

      if (hasUnknown) {
        db.prepare(
          'UPDATE console_locks SET unresolved = 1, at = ? WHERE host_id = ? AND job_id = ?'
        ).run(nowIso(), job.host_id, jobId);
      } else {
        db.prepare(
          'DELETE FROM console_locks WHERE host_id = ? AND job_id = ? AND unresolved = 0'
        ).run(job.host_id, jobId);
      }
      db.prepare('DELETE FROM active_device_macs WHERE job_id = ?').run(jobId);
      return { ok: true, job: loadJob(jobId) };
    });
  }

  function haltRemaining(jobId, reason) {
    return withImmediate(() => {
      db.prepare(`
        UPDATE items SET status = 'skipped', reason = ?, claim_token = NULL, version = version + 1
        WHERE job_id = ? AND status IN ('queued','preparing')
      `).run(reason || 'Stopped after unknown result', jobId);
      db.prepare(
        "DELETE FROM active_device_macs WHERE job_id = ? AND item_id IN (SELECT id FROM items WHERE job_id = ? AND status = 'skipped')"
      ).run(jobId, jobId);
      bumpJob(jobId);
      setJobSummary(jobId);
      return loadJob(jobId);
    });
  }

  /**
   * Crash recovery inside one transaction:
   * - sending → unknown; skip rest; unresolved lock
   * - preparing (no send intent) → requeue automatically
   */
  function recoverOrphanedState() {
    return withImmediate(() => {
      const jobs = db.prepare(
        "SELECT * FROM jobs WHERE status IN ('running','queued','stopping')"
      ).all();
      const recovered = [];
      for (const job of jobs) {
        let hitUnknown = false;
        const items = db.prepare('SELECT * FROM items WHERE job_id = ?').all(job.id);
        for (const it of items) {
          if (it.status === 'sending') {
            db.prepare(`
              UPDATE items SET status = 'unknown',
                reason = 'Interrupted while sending — check UniFi; do not resend automatically',
                claim_token = NULL, version = version + 1
              WHERE job_id = ? AND id = ? AND status = 'sending'
            `).run(job.id, it.id);
            hitUnknown = true;
          } else if (it.status === 'preparing') {
            // No send intent recorded — safe to requeue.
            db.prepare(`
              UPDATE items SET status = 'queued', claim_token = NULL, claimed_at = NULL,
                worker_pid = NULL, worker_starttime = NULL, version = version + 1
              WHERE job_id = ? AND id = ? AND status = 'preparing'
            `).run(job.id, it.id);
          }
        }
        if (hitUnknown) {
          db.prepare(`
            UPDATE items SET status = 'skipped', reason = ?, claim_token = NULL, version = version + 1
            WHERE job_id = ? AND status IN ('queued','preparing')
          `).run('Stopped after unknown result — confirm in UniFi before a new job', job.id);
          db.prepare(
            "UPDATE jobs SET status = 'failed', stop_requested = 1, updated_at = ?, version = version + 1 WHERE id = ?"
          ).run(nowIso(), job.id);
          db.prepare(
            'UPDATE console_locks SET unresolved = 1, at = ? WHERE host_id = ? AND job_id = ?'
          ).run(nowIso(), job.host_id, job.id);
          db.prepare('DELETE FROM active_device_macs WHERE job_id = ?').run(job.id);
          setJobSummary(job.id);
          recovered.push(job.id);
        } else {
          bumpJob(job.id);
        }
      }
      return { ok: true, recovered: recovered };
    });
  }

  function appendAudit(event) {
    if (closed) return;
    try {
      db.prepare(
        'INSERT INTO audit (ts, payload_json) VALUES (?, ?)'
      ).run(nowIso(), JSON.stringify(event));
    } catch (_) {
      // Fail closed: never throw from audit into request/worker paths.
    }
  }

  function readRecentAudit(limit) {
    return db.prepare(
      'SELECT payload_json FROM audit ORDER BY id DESC LIMIT ?'
    ).all(Math.max(1, limit || 50)).map((r) => {
      try { return Object.assign({ ts: null }, JSON.parse(r.payload_json)); }
      catch { return null; }
    }).filter(Boolean);
  }

  function upsertWake(rec) {
    if (closed) return;
    try {
      db.prepare(
        'INSERT OR REPLACE INTO wakes (job_id, kind, due_at) VALUES (?, ?, ?)'
      ).run(rec.jobId, rec.kind, rec.dueAt);
    } catch (_) { /* fail closed */ }
  }

  function dueWakeRecords(nowMs) {
    const now = new Date((nowMs || Date.now()) + 30000).toISOString();
    return db.prepare(
      'SELECT job_id AS jobId, kind, due_at AS dueAt FROM wakes WHERE due_at <= ?'
    ).all(now);
  }

  function getWake() {
    return {
      records: db.prepare(
        'SELECT job_id AS jobId, kind, due_at AS dueAt FROM wakes'
      ).all(),
    };
  }

  function saveWake(data) {
    withImmediate(() => {
      db.prepare('DELETE FROM wakes').run();
      (data.records || []).forEach((r) => {
        db.prepare(
          'INSERT INTO wakes (job_id, kind, due_at) VALUES (?, ?, ?)'
        ).run(r.jobId, r.kind, r.dueAt);
      });
    });
  }

  let processLockToken = null;

  function tryAcquireProcessLock() {
    return withImmediate(() => {
      const existing = db.prepare('SELECT * FROM worker_lock WHERE id = 1').get();
      if (existing && processIsAlive(existing.pid, existing.starttime)) {
        return false;
      }
      if (existing) {
        db.prepare('DELETE FROM worker_lock WHERE id = 1').run();
      }
      const payload = {
        pid: process.pid,
        starttime: processStarttime(process.pid),
        token: crypto.randomBytes(16).toString('hex'),
        acquiredAt: nowIso(),
      };
      try {
        db.prepare(
          'INSERT INTO worker_lock (id, pid, starttime, token, acquired_at) VALUES (1, ?, ?, ?, ?)'
        ).run(payload.pid, payload.starttime, payload.token, payload.acquiredAt);
        processLockToken = payload.token;
        return true;
      } catch {
        return false;
      }
    });
  }

  function releaseProcessLock() {
    const token = processLockToken;
    processLockToken = null;
    withImmediate(() => {
      if (!token) return;
      db.prepare(
        'DELETE FROM worker_lock WHERE id = 1 AND token = ?'
      ).run(token);
    });
  }

  function readProcessLock() {
    return db.prepare('SELECT * FROM worker_lock WHERE id = 1').get() || null;
  }

  function close() {
    closed = true;
    try { db.close(); } catch (_) {}
  }

  return {
    root,
    dbPath,
    db,
    close,
    withImmediate,
    saveJob,
    loadJob,
    listJobs,
    savePlan,
    loadPlan,
    consumePlan,
    createConfirmedJob,
    lookupIdempotency,
    rememberIdempotency,
    acquireConsoleLock,
    releaseConsoleLock,
    getLocks,
    claimItemForSend,
    confirmSendIntent,
    releaseItemClaim,
    stopJob,
    cancelItem,
    recordSendResult,
    updateItemStatus,
    finalizeJobIfComplete,
    dismissJob,
    clearItemWorker,
    setItemWorkerForTest,
    haltRemaining,
    recoverOrphanedState,
    appendAudit,
    readRecentAudit,
    upsertWake,
    dueWakeRecords,
    getWake,
    saveWake,
    tryAcquireProcessLock,
    releaseProcessLock,
    readProcessLock,
    // Compatibility no-ops / stubs so old tests fail clearly if misused
    readItemMarker: () => null,
    createItemMarker: () => ({ ok: false, reason: 'removed — use SQLite transactions' }),
    releaseClaimFile: () => false,
    markersDir: null,
    claimsDir: null,
    barrierDir: null,
    processLockFile: dbPath,
  };
}

function atomicWrite(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  const body = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  fs.renameSync(tmp, filePath);
}

module.exports = {
  createStore,
  tryOpenStore,
  acknowledgeMissingStore,
  firmwarePaths,
  readStoreMeta,
  readStoreMetaResult,
  writeStoreMeta,
  atomicWrite,
  ensureDir,
  processStarttime,
  processIsAlive,
};
