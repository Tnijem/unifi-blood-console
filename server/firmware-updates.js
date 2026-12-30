'use strict';

/**
 * Firmware update jobs, preview, status, demo simulation.
 * Live writes ship OFF. Demo never receives a UniFi transport.
 */
const crypto = require('crypto');
const {
  isFirmwareLiveEnabled,
  isFirmwareHostAllowed,
} = require('../collector/config');
const { createStore, tryOpenStore } = require('./firmware-store');
const auth = require('./firmware-auth');
const unifiFw = require('../collector/sources/unifi-firmware');

const PLAN_TTL_MS = 5 * 60 * 1000;
const POLL_MS = 60 * 1000;
const UNKNOWN_AFTER_MS = 20 * 60 * 1000;
const SEND_HARD_TIMEOUT_MS = 30 * 1000;
const MAX_ITEMS = 100;
const MAX_ACTIVE_CONSOLES = 2;

function nowIso() {
  return new Date().toISOString();
}

function shortVer(v) {
  const s = String(v || '');
  const m = s.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1] : s.slice(0, 24);
}

function requestHash(body) {
  return crypto.createHash('sha256').update(JSON.stringify(body || {})).digest('hex');
}

function demoFixtures() {
  const siteA = {
    siteId: 'demo-site-north',
    hostId: 'demo-host-north',
    name: 'North Lab',
    cloudUrl: 'https://unifi.ui.com',
  };
  const siteB = {
    siteId: 'demo-site-south',
    hostId: 'demo-host-south',
    name: 'South Annex',
    cloudUrl: 'https://unifi.ui.com',
  };
  const siteC = {
    siteId: 'demo-site-console-only',
    hostId: 'demo-host-console',
    name: 'Update in UniFi',
    cloudUrl: 'https://unifi.ui.com',
  };
  return {
    sites: [siteA, siteB, siteC],
    devices: [
      {
        id: 'demo-dev-ap-lobby',
        siteId: siteA.siteId,
        hostId: siteA.hostId,
        name: 'AP-Lobby',
        model: 'U6-LR',
        type: 'uap',
        mac: 'aa:bb:cc:10:00:01',
        version: '6.6.77',
        targetVersion: '6.7.54',
        online: true,
        kind: 'network',
        isGateway: false,
      },
      {
        id: 'demo-dev-sw-core',
        siteId: siteA.siteId,
        hostId: siteA.hostId,
        name: 'SW-Core',
        model: 'USW-24-PoE',
        type: 'usw',
        mac: 'aa:bb:cc:10:00:02',
        version: '7.0.50',
        targetVersion: '7.1.26',
        online: true,
        kind: 'network',
        isGateway: false,
      },
      {
        id: 'demo-dev-gw-edge',
        siteId: siteA.siteId,
        hostId: siteA.hostId,
        name: 'GW-Edge',
        model: 'UDM-Pro',
        type: 'ugw',
        mac: 'aa:bb:cc:10:00:03',
        version: '4.0.6',
        targetVersion: '4.1.13',
        online: true,
        kind: 'network',
        isGateway: true,
      },
      {
        id: 'demo-dev-ap-fail',
        siteId: siteB.siteId,
        hostId: siteB.hostId,
        name: 'AP-Fail',
        model: 'U6-Lite',
        type: 'uap',
        mac: 'aa:bb:cc:20:00:01',
        version: '6.5.28',
        targetVersion: '6.7.54',
        online: true,
        kind: 'network',
        isGateway: false,
        forceFail: true,
      },
      {
        id: 'demo-dev-console',
        siteId: siteC.siteId,
        hostId: siteC.hostId,
        name: 'Console-Main',
        model: 'UDM-SE',
        type: 'console',
        mac: 'aa:bb:cc:30:00:01',
        version: '4.0.6',
        targetVersion: '4.1.13',
        online: true,
        kind: 'console',
        isGateway: false,
      },
    ],
    applications: [
      {
        id: 'demo-app-protect',
        siteId: siteC.siteId,
        hostId: siteC.hostId,
        name: 'Protect',
        version: '5.0.0',
        targetVersion: '5.1.2',
        kind: 'application',
      },
    ],
  };
}

function buildInventoryFromOverview(payload) {
  const hosts = (payload && payload.hosts && payload.hosts.data) || [];
  const sites = (payload && payload.sites && payload.sites.data) || [];
  const groups = (payload && payload.devices && payload.devices.data) || [];
  const hostMap = new Map();
  hosts.forEach((h) => {
    const rs = h.reportedState || {};
    const fw = rs.firmwareUpdate || {};
    const apps = (rs.controllers || [])
      .filter((c) => c && (c.isInstalled || c.installState === 'installed') && c.updateAvailable)
      .map((c) => ({
        name: c.name,
        version: c.version || '',
        targetVersion: String(c.updateAvailable || ''),
      }));
    hostMap.set(h.id, {
      id: h.id,
      name: (rs.name || h.id || 'Host').trim(),
      online: String(rs.connectionState || rs.state || '').toLowerCase() !== 'disconnected',
      version: rs.version || '',
      consoleTarget: fw.latestAvailableVersion ? String(fw.latestAvailableVersion) : '',
      apps: apps,
      owned: h.owner !== false,
      osVersion: rs.version || '',
    });
  });

  const devices = [];
  groups.forEach((grp) => {
    (grp.devices || []).forEach((d) => {
      const fwStatus = String(d.firmwareStatus || '');
      const hasUpdate = fwStatus === 'updateAvailable' || Boolean(d.updateAvailable);
      const pending = fwStatus === 'updatePending' || String(d.status || '').toLowerCase() === 'updatepending';
      devices.push({
        id: (grp.hostId || '') + ':' + (d.id || d.mac || d.name),
        hostId: grp.hostId || '',
        siteName: grp.hostName || '',
        name: d.name || d.model || d.mac || 'Device',
        model: d.model || d.shortname || '',
        mac: d.mac || '',
        version: d.version || '',
        targetVersion: d.updateAvailable ? String(d.updateAvailable) : '',
        firmwareStatus: fwStatus,
        hasUpdate: hasUpdate,
        updatePending: pending,
        online: String(d.status || '').toLowerCase() === 'online',
        isConsole: !!d.isConsole,
        productLine: String(d.productLine || 'network').toLowerCase(),
      });
    });
  });

  const siteRows = sites.map((s) => {
    const host = hostMap.get(s.hostId) || {};
    const siteDevices = devices.filter((d) => d.hostId === s.hostId);
    const netUpdates = siteDevices.filter((d) => d.hasUpdate && !d.isConsole && d.productLine === 'network');
    return {
      siteId: s.siteId || s.id,
      hostId: s.hostId,
      name: (s.meta && s.meta.name) || s.name || s.siteId,
      deviceUpdateCount: netUpdates.length,
      consoleUpdate: !!(host.consoleTarget),
      applicationUpdates: host.apps || [],
      pendingUpdateDevice: Number((s.statistics && s.statistics.counts && s.statistics.counts.pendingUpdateDevice) || 0),
    };
  });

  return { hosts: [...hostMap.values()], sites: siteRows, devices };
}

function orderItems(items) {
  const rank = (it) => {
    if (it.isGateway) return 2;
    if (it.type === 'usw') return 1;
    return 0;
  };
  return items.slice().sort((a, b) => rank(a) - rank(b));
}

