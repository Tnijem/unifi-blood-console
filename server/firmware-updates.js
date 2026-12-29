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
const { createStore } = require('./firmware-store');
const auth = require('./firmware-auth');
const unifiFw = require('../collector/sources/unifi-firmware');

const PLAN_TTL_MS = 5 * 60 * 1000;
const POLL_MS = 60 * 1000;
const UNKNOWN_AFTER_MS = 20 * 60 * 1000;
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
  const store = deps.store || createStore(cfg);
  const getOverview = deps.getOverviewPayload || (async () => ({}));
  const unifi = deps.unifiFirmware || unifiFw;
  const demoJobs = new Map();
  const demoPlans = new Map();
  let wakeTimer = null;
  let workerOwned = false;
  const processingJobs = new Set();

  function liveOk() {
    return isFirmwareLiveEnabled(cfg);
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
    const jobs = store.listJobs().filter((j) => !['dismissed'].includes(j.status)).slice(0, 50);
    sendJson(res, 200, {
      configured: true,
      demo: false,
      liveEnabled: liveOk(),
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
    return {
      id: job.id,
      status: job.status,
      siteId: job.siteId,
      siteName: job.siteName,
      hostId: job.hostId,
      demo: !!job.demo,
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
    store.savePlan(plan);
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
      store.appendAudit({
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
    // Idempotency before plan lookup — first create consumes the plan; retries
    // with the same key must return the original job, not "plan not found".
    const hash = requestHash({
      planId: String(body.planId || ''),
      selected,
      acknowledgeReboot: true,
      acknowledgeSiteOutage: !!body.acknowledgeSiteOutage,
    });
    const existingIdem = store.lookupIdempotency(user.key, idem);
    if (existingIdem) {
      if (existingIdem.requestHash !== hash) {
        sendJson(res, 409, { error: 'idempotency key reused with different content' }, jsonHeaders());
        return;
      }
      const existingJob = store.loadJob(existingIdem.jobId);
      sendJson(res, 202, publicJob(existingJob), jsonHeaders());
      return;
    }
    const plan = store.loadPlan(String(body.planId || ''));
    if (!plan || plan.userKey !== user.key) {
      sendJson(res, 404, { error: 'plan not found or expired' }, jsonHeaders());
      return;
    }
    if (plan.demo) {
      sendJson(res, 409, { error: 'demo plan cannot be used live' }, jsonHeaders());
      return;
    }
    if (new Date(plan.expiresAt).getTime() < Date.now()) {
      sendJson(res, 410, { error: 'plan expired' }, jsonHeaders());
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
    const jobId = crypto.randomBytes(12).toString('hex');
    const lock = store.acquireConsoleLock(plan.hostId, jobId);
    if (!lock.ok) {
      sendJson(res, 409, {
        error: 'console already has an active or unresolved firmware job',
        jobId: lock.existingJobId,
      }, jsonHeaders());
      return;
    }
    const activeConsoles = store.listJobs().filter((j) => j.status === 'running' || j.status === 'queued').length;
    if (activeConsoles >= MAX_ACTIVE_CONSOLES) {
      store.releaseConsoleLock(plan.hostId, jobId);
      sendJson(res, 429, { error: 'too many active console update jobs' }, jsonHeaders());
      return;
    }

    const job = {
      id: jobId,
      demo: false,
      userKey: user.key,
      user: { provider: user.provider, user: user.user },
      idempotencyKey: idem,
      requestHash: hash,
      siteId: plan.siteId,
      siteName: plan.siteName,
      hostId: plan.hostId,
      internalReference: plan.internalReference,
      status: 'running',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      items: orderItems(chosen).map((c) => Object.assign({}, c, { status: 'queued' })),
    };
    store.saveJob(job);
    store.rememberIdempotency(user.key, idem, job.id, hash);
    store.consumePlan(plan.id);
    store.appendAudit({
      kind: 'firmware.confirm',
      jobId: job.id,
      user: user.key,
      provider: user.provider,
      site: plan.siteName,
      hostId: plan.hostId,
      count: job.items.length,
    });
    store.upsertWake({
      jobId: job.id,
      kind: 'execute',
      dueAt: new Date(Date.now() + 100).toISOString(),
    });
    ensureWorkers();
    sendJson(res, 202, publicJob(job), jsonHeaders());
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
      store.appendAudit({ kind: 'firmware.completed', demo: true, jobId: job.id, status: job.status });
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
        store.appendAudit({ kind: 'firmware.item_failed', demo: true, jobId: job.id, device: next.name });
        return;
      }
      next.status = 'accepted';
      job.updatedAt = nowIso();
      store.appendAudit({ kind: 'firmware.accepted', demo: true, jobId: job.id, device: next.name });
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
      store.appendAudit({ kind: 'firmware.item_succeeded', demo: true, jobId: job.id, device: next.name });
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
    const job = store.loadJob(jobId);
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
    let job = demo ? demoJobs.get(jobId) : store.loadJob(jobId);
    if (!job) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    if (demo) {
      (job.items || []).forEach((it) => {
        if (it.status === 'queued' || it.status === 'preparing') {
          it.status = 'skipped';
          it.reason = 'Stopped by user';
          delete it.claimToken;
        }
      });
    } else {
      // Cancel markers first — a concurrent confirmSendIntent cannot send after this.
      (job.items || []).forEach((it) => {
        if (it.status === 'queued' || it.status === 'preparing') {
          store.cancelItem(job.id, it.id, 'Stopped by user');
        }
      });
      job = store.loadJob(jobId) || job;
    }
    if (!(job.items || []).some((it) => ['sending', 'accepted', 'updating'].includes(it.status))) {
      job.status = 'stopped';
    }
    job.updatedAt = nowIso();
    job.summary = summarizeJob(job);
    if (!demo) store.saveJob(job);
    store.appendAudit({ kind: 'firmware.stop', demo: !!demo, jobId: job.id, user: user.key });
    sendJson(res, 200, publicJob(job), jsonHeaders(demo ? { 'X-Demo-Mode': 'true' } : {}));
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
    const job = store.loadJob(jobId);
    if (!job) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    store.upsertWake({ jobId: job.id, kind: 'poll', dueAt: nowIso() });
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
    const job = demo ? demoJobs.get(jobId) : store.loadJob(jobId);
    if (!job) {
      sendJson(res, 404, { error: 'job not found' }, jsonHeaders());
      return;
    }
    job.status = 'dismissed';
    job.updatedAt = nowIso();
    if (!demo) {
      store.saveJob(job);
      store.releaseConsoleLock(job.hostId, job.id, {});
    }
    store.appendAudit({ kind: 'firmware.dismiss', demo: !!demo, jobId: job.id, user: user.key });
    sendJson(res, 200, publicJob(job), jsonHeaders(demo ? { 'X-Demo-Mode': 'true' } : {}));
  }

  function mergeActivityEvents(existing) {
    const audit = store.readRecentAudit(80);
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
    return {
      firmwareUpdatesLive: liveOk(),
      canStartFirmwareUpdates: cap.canStartUpdates,
      readOnly: cap.readOnlyHeader,
      firmwareReason: configured ? (cap.reason || '') : 'not configured',
      firmwareConfigured: configured,
    };
  }

  async function processWake() {
    if (!workerOwned) return;
    const due = store.dueWakeRecords(Date.now());
    for (const rec of due) {
      if (rec.kind === 'execute' || rec.kind === 'poll') {
        await processJob(rec.jobId);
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

  function haltRemainingItems(job, reason) {
    (job.items || []).forEach((it) => {
      if (it.status === 'queued' || it.status === 'preparing') {
        store.cancelItem(job.id, it.id, reason || 'Stopped after unknown result');
      }
    });
    return store.loadJob(job.id) || job;
  }

  async function processJobLocked(jobId) {
    const job = store.loadJob(jobId);
    if (!job || job.demo) return;
    if (!['running', 'queued'].includes(job.status)) return;

    // One device at a time. Never skip past preparing/sending/unresolved work,
    // and never finish or free the console while those states exist.
    const inFlight = (job.items || []).find((it) =>
      ['preparing', 'sending', 'accepted', 'updating'].includes(it.status));
    const current = inFlight || (job.items || []).find((it) => it.status === 'queued');

    if (!current) {
      if ((job.items || []).some((it) => ['preparing', 'sending', 'accepted', 'updating'].includes(it.status))) {
        return; // defensive — do not complete
      }
      const hasUnknown = (job.items || []).some((i) => i.status === 'unknown');
      const hasFailed = (job.items || []).some((i) => i.status === 'failed');
      if (hasUnknown) {
        // Leftover queued after an unknown must not auto-run — cancel them.
        const halted = haltRemainingItems(job, 'Stopped after unknown result — confirm in UniFi before a new job');
        halted.status = 'failed';
        halted.summary = summarizeJob(halted);
        halted.updatedAt = nowIso();
        store.saveJob(halted);
        store.releaseConsoleLock(halted.hostId, halted.id, { unresolved: true });
        store.appendAudit({ kind: 'firmware.completed', jobId: halted.id, status: halted.status, site: halted.siteName });
        return;
      }
      job.status = hasFailed ? 'failed' : 'succeeded';
      job.summary = summarizeJob(job);
      job.updatedAt = nowIso();
      store.saveJob(job);
      store.releaseConsoleLock(job.hostId, job.id, {});
      store.appendAudit({ kind: 'firmware.completed', jobId: job.id, status: job.status, site: job.siteName });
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

      // Always re-read after awaits — stop / another worker may have won.
      const afterRecheck = store.loadJob(jobId);
      if (!afterRecheck || !['running', 'queued'].includes(afterRecheck.status)) {
        // Job stopped — ensure cancel marker so intent cannot proceed.
        if (afterRecheck && afterRecheck.status === 'stopped') {
          store.cancelItem(jobId, current.id, 'Stopped by user');
        }
        return;
      }
      const held = (afterRecheck.items || []).find((it) => it.id === current.id);
      if (!held || held.status !== 'preparing' || held.claimToken !== claimToken) return;

      if (!recheck.ok) {
        store.releaseItemClaim(jobId, current.id, claimToken, {
          status: 'skipped',
          reason: recheck.reason || 'Pre-send recheck failed',
        });
        store.appendAudit({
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
      if (!intent.ok) {
        // Marker may exist without job transition (crash window) — never send;
        // promote to unknown so a person checks and remaining devices halt.
        if (intent.markerCreated) {
          const j = store.loadJob(jobId);
          if (j) {
            const it = (j.items || []).find((x) => x.id === current.id);
            if (it && (it.status === 'preparing' || it.status === 'sending')) {
              it.status = 'unknown';
              it.reason = 'Send intent recorded but interrupted — check UniFi; do not resend automatically';
              delete it.claimToken;
              store.saveJob(j);
              const halted = haltRemainingItems(j, 'Stopped after unknown result — confirm in UniFi before a new job');
              store.releaseConsoleLock(halted.hostId, halted.id, { unresolved: true });
            }
          }
        }
        return;
      }

      const result = await unifi.sendUpgradeCommand(cfg, {
        hostId: intent.job.hostId,
        internalReference: siteRef,
        mac: current.mac,
      }, deps.transport);

      const afterSend = store.loadJob(jobId);
      if (!afterSend) return;
      const sentItem = (afterSend.items || []).find((it) => it.id === current.id);
      if (!sentItem || sentItem.status !== 'sending') {
        // Another path already moved this item (should be rare); do not resend.
        return;
      }

      if (result.accepted) {
        sentItem.status = 'accepted';
        store.appendAudit({ kind: 'firmware.accepted', jobId: afterSend.id, device: sentItem.name });
      } else if (result.failed) {
        sentItem.status = 'failed';
        sentItem.reason = 'Update rejected';
        store.saveJob(afterSend);
        haltRemainingItems(afterSend, 'Stopped after failure');
        store.appendAudit({ kind: 'firmware.rejected', jobId: afterSend.id, device: sentItem.name });
        const failedJob = store.loadJob(jobId) || afterSend;
        failedJob.updatedAt = nowIso();
        store.saveJob(failedJob);
        store.upsertWake({
          jobId: failedJob.id,
          kind: 'poll',
          dueAt: new Date(Date.now() + POLL_MS).toISOString(),
        });
        return;
      } else {
        // Unknown outcome — person must check; never resend or continue batch.
        sentItem.status = 'unknown';
        sentItem.reason = 'No confirmation from controller';
        store.saveJob(afterSend);
        const halted = haltRemainingItems(afterSend, 'Stopped after unknown result — confirm in UniFi before a new job');
        store.releaseConsoleLock(halted.hostId, halted.id, { unresolved: true });
        store.appendAudit({ kind: 'firmware.unknown', jobId: halted.id, device: sentItem.name });
        halted.updatedAt = nowIso();
        store.saveJob(halted);
        store.upsertWake({
          jobId: halted.id,
          kind: 'execute',
          dueAt: new Date(Date.now() + 200).toISOString(),
        });
        return;
      }
      afterSend.updatedAt = nowIso();
      store.saveJob(afterSend);
      store.upsertWake({
        jobId: afterSend.id,
        kind: 'poll',
        dueAt: new Date(Date.now() + POLL_MS).toISOString(),
      });
      return;
    }

    // Poll progress via legacy list (read-only). Never treat unknown as resendable.
    let pollJob = job;
    let pollItem = current;
    const legacy = await unifi.fetchLegacyDevices(cfg, job.hostId, job.internalReference, deps.transport);
    pollJob = store.loadJob(jobId) || pollJob;
    if (!['running', 'queued'].includes(pollJob.status)) return;
    pollItem = (pollJob.items || []).find((it) => it.id === current.id) || pollItem;
    if (!['sending', 'accepted', 'updating'].includes(pollItem.status)) return;

    if (legacy.ok) {
      const byMac = new Map((legacy.items || []).map((d) => [d.mac, d]));
      const d = byMac.get(unifi.normalizeMac(pollItem.mac));
      if (d) {
        if (d.upgrading) pollItem.status = 'updating';
        if (!d.upgrading && d.version && unifi.versionsMatch(d.version, pollItem.targetVersion) && String(d.state) !== '0') {
          pollItem.status = 'succeeded';
          pollItem.observedVersion = d.version;
          store.appendAudit({ kind: 'firmware.item_succeeded', jobId: pollJob.id, device: pollItem.name });
        } else if (!d.upgrading && d.version && !unifi.versionsMatch(d.version, pollItem.targetVersion) && pollItem.status === 'updating') {
          if (d.version && pollItem.version && !unifi.versionsMatch(d.version, pollItem.version)) {
            pollItem.observedVersion = d.version;
            pollItem.status = 'unknown';
            pollItem.reason = 'Device came back on a different version';
          }
        }
      }
    }
    if (pollItem.sentAt && Date.now() - Date.parse(pollItem.sentAt) > UNKNOWN_AFTER_MS &&
        ['accepted', 'updating', 'sending'].includes(pollItem.status)) {
      pollItem.status = 'unknown';
      pollItem.reason = 'Timed out waiting for verification';
      store.saveJob(pollJob);
      pollJob = haltRemainingItems(pollJob, 'Stopped after unknown result — confirm in UniFi before a new job');
      store.releaseConsoleLock(pollJob.hostId, pollJob.id, { unresolved: true });
    }
    pollJob.updatedAt = nowIso();
    store.saveJob(pollJob);
    if (['succeeded', 'failed', 'unknown', 'skipped'].includes(pollItem.status)) {
      store.upsertWake({ jobId: pollJob.id, kind: 'execute', dueAt: new Date(Date.now() + 200).toISOString() });
    } else {
      store.upsertWake({ jobId: pollJob.id, kind: 'poll', dueAt: new Date(Date.now() + POLL_MS).toISOString() });
    }
  }

  function ensureWorkers() {
    if (wakeTimer) return;
    if (!workerOwned) {
      workerOwned = store.tryAcquireProcessLock();
    }
    if (!workerOwned) return;
    // Crash recovery:
    // - send marker or status=sending → unknown; halt remaining (never auto-continue)
    // - preparing with no send marker → requeue (nothing was sent)
    store.listJobs().forEach((job) => {
      if (!job || job.demo) return;
      if (!['running', 'queued'].includes(job.status)) return;
      let dirty = false;
      let hitUnknown = false;
      (job.items || []).forEach((it) => {
        const marker = store.readItemMarker(job.id, it.id);
        if (it.status === 'sending' || (marker && marker.kind === 'send' &&
            ['sending', 'preparing'].includes(it.status))) {
          it.status = 'unknown';
          it.reason = 'Interrupted while sending — check UniFi; do not resend automatically';
          delete it.claimToken;
          dirty = true;
          hitUnknown = true;
        } else if (it.status === 'preparing') {
          it.status = 'queued';
          delete it.claimToken;
          delete it.claimedAt;
          dirty = true;
          store.releaseClaimFile(job.id, it.id, null);
        }
      });
      if (dirty) store.saveJob(job);
      if (hitUnknown) {
        const halted = haltRemainingItems(job, 'Stopped after unknown result — confirm in UniFi before a new job');
        halted.status = 'failed';
        halted.summary = summarizeJob(halted);
        halted.updatedAt = nowIso();
        store.saveJob(halted);
        store.releaseConsoleLock(halted.hostId, halted.id, { unresolved: true });
        store.appendAudit({ kind: 'firmware.recovered_unknown', jobId: halted.id, status: halted.status });
        return;
      }
      if (job.status === 'running') {
        store.upsertWake({ jobId: job.id, kind: 'execute', dueAt: nowIso() });
      }
    });
    wakeTimer = setInterval(() => {
      processWake().catch(() => {});
    }, 60000);
    processWake().catch(() => {});
  }

  function startWorkers() {
    ensureWorkers();
  }

  function stopWorkers() {
    if (wakeTimer) clearInterval(wakeTimer);
    wakeTimer = null;
    if (workerOwned) store.releaseProcessLock();
    workerOwned = false;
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