function createFirmwareUpdates(deps) {
  deps = deps || {};
  const cfg = deps.cfg;
  // Test-only pause hooks must be passed explicitly via deps — never env vars.
  // Store opens lazily and never when live updates are off (unless injected for tests).
  let store = deps.store || null;
  let storeUnavailable = null;
  const memoryAudit = [];
  const getOverview = deps.getOverviewPayload || (async () => ({}));
  const unifi = deps.unifiFirmware || unifiFw;
  const testHooks = deps.testHooks || null;
  const sendTimeoutMs = Number(deps.sendTimeoutMs > 0 ? deps.sendTimeoutMs : SEND_HARD_TIMEOUT_MS);
  const demoJobs = new Map();
  const demoPlans = new Map();
  let wakeTimer = null;
  let workerOwned = false;
  let workersStopped = false;
  const processingJobs = new Set();

  function testPause(step, detail) {
    if (testHooks && typeof testHooks.pause === 'function') {
      testHooks.pause(step, detail || {});
    }
  }

  function liveOk() {
    return isFirmwareLiveEnabled(cfg);
  }

  function storeReason() {
    return storeUnavailable
      ? (storeUnavailable.error + (storeUnavailable.reason ? ': ' + storeUnavailable.reason : ''))
      : '';
  }

  function ensureStore() {
    if (store) return { ok: true, store: store };
    if (storeUnavailable) {
      return { ok: false, error: storeUnavailable.error, reason: storeUnavailable.reason };
    }
    // Never open the on-disk store while live updates are disabled.
    if (!liveOk() && !deps.forceStore) {
      return {
        ok: false,
        error: 'firmware updates unavailable',
        reason: 'Firmware updates are disabled',
      };
    }
    const opened = tryOpenStore(cfg, { hooks: testHooks || null });
    if (!opened.ok) {
      storeUnavailable = { error: opened.error, reason: opened.reason };
      return { ok: false, error: opened.error, reason: opened.reason };
    }
    store = opened.store;
    return { ok: true, store: store };
  }

  function requireStore(res, sendJson) {
    const opened = ensureStore();
    if (opened.ok) return opened.store;
    sendJson(res, 503, {
      error: 'unavailable',
      reason: opened.reason || opened.error || 'Firmware store unavailable',
    }, jsonHeaders());
    return null;
  }

  function withStoreAudit(event) {
    const opened = ensureStore();
    if (opened.ok) {
      try { opened.store.appendAudit(event); } catch (_) { /* fail closed */ }
      return;
    }
    memoryAudit.unshift(Object.assign({ ts: nowIso() }, event));
    if (memoryAudit.length > 80) memoryAudit.length = 80;
  }

  /**
   * Race the upgrade request against a hard timeout.
   * On timeout: abort the underlying request (best effort) but do NOT treat
   * abort as proof UniFi did not receive it — outcome stays unknown.
   * whenSettled resolves only after the real request promise finishes, so the
   * worker stamp can stay until then.
   */
  function beginSendWithHardTimeout(params) {
    const timeoutMs = sendTimeoutMs;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    let timedOut = false;

    const requestPromise = Promise.resolve()
      .then(() => unifi.sendUpgradeCommand(cfg, params, deps.transport, {
        signal: ac ? ac.signal : undefined,
      }))
      .catch((err) => {
        if (timedOut || (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'))) {
          return {
            ok: false,
            accepted: false,
            failed: false,
            unknown: true,
            reason: 'send timed out',
            timedOut: true,
            aborted: true,
          };
        }
        return {
          ok: false,
          accepted: false,
          failed: false,
          unknown: true,
          reason: 'request failed',
        };
      });

    const outcome = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        try { if (ac) ac.abort(); } catch (_) { /* ignore */ }
        resolve({
          ok: false,
          accepted: false,
          failed: false,
          unknown: true,
          reason: 'send timed out',
          timedOut: true,
        });
      }, timeoutMs);

      requestPromise.then((res) => {
        if (timer) clearTimeout(timer);
        if (timedOut) return; // timeout already won the race; keep unknown
        resolve(res && typeof res === 'object' ? res : {
          ok: false, accepted: false, failed: false, unknown: true, reason: 'request failed',
        });
      }).catch(() => {
        if (timer) clearTimeout(timer);
        if (timedOut) return;
        resolve({
          ok: false, accepted: false, failed: false, unknown: true, reason: 'request failed',
        });
      });
    });

    return {
      outcome: outcome,
      whenSettled: requestPromise.then(() => undefined, () => undefined),
    };
  }

  function jsonHeaders(extra) {
    return Object.assign({ 'Cache-Control': 'no-store' }, auth.FRAME_ANCESTORS_NONE, extra || {});
  }

  async function requireUser(req, res, sendJson, opts) {
    opts = opts || {};
    const verified = await auth.verifyAuth(cfg, req);
    if (!verified.ok) {
      sendJson(res, verified.status || 401, {
        error: verified.error || 'unauthorized',
        signInUrl: verified.signInUrl || null,
      }, jsonHeaders());
      return null;
    }
    if (opts.requireStart) {
      const cap = auth.firmwareCapability(cfg, verified.user, { demo: opts.demo });
      if (!cap.canStartUpdates) {
        sendJson(res, 403, { error: cap.reason || 'not allowed to start updates' }, jsonHeaders());
        return null;
      }
    }
    return verified.user;
  }

  function requireCsrf(user, req, res, sendJson) {
    const token = req.headers['x-noc-csrf'];
    if (!auth.validateCsrf(cfg, user, req, token)) {
      sendJson(res, 403, { error: 'invalid or missing CSRF token' }, jsonHeaders());
      return false;
    }
    return true;
  }

  function requireBrowserPost(req, res, sendJson) {
    const check = auth.assertBrowserPost(cfg, req);
    if (!check.ok) {
      sendJson(res, check.status || 403, { error: check.error }, jsonHeaders());
      return false;
    }
    return true;
  }

  function onlyKnownFields(obj, allowed) {
    const keys = Object.keys(obj || {});
    for (const k of keys) {
      if (!allowed.has(k)) return false;
    }
    return true;
  }

  function firmwareNotConfiguredPayload(demo) {
    return {
      configured: false,
      reason: 'not configured',
      demo: !!demo,
      liveEnabled: false,
      capabilities: {
        canViewUpdates: false,
        canStartUpdates: false,
        liveEnabled: false,
        demo: !!demo,
        reason: 'Firmware updates are not configured on this NOC.',
        readOnlyHeader: true,
        user: null,
      },
      sites: [],
      devices: [],
      hosts: [],
      jobs: [],
    };
  }

  function isFirmwareAuthConfigured() {
    return !!(cfg && (cfg.authCheckUrl || cfg.demoMode));
  }

  async function handleGetSession(req, res, ctx) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    // Unconfigured live installs: quiet 200 so the UI does not spam 503s.
    // Writes still require auth + CSRF + live enable and stay fail-closed.
    if (!demo && !cfg.demoMode && !isFirmwareAuthConfigured()) {
      sendJson(res, 200, Object.assign(firmwareNotConfiguredPayload(false), {
        csrfToken: null,
        publicOrigin: cfg.publicOrigin,
      }), jsonHeaders());
      return;
    }
    const user = await requireUser(req, res, sendJson, { demo });
    if (!user) return;
    const cap = auth.firmwareCapability(cfg, user, { demo });
    const csrf = auth.issueCsrf(cfg, user, req);
    sendJson(res, 200, {
      configured: true,
      user: cap.user,
      capabilities: cap,
      csrfToken: csrf,
      liveEnabled: liveOk(),
      demo: demo,
      publicOrigin: cfg.publicOrigin,
    }, jsonHeaders());
  }

  function demoStatus(user, demo) {
    const fx = demoFixtures();
    const cap = auth.firmwareCapability(cfg, user, { demo: true });
    const jobs = [...demoJobs.values()];
    return {
      demo: true,
      label: 'Demo — no device will be changed',
      liveEnabled: false,
      capabilities: cap,
      sites: fx.sites.map((s) => {
        const devs = fx.devices.filter((d) => d.siteId === s.siteId);
        return {
          siteId: s.siteId,
          hostId: s.hostId,
          name: s.name,
          deviceUpdateCount: devs.filter((d) => d.kind === 'network').length,
          consoleUpdate: devs.some((d) => d.kind === 'console'),
          applicationUpdates: fx.applications.filter((a) => a.siteId === s.siteId),
          openInUnifiOnly: s.siteId === 'demo-site-console-only',
        };
      }),
      devices: fx.devices.map((d) => ({
        id: d.id,
        siteId: d.siteId,
        hostId: d.hostId,
        name: d.name,
        model: d.model,
        version: shortVer(d.version),
        targetVersion: shortVer(d.targetVersion),
        kind: d.kind,
        online: d.online,
        isGateway: d.isGateway,
        eligible: d.kind === 'network',
        reason: d.kind === 'network' ? null : 'UniFi OS and application updates must currently be done in UniFi.',
      })),
      jobs: jobs,
    };
  }

  async function handleGetStatus(req, res, ctx) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    if (!demo && !cfg.demoMode && !isFirmwareAuthConfigured()) {
      sendJson(res, 200, firmwareNotConfiguredPayload(false), jsonHeaders());
      return;
    }
    const user = await requireUser(req, res, sendJson, { demo });
    if (!user) return;
    if (demo) {
      sendJson(res, 200, Object.assign(demoStatus(user, true), { configured: true }), jsonHeaders({ 'X-Demo-Mode': 'true' }));
      return;
    }
    const payload = await getOverview();
    const inv = buildInventoryFromOverview(payload);
    const cap = auth.firmwareCapability(cfg, user, { demo: false });
    const opened = ensureStore();
    const jobs = opened.ok
      ? opened.store.listJobs().filter((j) => !['dismissed'].includes(j.status)).slice(0, 50)
      : [];
    const unavailable = !opened.ok && liveOk();
    if (unavailable && cap.canStartUpdates) {
      cap.canStartUpdates = false;
      cap.reason = opened.reason || opened.error || 'Firmware store unavailable';
    }
    sendJson(res, 200, {
      configured: true,
      demo: false,
      liveEnabled: liveOk(),
      storeAvailable: opened.ok,
      storeReason: unavailable ? (opened.reason || opened.error || '') : '',
      capabilities: cap,
      sites: inv.sites,
      devices: inv.devices.map((d) => ({
        id: d.id,
        hostId: d.hostId,
        name: d.name,
        model: d.model,
        version: shortVer(d.version),
        targetVersion: shortVer(d.targetVersion),
        hasUpdate: d.hasUpdate,
        updatePending: d.updatePending,
        online: d.online,
        kind: d.isConsole ? 'console' : (d.productLine === 'protect' || d.productLine === 'access' ? d.productLine : 'network'),
        isConsole: d.isConsole,
      })),
      hosts: inv.hosts.map((h) => ({
        id: h.id,
        name: h.name,
        consoleTarget: shortVer(h.consoleTarget),
        applicationUpdates: h.apps,
        allowlisted: isFirmwareHostAllowed(cfg, h.id),
      })),
      jobs: jobs.map(publicJob),
    }, jsonHeaders());
  }

  function publicJob(job) {
    if (!job) return null;
    const stopping = job.status === 'stopping';
    const body = {
      id: job.id,
      status: job.status,
      siteId: job.siteId,
      siteName: job.siteName,
      hostId: job.hostId,
      demo: !!job.demo,
      stopRequested: !!job.stopRequested,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      items: (job.items || []).map((it) => ({
        id: it.id,
        name: it.name,
        model: it.model,
        status: it.status,
        version: shortVer(it.version),
        targetVersion: shortVer(it.targetVersion),
        observedVersion: it.observedVersion ? shortVer(it.observedVersion) : null,
        reason: it.reason || null,
        isGateway: !!it.isGateway,
      })),
      summary: job.summary || null,
    };
    if (stopping) {
      body.stopResult = 'stopping';
      body.warning = 'A device may already have received the update command; job is stopping, not stopped.';
    }
    return body;
  }

  async function handlePostPreview(req, res, ctx) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    if (!requireBrowserPost(req, res, sendJson)) return;
    const user = await requireUser(req, res, sendJson, { demo, requireStart: true });
    if (!user) return;
    if (!requireCsrf(user, req, res, sendJson)) return;
    let body;
    try { body = await auth.parseJsonBody(req, 16384); }
    catch (e) {
      sendJson(res, e.status || 400, { error: e.message || 'bad body' }, jsonHeaders());
      return;
    }
    if (!onlyKnownFields(body, new Set(['siteId', 'deviceIds', 'demo']))) {
      sendJson(res, 400, { error: 'unknown fields' }, jsonHeaders());
      return;
    }
    if (!!body.demo !== demo && !(cfg.demoMode && demo)) {
      // frontend may send demo:true only when displaying demo
    }
    if (demo || cfg.demoMode) {
      const fx = demoFixtures();
      const site = fx.sites.find((s) => s.siteId === body.siteId) || fx.sites[0];
      let candidates = fx.devices.filter((d) => d.siteId === site.siteId);
      if (Array.isArray(body.deviceIds) && body.deviceIds.length) {
        const want = new Set(body.deviceIds);
        candidates = candidates.filter((d) => want.has(d.id));
      }
      const eligible = [];
      const excluded = [];
      candidates.forEach((d) => {
        const item = {
          id: d.id,
          name: d.name,
          model: d.model,
          version: d.version,
          targetVersion: d.targetVersion,
          mac: d.mac,
          type: d.type,
          isGateway: d.isGateway,
          kind: d.kind,
          hostId: d.hostId,
          siteId: d.siteId,
          forceFail: !!d.forceFail,
        };
        if (d.kind === 'network' && d.online && d.targetVersion) {
          eligible.push(item);
        } else {
          excluded.push(Object.assign({}, item, {
            reason: d.kind === 'console' || d.kind === 'application'
              ? 'UniFi OS and application updates must currently be done in UniFi.'
              : 'This device cannot be updated from NOC.',
            openInUnifi: true,
          }));
        }
      });
      fx.applications.filter((a) => a.siteId === site.siteId).forEach((a) => {
        excluded.push({
          id: a.id,
          name: a.name,
          model: 'Application',
          version: a.version,
          targetVersion: a.targetVersion,
          kind: 'application',
          reason: 'UniFi OS and application updates must currently be done in UniFi.',
          openInUnifi: true,
        });
      });
      const plan = {
        id: crypto.randomBytes(16).toString('hex'),
        demo: true,
        userKey: user.key,
        siteId: site.siteId,
        siteName: site.name,
        hostId: site.hostId,
        createdAt: nowIso(),
        expiresAt: new Date(Date.now() + PLAN_TTL_MS).toISOString(),
        eligible: eligible,
        excluded: excluded,
      };
      demoPlans.set(plan.id, plan);
      sendJson(res, 200, {
        planId: plan.id,
        demo: true,
        label: 'Demo — no device will be changed',
        siteId: site.siteId,
        siteName: site.name,
        eligible: eligible.map((e) => ({
          id: e.id,
          name: e.name,
          model: e.model,
          version: shortVer(e.version),
          targetVersion: shortVer(e.targetVersion),
          isGateway: e.isGateway,
        })),
        excluded: excluded.map((e) => ({
          id: e.id,
          name: e.name,
          model: e.model,
          version: shortVer(e.version),
          targetVersion: shortVer(e.targetVersion),
          reason: e.reason,
          openInUnifi: true,
        })),
        expiresAt: plan.expiresAt,
      }, jsonHeaders({ 'X-Demo-Mode': 'true' }));
      return;
    }

    if (!liveOk()) {
      sendJson(res, 403, { error: 'Updates from NOC are turned off. Update this site in UniFi.' }, jsonHeaders());
      return;
    }

    // Live preview: fresh reads (no upgrade POST)
    const sm = await unifi.fetchSmHostsSitesDevices(cfg, deps.transport, { forbidLive: false });
    if (!sm.ok) {
      sendJson(res, 502, { error: 'Unable to refresh UniFi inventory' }, jsonHeaders());
      return;
    }
    const who = await unifi.fetchWhoami(cfg, deps.transport);
    const whoData = who && who.data ? who.data : {};
    const connectorWrites = !!(whoData.connector && whoData.connector.writes);
    if (!who.ok || !connectorWrites) {
      sendJson(res, 403, {
        error: 'NOC can\'t update this site because its UniFi API key doesn\'t have connector write access.',
      }, jsonHeaders());
      return;
    }

    const siteId = String(body.siteId || '');
    const site = (sm.sites || []).find((s) => String(s.siteId || s.id) === siteId);
    if (!site) {
      sendJson(res, 404, { error: 'site not found' }, jsonHeaders());
      return;
    }
    const hostId = site.hostId;
    if (!isFirmwareHostAllowed(cfg, hostId)) {
      sendJson(res, 403, { error: 'host not in NOC allowlist', openInUnifi: true }, jsonHeaders());
      return;
    }

    const netSites = await unifi.fetchConnectorNetworkSites(cfg, hostId, deps.transport);
    if (!netSites.ok) {
      sendJson(res, 403, {
        error: 'NOC can\'t update this site because its UniFi API key doesn\'t have access to this console. Open this site in UniFi to update it.',
        openInUnifi: true,
      }, jsonHeaders());
      return;
    }
    const siteName = (site.meta && site.meta.name) || site.name || siteId;
    const matches = (netSites.items || []).filter((ns) => {
      const n = (ns.meta && ns.meta.name) || ns.name || ns.internalReference || '';
      return String(n) === String(siteName) || String(ns.internalReference) === String(siteName);
    });
    if (matches.length !== 1) {
      sendJson(res, 409, {
        error: 'ambiguous site mapping — open this site in UniFi',
        openInUnifi: true,
      }, jsonHeaders());
      return;
    }
    const localSite = matches[0];
    const internalReference = localSite.internalReference || localSite.id || localSite.name;
    const official = await unifi.fetchOfficialDevices(cfg, hostId, localSite.id || internalReference, deps.transport);
    const legacy = await unifi.fetchLegacyDevices(cfg, hostId, internalReference, deps.transport);
    if (!official.ok || !legacy.ok) {
      sendJson(res, 502, { error: 'Unable to read devices from this console' }, jsonHeaders());
      return;
    }

    const legacyByMac = new Map((legacy.items || []).map((d) => [d.mac, d]));
    const officialByMac = new Map();
    (official.items || []).forEach((d) => {
      const mac = unifi.normalizeMac(d.mac || d.macAddress);
      if (mac) officialByMac.set(mac, d);
    });

    const wantIds = Array.isArray(body.deviceIds) ? new Set(body.deviceIds.map(String)) : null;
    const eligible = [];
    const excluded = [];
    const hostDevices = ((sm.devices || []).find((g) => g.hostId === hostId) || { devices: [] }).devices || [];

    hostDevices.forEach((d) => {
      const id = hostId + ':' + (d.id || d.mac || d.name);
      if (wantIds && !wantIds.has(id) && !wantIds.has(String(d.id))) return;
      const mac = unifi.normalizeMac(d.mac);
      const leg = mac && legacyByMac.get(mac);
      const off = mac && officialByMac.get(mac);
      const isConsole = !!d.isConsole;
      const productLine = String(d.productLine || 'network').toLowerCase();
      const base = {
        id: id,
        name: d.name || d.model || mac,
        model: d.model || '',
        version: d.version || (leg && leg.version) || '',
        targetVersion: (leg && leg.upgrade_to_firmware) || d.updateAvailable || '',
        mac: mac,
        type: (leg && leg.type) || '',
        isGateway: !!(leg && (leg.type === 'ugw' || leg.type === 'uxg')) ||
          !!(off && Array.isArray(off.features) && off.features.includes('gateway')),
        hostId: hostId,
        siteId: siteId,
        internalReference: internalReference,
      };
      if (isConsole || productLine === 'protect' || productLine === 'access') {
        excluded.push(Object.assign({}, base, {
          reason: isConsole
            ? 'UniFi OS and application updates must currently be done in UniFi.'
            : 'Update Protect and Access devices in UniFi.',
          openInUnifi: true,
        }));
        return;
      }
      if (!mac || !leg || !off) {
        excluded.push(Object.assign({}, base, { reason: 'Device not found on console', openInUnifi: true }));
        return;
      }
      if (String(d.status || '').toLowerCase() !== 'online') {
        excluded.push(Object.assign({}, base, { reason: 'This device is offline.' }));
        return;
      }
      if (!unifi.isNetworkDeviceType(leg.type)) {
        excluded.push(Object.assign({}, base, { reason: 'Unsupported device type', openInUnifi: true }));
        return;
      }
      if (!leg.upgradable || off.firmwareUpdatable === false) {
        excluded.push(Object.assign({}, base, { reason: 'Controller does not mark this device upgradable' }));
        return;
      }
      if (!base.targetVersion) {
        excluded.push(Object.assign({}, base, {
          reason: 'No target version available — open UniFi to update',
          openInUnifi: true,
        }));
        return;
      }
      if (leg.upgrading) {
        excluded.push(Object.assign({}, base, { reason: 'Update already in progress' }));
        return;
      }
      eligible.push(base);
    });

    const plan = {
      id: crypto.randomBytes(16).toString('hex'),
      demo: false,
      userKey: user.key,
      siteId: siteId,
      siteName: siteName,
      hostId: hostId,
      internalReference: internalReference,
      createdAt: nowIso(),
      expiresAt: new Date(Date.now() + PLAN_TTL_MS).toISOString(),
      eligible: eligible,
      excluded: excluded,
    };
    const planStore = requireStore(res, sendJson);
    if (!planStore) return;
    planStore.savePlan(plan);
    sendJson(res, 200, {
      planId: plan.id,
      demo: false,
      siteId: siteId,
      siteName: siteName,
      eligible: eligible.map((e) => ({
        id: e.id,
        name: e.name,
        model: e.model,
        version: shortVer(e.version),
        targetVersion: shortVer(e.targetVersion),
        isGateway: e.isGateway,
      })),
      excluded: excluded.map((e) => ({
        id: e.id,
        name: e.name,
        model: e.model,
        version: shortVer(e.version),
        targetVersion: shortVer(e.targetVersion),
        reason: e.reason,
        openInUnifi: !!e.openInUnifi,
      })),
      expiresAt: plan.expiresAt,
    }, jsonHeaders());
  }

  async function handlePostJobs(req, res, ctx) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    if (!requireBrowserPost(req, res, sendJson)) return;
    const user = await requireUser(req, res, sendJson, { demo, requireStart: true });
    if (!user) return;
    if (!requireCsrf(user, req, res, sendJson)) return;
    let body;
    try { body = await auth.parseJsonBody(req, 16384); }
    catch (e) {
      sendJson(res, e.status || 400, { error: e.message }, jsonHeaders());
      return;
    }
    if (!onlyKnownFields(body, new Set(['planId', 'idempotencyKey', 'selectedItemIds', 'acknowledgeReboot', 'acknowledgeSiteOutage', 'demo']))) {
      sendJson(res, 400, { error: 'unknown fields' }, jsonHeaders());
      return;
    }
    if (body.acknowledgeReboot !== true) {
      sendJson(res, 400, { error: 'acknowledgeReboot required' }, jsonHeaders());
      return;
    }
    const idem = String(body.idempotencyKey || '');
    if (!idem) {
      sendJson(res, 400, { error: 'idempotencyKey required' }, jsonHeaders());
      return;
    }
    const selected = Array.isArray(body.selectedItemIds) ? body.selectedItemIds.map(String) : [];
    if (!selected.length || selected.length > MAX_ITEMS) {
      sendJson(res, 400, { error: 'selectedItemIds must be 1..100' }, jsonHeaders());
      return;
    }

    if (demo || cfg.demoMode) {
      // Idempotency before plan lookup — a consumed plan must still return the
      // original job when the same key+body is retried.
      const hash = requestHash({
        planId: String(body.planId || ''),
        selected,
        acknowledgeReboot: true,
        acknowledgeSiteOutage: !!body.acknowledgeSiteOutage,
      });
      for (const j of demoJobs.values()) {
        if (j.idempotencyKey === idem && j.userKey === user.key) {
          if (j.requestHash !== hash) {
            sendJson(res, 409, { error: 'idempotency key reused with different content' }, jsonHeaders());
            return;
          }
          sendJson(res, 202, publicJob(j), jsonHeaders({ 'X-Demo-Mode': 'true' }));
          return;
        }
      }
      const plan = demoPlans.get(String(body.planId || ''));
      if (!plan || plan.userKey !== user.key) {
        sendJson(res, 404, { error: 'plan not found or expired' }, jsonHeaders());
        return;
      }
      if (!plan.demo) {
        sendJson(res, 409, { error: 'live plan cannot be used in demo' }, jsonHeaders());
        return;
      }
      const chosen = plan.eligible.filter((e) => selected.includes(e.id));
      if (!chosen.length) {
        sendJson(res, 400, { error: 'no eligible items selected' }, jsonHeaders());
        return;
      }
      if (chosen.some((c) => c.isGateway) && body.acknowledgeSiteOutage !== true) {
        sendJson(res, 400, { error: 'acknowledgeSiteOutage required for gateway updates' }, jsonHeaders());
        return;
      }
      const job = {
        id: crypto.randomBytes(12).toString('hex'),
        demo: true,
        userKey: user.key,
        user: { provider: user.provider, user: user.user },
        idempotencyKey: idem,
        requestHash: hash,
        siteId: plan.siteId,
        siteName: plan.siteName,
        hostId: plan.hostId,
        status: 'running',
        createdAt: nowIso(),
        updatedAt: nowIso(),
        items: orderItems(chosen).map((c) => Object.assign({}, c, { status: 'queued' })),
      };
      demoJobs.set(job.id, job);
      demoPlans.delete(plan.id);
      withStoreAudit({
        kind: 'firmware.confirm',
        demo: true,
        jobId: job.id,
        user: user.key,
        site: plan.siteName,
        count: job.items.length,
      });
      setTimeout(() => advanceDemoJob(job.id), 800);
      sendJson(res, 202, publicJob(job), jsonHeaders({ 'X-Demo-Mode': 'true' }));
      return;
    }

    if (!liveOk()) {
      sendJson(res, 403, { error: 'Updates from NOC are turned off.' }, jsonHeaders());
      return;
    }
    const liveStore = requireStore(res, sendJson);
    if (!liveStore) return;
    const hash = requestHash({
      planId: String(body.planId || ''),
      selected,
      acknowledgeReboot: true,
      acknowledgeSiteOutage: !!body.acknowledgeSiteOutage,
    });
    // Peek plan for gateway ack / eligibility before the create transaction.
    const planPeek = liveStore.loadPlan(String(body.planId || ''));
    if (!planPeek || planPeek.userKey !== user.key) {
      // Still try createConfirmedJob for idempotent retries after plan consume.
      const existingIdem = liveStore.lookupIdempotency(user.key, idem);
      if (existingIdem && existingIdem.requestHash === hash) {
        const existingJob = liveStore.loadJob(existingIdem.jobId);
        sendJson(res, 202, publicJob(existingJob), jsonHeaders());
        return;
      }
      if (existingIdem) {
        sendJson(res, 409, { error: 'idempotency key reused with different content' }, jsonHeaders());
        return;
      }
      sendJson(res, 404, { error: 'plan not found or expired' }, jsonHeaders());
      return;
    }
    if (planPeek.demo) {
      sendJson(res, 409, { error: 'demo plan cannot be used live' }, jsonHeaders());
      return;
    }
    const chosen = orderItems(planPeek.eligible.filter((e) => selected.includes(e.id)));
    if (!chosen.length) {
      sendJson(res, 400, { error: 'no eligible items selected' }, jsonHeaders());
      return;
    }
    if (chosen.some((c) => c.isGateway) && body.acknowledgeSiteOutage !== true) {
      sendJson(res, 400, { error: 'acknowledgeSiteOutage required for gateway updates' }, jsonHeaders());
      return;
    }

    const created = liveStore.createConfirmedJob({
      userKey: user.key,
      user: { provider: user.provider, user: user.user },
      idempotencyKey: idem,
      requestHash: hash,
      planId: String(body.planId || ''),
      hostId: planPeek.hostId,
      siteId: planPeek.siteId,
      siteName: planPeek.siteName,
      internalReference: planPeek.internalReference,
      items: chosen,
      maxActiveConsoles: MAX_ACTIVE_CONSOLES,
    });
    if (!created.ok) {
      sendJson(res, created.status || 409, {
        error: created.error || 'could not create job',
        jobId: created.existingJobId || undefined,
      }, jsonHeaders());
      return;
    }
    if (!created.idempotent) {
      withStoreAudit({
        kind: 'firmware.confirm',
        jobId: created.job.id,
        user: user.key,
        provider: user.provider,
        site: created.job.siteName,
        hostId: created.job.hostId,
        count: (created.job.items || []).length,
      });
    }
    ensureWorkers();
    sendJson(res, 202, publicJob(created.job), jsonHeaders());
  }

  function advanceDemoJob(jobId) {
    const job = demoJobs.get(jobId);
    if (!job || job.status !== 'running') return;
    const next = job.items.find((it) => it.status === 'queued' || it.status === 'sending' || it.status === 'accepted' || it.status === 'updating');
    if (!next) {
      const anyFail = job.items.some((it) => it.status === 'failed' || it.status === 'unknown');
      job.status = anyFail ? 'failed' : 'succeeded';
      job.updatedAt = nowIso();
      job.summary = summarizeJob(job);
      withStoreAudit({ kind: 'firmware.completed', demo: true, jobId: job.id, status: job.status });
      return;
    }
    if (next.status === 'queued') {
      next.status = 'sending';
      job.updatedAt = nowIso();
      setTimeout(() => advanceDemoJob(jobId), 600);
      return;
    }
    if (next.status === 'sending') {
      if (next.forceFail) {
        next.status = 'failed';
        next.reason = 'Demo simulated failure';
        job.items.forEach((it) => {
          if (it.status === 'queued') {
            it.status = 'skipped';
            it.reason = 'Stopped after failure';
          }
        });
        job.status = 'failed';
        job.updatedAt = nowIso();
        job.summary = summarizeJob(job);
        withStoreAudit({ kind: 'firmware.item_failed', demo: true, jobId: job.id, device: next.name });
        return;
      }
      next.status = 'accepted';
      job.updatedAt = nowIso();
      withStoreAudit({ kind: 'firmware.accepted', demo: true, jobId: job.id, device: next.name });
      setTimeout(() => advanceDemoJob(jobId), 700);
      return;
    }
    if (next.status === 'accepted') {
      next.status = 'updating';
      job.updatedAt = nowIso();
      setTimeout(() => advanceDemoJob(jobId), 900);
      return;
    }
    if (next.status === 'updating') {
      next.status = 'succeeded';
      next.observedVersion = next.targetVersion;
      job.updatedAt = nowIso();
      withStoreAudit({ kind: 'firmware.item_succeeded', demo: true, jobId: job.id, device: next.name });
      setTimeout(() => advanceDemoJob(jobId), 500);
    }
  }

  function summarizeJob(job) {
    const items = job.items || [];
    const ok = items.filter((i) => i.status === 'succeeded').length;
    const fail = items.filter((i) => i.status === 'failed').length;
    const unk = items.filter((i) => i.status === 'unknown').length;
    const skip = items.filter((i) => i.status === 'skipped').length;
    return { succeeded: ok, failed: fail, unknown: unk, skipped: skip, total: items.length };
  }

  async function handleGetJob(req, res, ctx, jobId) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    const user = await requireUser(req, res, sendJson, { demo });
    if (!user) return;
    if (demo || cfg.demoMode) {
      const job = demoJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
        return;
      }
      sendJson(res, 200, publicJob(job), jsonHeaders({ 'X-Demo-Mode': 'true' }));
      return;
    }
    const gStore = requireStore(res, sendJson);
    if (!gStore) return;
    const job = gStore.loadJob(jobId);
    if (!job) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    sendJson(res, 200, publicJob(job), jsonHeaders());
  }

  async function handlePostStop(req, res, ctx, jobId) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    if (!requireBrowserPost(req, res, sendJson)) return;
    const user = await requireUser(req, res, sendJson, { demo, requireStart: true });
    if (!user) return;
    if (!requireCsrf(user, req, res, sendJson)) return;

    if (demo) {
      const job = demoJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
        return;
      }
      (job.items || []).forEach((it) => {
        if (it.status === 'queued' || it.status === 'preparing') {
          it.status = 'skipped';
          it.reason = 'Stopped by user';
          delete it.claimToken;
        }
      });
      const inFlight = (job.items || []).some((it) =>
        ['sending', 'accepted', 'updating'].includes(it.status));
      job.status = inFlight ? 'stopping' : 'stopped';
      job.updatedAt = nowIso();
      job.summary = summarizeJob(job);
      withStoreAudit({ kind: 'firmware.stop', demo: true, jobId: job.id, user: user.key });
      const body = publicJob(job);
      body.stopResult = inFlight ? 'stopping' : 'stopped';
      if (inFlight) {
        body.warning = 'One or more devices may already have received the update command.';
      }
      sendJson(res, 200, body, jsonHeaders({ 'X-Demo-Mode': 'true' }));
      return;
    }

    const stopStore = requireStore(res, sendJson);
    if (!stopStore) return;
    const stopped = stopStore.stopJob(jobId, 'Stopped by user');
    if (!stopped.ok) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    withStoreAudit({
      kind: 'firmware.stop',
      demo: false,
      jobId: jobId,
      user: user.key,
      stopResult: stopped.status,
    });
    const body = publicJob(stopped.job);
    body.stopResult = stopped.status;
    if (stopped.stopping) {
      body.warning = 'A device may already have received the update command; job is stopping, not stopped.';
    }
    sendJson(res, 200, body, jsonHeaders());
  }

  async function handlePostRecheck(req, res, ctx, jobId) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    if (!requireBrowserPost(req, res, sendJson)) return;
    const user = await requireUser(req, res, sendJson, { demo, requireStart: true });
    if (!user) return;
    if (!requireCsrf(user, req, res, sendJson)) return;
    if (demo) {
      const job = demoJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
        return;
      }
      sendJson(res, 200, publicJob(job), jsonHeaders({ 'X-Demo-Mode': 'true' }));
      return;
    }
    if (!liveOk()) {
      sendJson(res, 403, { error: 'live updates disabled' }, jsonHeaders());
      return;
    }
    const reStore = requireStore(res, sendJson);
    if (!reStore) return;
    const job = reStore.loadJob(jobId);
    if (!job) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    reStore.upsertWake({ jobId: job.id, kind: 'poll', dueAt: nowIso() });
    ensureWorkers();
    sendJson(res, 200, publicJob(job), jsonHeaders());
  }

  async function handlePostDismiss(req, res, ctx, jobId) {
    const sendJson = ctx.sendJson;
    const demo = !!ctx.demo;
    if (!requireBrowserPost(req, res, sendJson)) return;
    const user = await requireUser(req, res, sendJson, { demo, requireStart: true });
    if (!user) return;
    if (!requireCsrf(user, req, res, sendJson)) return;
    let body = {};
    try { body = await auth.parseJsonBody(req, 16384); } catch (e) {
      sendJson(res, e.status || 400, { error: e.message }, jsonHeaders());
      return;
    }
    if (body.confirmCheckedUniFi !== true) {
      sendJson(res, 400, { error: 'confirmCheckedUniFi required' }, jsonHeaders());
      return;
    }
    let job = demo ? demoJobs.get(jobId) : null;
    if (!demo) {
      const dStore = requireStore(res, sendJson);
      if (!dStore) return;
      job = dStore.loadJob(jobId);
    }
    if (!job) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    const hasUnknown = (job.items || []).some((it) => it.status === 'unknown');
    if (hasUnknown && body.acknowledgeUnknownMayStillApply !== true) {
      sendJson(res, 400, {
        error: 'acknowledgeUnknownMayStillApply required',
        reason: 'A timed-out or interrupted update may still reach the device. Confirm in UniFi before dismissing.',
      }, jsonHeaders());
      return;
    }
    if (demo) {
      job.status = 'dismissed';
      job.updatedAt = nowIso();
    } else {
      const dismissed = store.dismissJob(jobId, {
        acknowledgeUnknownMayStillApply: body.acknowledgeUnknownMayStillApply === true,
      });
      if (!dismissed.ok) {
        sendJson(res, dismissed.status || 409, {
          error: dismissed.error || dismissed.reason || 'cannot dismiss',
        }, jsonHeaders());
        return;
      }
      Object.assign(job, dismissed.job);
    }
    withStoreAudit({ kind: 'firmware.dismiss', demo: !!demo, jobId: job.id, user: user.key });
    sendJson(res, 200, publicJob(job), jsonHeaders(demo ? { 'X-Demo-Mode': 'true' } : {}));
  }

  function mergeActivityEvents(existing) {
    let audit = memoryAudit.slice();
    if (store) {
      try { audit = store.readRecentAudit(80).concat(audit); } catch (_) { /* ignore */ }
    }
    const events = [];
    audit.forEach((a) => {
      if (!a || !a.kind || !String(a.kind).startsWith('firmware.')) return;
      const demo = !!a.demo;
      if (a.kind === 'firmware.confirm') {
        events.push({
          id: 'firmware:start:' + a.jobId,
          ts: a.ts,
          kind: 'firmware',
          severity: 'warn',
          site: a.site || '',
          summary: (demo ? 'Demo: ' : '') + 'Firmware update started by ' + (a.user || 'user') + ': ' + (a.count || 0) + ' devices',
          detail: 'Job ' + a.jobId,
        });
      }
      if (a.kind === 'firmware.completed') {
        events.push({
          id: 'firmware:done:' + a.jobId,
          ts: a.ts,
          kind: 'firmware',
          severity: a.status === 'succeeded' ? 'ok' : 'crit',
          site: a.site || '',
          summary: (demo ? 'Demo: ' : '') + 'Firmware update ' + (a.status || 'completed'),
          detail: 'Job ' + a.jobId,
        });
      }
    });
    // Merge at response time, newest first, without writing into snapshot history
    const seen = new Set();
    const out = [];
    for (const ev of [...events, ...(existing || [])]) {
      if (!ev || !ev.id || seen.has(ev.id)) continue;
      seen.add(ev.id);
      out.push(ev);
      if (out.length >= 120) break;
    }
    return out;
  }

  function getRuntimeFlags(user, demo) {
    const cap = auth.firmwareCapability(cfg, user, { demo: !!demo });
    const configured = !!(demo || cfg.demoMode || isFirmwareAuthConfigured());
    let reason = configured ? (cap.reason || '') : 'not configured';
    let canStart = cap.canStartUpdates;
    if (!demo && liveOk()) {
      const opened = ensureStore();
      if (!opened.ok) {
        canStart = false;
        reason = opened.reason || opened.error || 'Firmware store unavailable';
      }
    } else if (!demo && !liveOk() && storeUnavailable) {
      // Updates off: do not open, but surface prior open failure if any.
      reason = reason || storeReason();
    }
    return {
      firmwareUpdatesLive: liveOk(),
      canStartFirmwareUpdates: canStart,
      readOnly: cap.readOnlyHeader || !canStart,
      firmwareReason: reason,
      firmwareConfigured: configured,
      storeAvailable: !!(store && !storeUnavailable),
    };
  }

  async function processWake() {
    if (workersStopped || !workerOwned) return;
    let due;
    try {
      due = store.dueWakeRecords(Date.now());
    } catch {
      return;
    }
    for (const rec of due) {
      if (workersStopped) return;
      if (rec.kind === 'execute' || rec.kind === 'poll') {
        try {
          await processJob(rec.jobId);
        } catch {
          // Store closed or transient failure — fail closed, never send further.
        }
      }
    }
  }

  /**
   * Immediate pre-send recheck: re-read the device on the same console/site and
   * confirm identity, online state, and that the expected target is still offered.
   * Nothing may be sent if this fails.
   */
  async function recheckDeviceBeforeSend(job, item, siteRef) {
    if (!job || !item || !siteRef || !job.hostId) {
      return { ok: false, reason: 'Pre-send recheck failed: missing console or site reference' };
    }
    let legacy;
    try {
      legacy = await unifi.fetchLegacyDevices(cfg, job.hostId, siteRef, deps.transport);
    } catch (err) {
      return { ok: false, reason: 'Pre-send recheck failed: could not re-read devices' };
    }
    if (!legacy || !legacy.ok) {
      return {
        ok: false,
        reason: 'Pre-send recheck failed: could not re-read devices on this console/site',
      };
    }
    const wantMac = unifi.normalizeMac(item.mac);
    if (!wantMac) {
      return { ok: false, reason: 'Pre-send recheck failed: device has no MAC' };
    }
    const device = (legacy.items || []).find((d) => unifi.normalizeMac(d.mac) === wantMac);
    if (!device) {
      return {
        ok: false,
        reason: 'Pre-send recheck failed: device not found on this console/site',
      };
    }
    const online = device.upgrading || String(device.state) === '1' || Number(device.state) === 1;
    if (!online) {
      return {
        ok: false,
        reason: 'Pre-send recheck failed: device is not online',
      };
    }
    if (!device.upgradable) {
      return {
        ok: false,
        reason: 'Pre-send recheck failed: device is no longer offered an update',
      };
    }
    const offered = device.upgrade_to_firmware || '';
    if (!offered || !unifi.versionsMatch(offered, item.targetVersion)) {
      return {
        ok: false,
        reason: 'Pre-send recheck failed: offered target version no longer matches the plan',
      };
    }
    return { ok: true, device: device };
  }

  async function processJob(jobId) {
    if (!liveOk()) return;
    if (processingJobs.has(jobId)) return;
    processingJobs.add(jobId);
    try {
      await processJobLocked(jobId);
    } finally {
      processingJobs.delete(jobId);
    }
  }

  async function processJobLocked(jobId) {
    const job = store.loadJob(jobId);
    if (!job || job.demo) return;
    if (!['running', 'queued'].includes(job.status)) {
      if (job.status === 'stopping') {
        store.finalizeJobIfComplete(jobId);
      }
      return;
    }

    const inFlight = (job.items || []).find((it) =>
      ['preparing', 'sending', 'accepted', 'updating'].includes(it.status));
    const current = inFlight || (job.items || []).find((it) => it.status === 'queued');

    if (!current) {
      const done = store.finalizeJobIfComplete(jobId);
      if (done.ok && done.job) {
        withStoreAudit({
          kind: 'firmware.completed',
          jobId: done.job.id,
          status: done.job.status,
          site: done.job.siteName,
        });
      }
      return;
    }

    // Another worker owns preparing — do not advance to the next device.
    if (current.status === 'preparing') {
      return;
    }

    if (current.status === 'queued') {
      const claimToken = crypto.randomBytes(12).toString('hex');
      const claimed = store.claimItemForSend(jobId, current.id, claimToken);
      if (!claimed.ok) return;

      const siteRef = claimed.job.internalReference || current.internalReference;
      const recheck = await recheckDeviceBeforeSend(claimed.job, current, siteRef);

      const afterRecheck = store.loadJob(jobId);
      if (!afterRecheck || !['running', 'queued'].includes(afterRecheck.status) || afterRecheck.stopRequested) {
        return;
      }
      const held = (afterRecheck.items || []).find((it) => it.id === current.id);
      if (!held || held.status !== 'preparing' || held.claimToken !== claimToken) return;

      if (!recheck.ok) {
        store.releaseItemClaim(jobId, current.id, claimToken, {
          status: 'skipped',
          reason: recheck.reason || 'Pre-send recheck failed',
        });
        withStoreAudit({
          kind: 'firmware.recheck_skip',
          jobId: jobId,
          device: current.name,
          reason: recheck.reason || 'Pre-send recheck failed',
        });
        store.upsertWake({
          jobId: jobId,
          kind: 'execute',
          dueAt: new Date(Date.now() + 200).toISOString(),
        });
        return;
      }

      const intent = store.confirmSendIntent(jobId, current.id, claimToken);
      if (!intent.ok) return; // stop/supersede — never send

      // Network only after the intent commit (point of no return).
      testPause('before_network_send', { jobId: jobId, itemId: current.id });

      const send = beginSendWithHardTimeout({
        hostId: intent.job.hostId,
        internalReference: siteRef,
        mac: current.mac,
      });
      const result = await send.outcome;

      let outcome = 'unknown';
      if (result.accepted) outcome = 'accepted';
      else if (result.failed) outcome = 'failed';

      const recorded = store.recordSendResult(jobId, current.id, {
        outcome: outcome,
        reason: outcome === 'failed' ? 'Update rejected'
          : (result.timedOut ? 'Send timed out'
            : (outcome === 'unknown' ? 'No confirmation from controller' : null)),
      });

      // Keep the worker stamp after a hard timeout until the request promise
      // actually settles (abort is not proof UniFi did not receive it).
      if (result.timedOut) {
        send.whenSettled.finally(() => {
          try { store.clearItemWorker(jobId, current.id); } catch (_) { /* ignore */ }
        });
      } else {
        try { store.clearItemWorker(jobId, current.id); } catch (_) { /* ignore */ }
      }
      if (!recorded.ok) return;

      if (outcome === 'accepted') {
        withStoreAudit({ kind: 'firmware.accepted', jobId: jobId, device: current.name });
      } else if (outcome === 'failed') {
        withStoreAudit({ kind: 'firmware.rejected', jobId: jobId, device: current.name });
      } else {
        withStoreAudit({ kind: 'firmware.unknown', jobId: jobId, device: current.name });
      }

      store.upsertWake({
        jobId: jobId,
        kind: outcome === 'accepted' ? 'poll' : 'execute',
        dueAt: new Date(Date.now() + (outcome === 'accepted' ? POLL_MS : 200)).toISOString(),
      });
      return;
    }

    // Poll progress via legacy list (read-only).
    const legacy = await unifi.fetchLegacyDevices(cfg, job.hostId, job.internalReference, deps.transport);
    let pollJob = store.loadJob(jobId);
    if (!pollJob || !['running', 'queued', 'stopping'].includes(pollJob.status)) return;
    const pollItem = (pollJob.items || []).find((it) => it.id === current.id);
    if (!pollItem || !['sending', 'accepted', 'updating'].includes(pollItem.status)) return;

    if (legacy.ok) {
      const byMac = new Map((legacy.items || []).map((d) => [d.mac, d]));
      const d = byMac.get(unifi.normalizeMac(pollItem.mac));
      if (d) {
        if (d.upgrading && pollItem.status !== 'updating') {
          store.updateItemStatus(jobId, pollItem.id, ['accepted', 'sending'], 'updating', {});
        }
        if (!d.upgrading && d.version && unifi.versionsMatch(d.version, pollItem.targetVersion) && String(d.state) !== '0') {
          store.updateItemStatus(jobId, pollItem.id, ['accepted', 'updating', 'sending'], 'succeeded', {
            observedVersion: d.version,
          });
          withStoreAudit({ kind: 'firmware.item_succeeded', jobId: jobId, device: pollItem.name });
        } else if (!d.upgrading && d.version && !unifi.versionsMatch(d.version, pollItem.targetVersion) &&
            pollItem.status === 'updating' &&
            pollItem.version && !unifi.versionsMatch(d.version, pollItem.version)) {
          store.updateItemStatus(jobId, pollItem.id, ['updating'], 'unknown', {
            observedVersion: d.version,
            reason: 'Device came back on a different version',
          });
          store.haltRemaining(jobId, 'Stopped after unknown result — confirm in UniFi before a new job');
          store.releaseConsoleLock(pollJob.hostId, pollJob.id, { unresolved: true });
        }
      }
    }

    pollJob = store.loadJob(jobId) || pollJob;
    const latest = (pollJob.items || []).find((it) => it.id === current.id) || pollItem;
    if (latest.sentAt && Date.now() - Date.parse(latest.sentAt) > UNKNOWN_AFTER_MS &&
        ['accepted', 'updating', 'sending'].includes(latest.status)) {
      if (latest.status === 'sending') {
        store.recordSendResult(jobId, latest.id, {
          outcome: 'unknown',
          reason: 'Timed out waiting for verification',
        });
      } else {
        store.updateItemStatus(jobId, latest.id, ['accepted', 'updating'], 'unknown', {
          reason: 'Timed out waiting for verification',
        });
        store.haltRemaining(jobId, 'Stopped after unknown result — confirm in UniFi before a new job');
        store.releaseConsoleLock(pollJob.hostId, pollJob.id, { unresolved: true });
      }
    }

    const after = store.loadJob(jobId);
    const afterItem = after && (after.items || []).find((it) => it.id === current.id);
    if (afterItem && ['succeeded', 'failed', 'unknown', 'skipped'].includes(afterItem.status)) {
      store.finalizeJobIfComplete(jobId);
      store.upsertWake({ jobId: jobId, kind: 'execute', dueAt: new Date(Date.now() + 200).toISOString() });
    } else {
      store.upsertWake({ jobId: jobId, kind: 'poll', dueAt: new Date(Date.now() + POLL_MS).toISOString() });
    }
  }

  function ensureWorkers() {
    if (workersStopped || wakeTimer) return;
    if (!liveOk()) return;
    const opened = ensureStore();
    if (!opened.ok || !store) return;
    if (!workerOwned) {
      try {
        workerOwned = store.tryAcquireProcessLock();
      } catch {
        workerOwned = false;
      }
    }
    if (!workerOwned) return;
    try {
      const recovered = store.recoverOrphanedState();
      (recovered.recovered || []).forEach((jobId) => {
        withStoreAudit({ kind: 'firmware.recovered_unknown', jobId: jobId });
      });
      store.listJobs().forEach((job) => {
        if (!job || job.demo) return;
        if (job.status === 'running' || job.status === 'queued') {
          store.upsertWake({ jobId: job.id, kind: 'execute', dueAt: nowIso() });
        }
      });
    } catch {
      return;
    }
    wakeTimer = setInterval(() => {
      processWake().catch(() => {});
    }, 60000);
    processWake().catch(() => {});
  }

  function startWorkers() {
    // Never open or run the send worker while live updates are off.
    if (!liveOk() && !deps.forceStore) {
      workersStopped = true;
      return;
    }
    workersStopped = false;
    ensureWorkers();
  }

  function stopWorkers() {
    workersStopped = true;
    if (wakeTimer) clearInterval(wakeTimer);
    wakeTimer = null;
    if (workerOwned && store) {
      try { store.releaseProcessLock(); } catch (_) { /* ignore */ }
    }
    workerOwned = false;
    if (store) {
      try { store.close(); } catch (_) { /* ignore */ }
      store = null;
    }
  }

  return {
    handleGetStatus,
    handleGetSession,
    handlePostPreview,
    handlePostJobs,
    handleGetJob,
    handlePostStop,
    handlePostRecheck,
    handlePostDismiss,
    mergeActivityEvents,
    getRuntimeFlags,
    startWorkers,
    stopWorkers,
    _demo: { fixtures: demoFixtures, jobs: demoJobs, plans: demoPlans, advance: advanceDemoJob },
    _store: store,
    _processJob: processJob,
    _recheckDeviceBeforeSend: recheckDeviceBeforeSend,
  };
}

module.exports = { createFirmwareUpdates };
