/**
 * NOC firmware update UI — shared across HiFi / UniFi / Robbie.
 * Demo simulates; live updates require server enablement + allowlists.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.UniFiFirmwareUpdates = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  let hooks = {};
  let session = null;
  let statusCache = null;
  let pollTimer = 0;
  let activeJobId = null;
  let activeJobTerminal = false;
  let lastFocus = null;
  let lastFocusId = null;
  let scrollLockHeld = false;
  let linkContext = null;

  function esc(s) {
    if (hooks.esc) return hooks.esc(s);
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function isDemo() {
    return hooks.isDemoMode ? !!hooks.isDemoMode() : false;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function ensureModal() {
    let el = $('firmware-update-modal');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'firmware-update-modal';
    el.className = 'firmware-modal-backdrop';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'firmware-modal-title');
    el.innerHTML =
      '<div class="firmware-modal-panel">' +
        '<div class="firmware-modal-head">' +
          '<h2 id="firmware-modal-title">Update</h2>' +
          '<button type="button" class="btn btn-ghost firmware-modal-close" data-fw="close" aria-label="Close">Close</button>' +
        '</div>' +
        '<div class="firmware-modal-body" id="firmware-modal-body" tabindex="-1"></div>' +
        '<div class="firmware-modal-foot" id="firmware-modal-foot"></div>' +
        '<div class="skip-link" id="firmware-live" aria-live="polite"></div>' +
      '</div>';
    document.body.appendChild(el);
    el.addEventListener('click', (ev) => {
      if (ev.target === el) closeModal();
    });
    return el;
  }

  function announce(msg) {
    const live = $('firmware-live');
    if (live) live.textContent = msg || '';
  }

  function applyReadOnlyHeader(canStart) {
    const tag = document.querySelector('.topbar .micro-tag');
    if (!tag || tag.id === 'demo-tag' || tag.classList.contains('demo-tag')) {
      // find the Read-Only tag specifically
    }
    const tags = document.querySelectorAll('.topbar .micro-tag');
    tags.forEach((t) => {
      if (t.id === 'demo-tag' || t.classList.contains('demo-tag')) return;
      const text = (t.textContent || '').trim().toLowerCase();
      if (text === 'read-only' || text === 'updates enabled' || t.dataset.fwTag === '1') {
        t.dataset.fwTag = '1';
        if (canStart) {
          t.textContent = 'Updates enabled';
          t.hidden = false;
        } else {
          t.textContent = 'Read-Only';
          t.hidden = false;
        }
      }
    });
  }

  function firmwareConfigured() {
    if (isDemo()) return true;
    if (hooks.isFirmwareConfigured) return !!hooks.isFirmwareConfigured();
    if (session && session.configured === false) return false;
    return true;
  }

  async function refreshSession() {
    if (!hooks.fetchJson) return null;
    if (!firmwareConfigured() && !isDemo()) {
      session = null;
      applyReadOnlyHeader(false);
      return null;
    }
    try {
      const path = '/api/firmware/session' + (isDemo() ? '?demo=1' : '');
      const res = await hooks.fetchJson(path);
      session = (res && res.ok && res.data) ? res.data : null;
      if (session && session.configured === false) {
        applyReadOnlyHeader(false);
        return session;
      }
      applyReadOnlyHeader(!!(session && session.capabilities && session.capabilities.canStartUpdates));
      return session;
    } catch (e) {
      session = null;
      applyReadOnlyHeader(false);
      return null;
    }
  }

  async function fetchStatus() {
    if (!hooks.fetchJson) return null;
    if (!firmwareConfigured() && !isDemo()) {
      statusCache = null;
      return null;
    }
    const path = '/api/firmware/status' + (isDemo() ? '?demo=1' : '');
    const res = await hooks.fetchJson(path);
    statusCache = (res && res.ok && res.data) ? res.data : null;
    return statusCache;
  }

  function csrfHeaders() {
    const h = { 'Content-Type': 'application/json' };
    if (session && session.csrfToken) h['X-NOC-CSRF'] = session.csrfToken;
    return h;
  }

  async function apiPost(path, body) {
    await refreshSession();
    const url = path + (isDemo() ? (path.includes('?') ? '&' : '?') + 'demo=1' : '');
    const payload = Object.assign({}, body || {});
    if (isDemo()) payload.demo = true;
    const res = await hooks.fetchJson(url, {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res || !res.ok) {
      const err = new Error((res && res.data && res.data.error) || (res && res.reason) || 'Request failed');
      err.status = res && res.status;
      throw err;
    }
    return res.data;
  }

  function rememberFocus(el) {
    const node = el || document.activeElement;
    lastFocus = node;
    lastFocusId = null;
    if (node && node.getAttribute) {
      lastFocusId = node.getAttribute('data-fw-focus-id') || node.id || null;
    }
  }

  function restoreFocus() {
    let target = null;
    if (lastFocusId) {
      target = document.querySelector('[data-fw-focus-id="' + lastFocusId.replace(/"/g, '') + '"]') ||
        document.getElementById(lastFocusId);
    }
    if (!target && lastFocus && lastFocus.isConnected && lastFocus.focus) target = lastFocus;
    if (target) {
      // Keep phone site cards expanded so the Update control stays reachable.
      const card = target.closest && target.closest('.site-card[data-compact-collapsible]');
      if (card) {
        card.classList.add('is-expanded');
        const siteId = card.getAttribute('data-site-id');
        if (siteId && hooks.rememberExpandedSite) hooks.rememberExpandedSite(siteId);
      }
      if (target.focus) {
        try { target.focus(); } catch (_) {}
      }
    }
    lastFocus = null;
    lastFocusId = null;
  }

  function openModal() {
    const el = ensureModal();
    const wasHidden = !!el.hidden;
    if (wasHidden) rememberFocus(document.activeElement);
    el.hidden = false;
    // Lock once per open — progress refreshes must not nest scroll locks.
    if (!scrollLockHeld && hooks.lockBackgroundScroll) {
      hooks.lockBackgroundScroll();
      scrollLockHeld = true;
    }
    const cancel = el.querySelector('[data-fw="cancel"], [data-fw="close"]');
    if (cancel) cancel.focus();
    // Capture so Escape is handled before the drilldown window listener.
    document.addEventListener('keydown', onKey, true);
  }

  function closeModal() {
    stopPoll();
    const el = $('firmware-update-modal');
    if (el) el.hidden = true;
    if (scrollLockHeld && hooks.unlockBackgroundScroll) {
      hooks.unlockBackgroundScroll();
      scrollLockHeld = false;
    }
    document.removeEventListener('keydown', onKey, true);
    activeJobId = null;
    activeJobTerminal = false;
    restoreFocus();
  }

  function onKey(ev) {
    if (ev.key === 'Escape') {
      const foot = $('firmware-modal-foot');
      const confirming = foot && foot.querySelector('[data-fw="confirm"]');
      // Always stop so the drilldown under us does not also close.
      ev.preventDefault();
      ev.stopPropagation();
      if (confirming && !confirming.disabled) {
        closeModal();
      } else if (!activeJobId || activeJobTerminal) {
        // Result / idle dialogs close; in-flight jobs keep Escape ignored.
        closeModal();
      }
    }
  }

  function setBody(html) {
    const body = $('firmware-modal-body');
    if (body) body.innerHTML = html;
  }

  function setFoot(html) {
    const foot = $('firmware-modal-foot');
    if (foot) foot.innerHTML = html;
  }

  function setTitle(t) {
    const title = $('firmware-modal-title');
    if (title) title.textContent = t;
  }

  function resolveLinkContext(ctx) {
    ctx = Object.assign({}, linkContext || {}, ctx || {});
    const app = ctx.app || 'network';
    let hostId = ctx.hostId || null;
    let hostType = ctx.hostType || null;
    let siteSlug = ctx.siteSlug || null;
    const model = hooks.getModel ? hooks.getModel() : null;
    if (model && hostId) {
      const host = (model.hosts || []).find((h) => h.id === hostId);
      if (host) hostType = hostType || host.hostType || null;
      if (!siteSlug && Array.isArray(model.sites)) {
        const site = model.sites.find((s) => s.hostId === hostId && (!ctx.siteId || s.id === ctx.siteId || s.siteId === ctx.siteId));
        if (site) siteSlug = site.siteSlug || null;
      }
    }
    return { app: app, hostId: hostId, hostType: hostType, siteSlug: siteSlug, siteId: ctx.siteId || null };
  }

  function cloudLink(label, ctx) {
    const resolved = resolveLinkContext(ctx);
    if (hooks.cloudLinkHtml && hooks.cloudUrl) {
      const href = hooks.cloudUrl(resolved.app, resolved.hostId, resolved.hostType, resolved.siteSlug);
      return hooks.cloudLinkHtml(
        href,
        label || 'Open UniFi',
        '',
        isDemo() ? 'Cloud console link is off in demo — no live UniFi session' : 'Open in UniFi'
      );
    }
    if (isDemo()) {
      return '<span class="cloud-link cloud-link-disabled" aria-disabled="true" title="Cloud console link is off in demo">' +
        esc(label || 'Open UniFi') + ' <em class="demo-link-off-hint">(demo · link off)</em></span>';
    }
    // Fail closed to Site Manager root only when no host is known.
    const fallback = resolved.hostId
      ? ('https://unifi.ui.com/consoles/' + encodeURIComponent(resolved.hostId) + '/' +
        (resolved.app === 'network'
          ? ('network/' + encodeURIComponent(resolved.siteSlug || 'default') + '/dashboard')
          : (resolved.app === 'access' ? 'access' : 'protect/dashboard')))
      : 'https://unifi.ui.com';
    return '<a class="cloud-link" href="' + esc(fallback) + '" target="_blank" rel="noopener noreferrer">' +
      esc(label || 'Open UniFi') + ' <span aria-hidden="true">↗</span></a>';
  }

  function showDisabled(opts) {
    opts = opts || {};
    linkContext = resolveLinkContext(opts);
    setTitle('Updates unavailable');
    setBody(
      '<p>Updates from NOC are turned off. Update this site in UniFi.</p>' +
      '<p>' + cloudLink('Open UniFi', linkContext) + '</p>'
    );
    setFoot('<button type="button" class="btn btn-ghost" data-fw="cancel">Cancel</button>');
    openModal();
  }

  function showUnifiFallback(opts) {
    opts = opts || {};
    linkContext = resolveLinkContext(opts);
    setTitle(opts.title || 'Update in UniFi');
    let html = '';
    if (isDemo()) html += '<p class="firmware-demo-banner"><strong>Demo — no device will be changed</strong></p>';
    html += '<p>' + esc(opts.message || 'UniFi OS and application updates must currently be done in UniFi.') + '</p>';
    if (opts.current || opts.target) {
      html += '<p class="mono">Current: ' + esc(opts.current || '—') +
        (opts.target ? ' → Target: ' + esc(opts.target) : '') + '</p>';
    }
    if (opts.outage) {
      html += '<p class="firmware-warn"><strong>' + esc(opts.outage) + '</strong></p>';
    }
    html += '<p>' + cloudLink('Open UniFi', linkContext) + '</p>';
    setBody(html);
    setFoot('<button type="button" class="btn btn-ghost" data-fw="cancel">Cancel</button>');
    openModal();
  }

  function renderConfirm(plan, opts) {
    opts = opts || {};
    linkContext = resolveLinkContext({
      hostId: plan.hostId || opts.hostId,
      siteId: plan.siteId || opts.siteId,
      app: 'network',
    });
    setTitle('Update ' + (plan.siteName || opts.deviceName || 'devices'));
    let html = '';
    if (plan.demo || isDemo()) {
      html += '<p class="firmware-demo-banner"><strong>Demo — no device will be changed</strong></p>';
    }
    html += '<table class="data-table firmware-plan-table"><thead><tr>' +
      '<th scope="col">Select</th><th scope="col">Device</th><th scope="col">Model</th>' +
      '<th scope="col">Current</th><th scope="col">Target</th></tr></thead><tbody>';
    (plan.eligible || []).forEach((row) => {
      const pre = opts.preselectGateway
        ? true
        : !row.isGateway;
      html += '<tr data-item-id="' + esc(row.id) + '">' +
        '<td data-label="Select"><input type="checkbox" class="fw-select" data-id="' + esc(row.id) + '" data-gateway="' + (row.isGateway ? '1' : '0') + '"' +
          (pre ? ' checked' : '') + ' /></td>' +
        '<td data-label="Device" class="fw-cell-name">' + esc(row.name) + '</td>' +
        '<td data-label="Model" class="fw-cell-model">' + esc(row.model) + '</td>' +
        '<td data-label="Current" class="mono">' + esc(row.version) + '</td>' +
        '<td data-label="Target" class="mono">' + esc(row.targetVersion) + '</td></tr>';
    });
    html += '</tbody></table>';
    if ((plan.excluded || []).length) {
      html += '<h3 class="firmware-excluded-title">Cannot update from NOC</h3><ul class="firmware-excluded">';
      plan.excluded.forEach((ex) => {
        html += '<li><strong>' + esc(ex.name) + '</strong> — ' + esc(ex.reason || '') +
          (ex.openInUnifi ? ' ' + cloudLink('Open UniFi', linkContext) : '') + '</li>';
      });
      html += '</ul>';
    }
    html += '<p class="firmware-warn">These devices will restart during the update. Connected clients may lose service for several minutes. Do not disconnect power while they are updating.</p>';
    html += '<div id="firmware-gateway-warn" hidden>' +
      '<p class="firmware-warn"><strong>This update can take the entire site offline.</strong> Internet access, remote management and all devices behind this gateway will be unavailable until it returns.</p>' +
      '<label class="firmware-ack"><input type="checkbox" id="fw-ack-outage" /> I understand this can take the site offline</label>' +
      '</div>';
    setBody(html);
    let foot =
      '<button type="button" class="btn btn-ghost" data-fw="cancel">Cancel</button>';
    if (plan.demo || isDemo()) {
      foot += '<button type="button" class="btn btn-ghost" data-fw="demo-fail" title="Demo only — runs the canned failure path">' +
        'Demo: simulate failure</button>';
    }
    foot += '<button type="button" class="btn" data-fw="confirm" disabled>Update 0 devices</button>';
    setFoot(foot);
    openModal();
    bindConfirm(plan);
  }

  function bindConfirm(plan) {
    const body = $('firmware-modal-body');
    const btn = document.querySelector('[data-fw="confirm"]');
    function sync() {
      const boxes = [...body.querySelectorAll('.fw-select')];
      const selected = boxes.filter((b) => b.checked);
      const hasGw = selected.some((b) => b.getAttribute('data-gateway') === '1');
      const gwWarn = $('firmware-gateway-warn');
      if (gwWarn) gwWarn.hidden = !hasGw;
      const ack = $('fw-ack-outage');
      const okAck = !hasGw || (ack && ack.checked);
      if (btn) {
        btn.disabled = selected.length === 0 || !okAck;
        btn.textContent = 'Update ' + selected.length + ' device' + (selected.length === 1 ? '' : 's');
      }
    }
    body.addEventListener('change', sync);
    sync();
    if (btn) {
      btn.onclick = async () => {
        const selected = [...body.querySelectorAll('.fw-select:checked')].map((b) => b.getAttribute('data-id'));
        const hasGw = [...body.querySelectorAll('.fw-select:checked')].some((b) => b.getAttribute('data-gateway') === '1');
        btn.disabled = true;
        announce('Starting update…');
        try {
          const job = await apiPost('/api/firmware/jobs', {
            planId: plan.planId,
            idempotencyKey: (crypto.randomUUID && crypto.randomUUID()) ||
              ('idem-' + Date.now() + '-' + Math.random().toString(16).slice(2)),
            selectedItemIds: selected,
            acknowledgeReboot: true,
            acknowledgeSiteOutage: hasGw,
          });
          showProgress(job);
        } catch (e) {
          announce('Could not start update');
          setBody('<p class="firmware-warn">' + esc((e && e.message) || 'Request failed') + '</p>');
          setFoot('<button type="button" class="btn btn-ghost" data-fw="cancel">Close</button>');
        }
      };
    }
  }

  function showProgress(job) {
    activeJobId = job && job.id;
    const active = job && (job.status === 'running' || job.status === 'queued' || job.status === 'stopping');
    activeJobTerminal = !active;
    if (job && job.hostId) {
      linkContext = resolveLinkContext({ hostId: job.hostId, siteId: job.siteId, app: 'network' });
    }
    setTitle(job.status === 'stopping'
      ? ('Stopping updates — ' + (job.siteName || 'devices'))
      : ('Updating ' + (job.siteName || 'devices')));
    renderJobBody(job);
    const hasUnknown = !!(job.items && job.items.some((i) => i.status === 'unknown'));
    setFoot(
      '<button type="button" class="btn btn-ghost" data-fw="cancel">Close</button>' +
      (job.status === 'running'
        ? '<button type="button" class="btn btn-ghost" data-fw="stop">Stop remaining</button>'
        : '') +
      (hasUnknown
        ? '<button type="button" class="btn btn-ghost" data-fw="recheck">Check again</button>' +
          '<button type="button" class="btn" data-fw="dismiss" disabled aria-disabled="true">Dismiss after UniFi check</button>'
        : '')
    );
    openModal();
    if (!activeJobTerminal) startPoll(job.id);
    else stopPoll();
  }

  function renderJobBody(job) {
    let html = '';
    if (job.demo || isDemo()) {
      html += '<p class="firmware-demo-banner"><strong>Demo — no device will be changed</strong></p>';
    }
    const stopping = job.status === 'stopping' || job.stopResult === 'stopping';
    if (stopping) {
      html += '<div class="firmware-stopping-banner" role="status">' +
        '<p class="firmware-warn"><strong>Stopping…</strong></p>' +
        '<p class="firmware-warn">' +
          esc(job.warning || 'A device may already have received the update command; job is stopping, not stopped.') +
        '</p>' +
        '</div>';
    }
    const hasUnknown = (job.items || []).some((it) => it.status === 'unknown');
    if (hasUnknown) {
      html += '<div class="firmware-dismiss-warn" role="status">' +
        '<p class="firmware-warn"><strong>Check UniFi before dismissing</strong></p>' +
        '<p class="firmware-warn">A timed-out or interrupted update may still reach the device after this job ends. Confirm the device state in UniFi before releasing the console.</p>' +
        '<label class="firmware-ack">' +
          '<input type="checkbox" data-fw="ack-unknown" />' +
          '<span>I checked UniFi and understand a timed-out update may still apply</span>' +
        '</label>' +
        '</div>';
    }
    html += '<ul class="firmware-job-items">';
    (job.items || []).forEach((it) => {
      html += '<li><strong>' + esc(it.name) + '</strong> ' +
        '<span class="mono">' + esc(it.version) + ' → ' + esc(it.targetVersion) + '</span> — ' +
        '<span class="firmware-item-status">' + esc(it.status) + '</span>' +
        (it.reason ? ' <span class="muted">(' + esc(it.reason) + ')</span>' : '') +
        '</li>';
    });
    html += '</ul>';
    if (job.summary) {
      html += '<p>Succeeded ' + job.summary.succeeded + ' · Failed ' + job.summary.failed +
        ' · Unknown ' + job.summary.unknown + ' · Skipped ' + job.summary.skipped +
        ' of ' + job.summary.total + '</p>';
    }
    setBody(html);
    announce(stopping ? 'Stopping — a device may already have received the update' : ('Job ' + (job.status || '')));
  }

  function startPoll(jobId) {
    stopPoll();
    pollTimer = setInterval(async () => {
      try {
        const path = '/api/firmware/jobs/' + encodeURIComponent(jobId) + (isDemo() ? '?demo=1' : '');
        const res = await hooks.fetchJson(path);
        if (!res || !res.ok || !res.data) return;
        const job = res.data;
        renderJobBody(job);
        if (job.status === 'stopping') {
          setTitle('Stopping updates — ' + (job.siteName || 'devices'));
        }
        if (job.status !== 'running' && job.status !== 'queued' && job.status !== 'stopping') {
          stopPoll();
          showProgress(job); // refresh footer actions (does not re-lock scroll)
          if (hooks.onActivityRefresh) hooks.onActivityRefresh();
        }
      } catch (_) { /* keep polling */ }
    }, 5000);
  }

  function stopPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = 0;
  }

  async function openUpdateFlow(opts) {
    opts = opts || {};
    ensureModal();
    linkContext = resolveLinkContext({
      hostId: opts.hostId,
      siteId: opts.siteId,
      app: opts.kind === 'protect' ? 'protect' : (opts.kind === 'access' ? 'access' : 'network'),
    });
    await refreshSession();
    const canStart = session && session.capabilities && session.capabilities.canStartUpdates;
    const live = session && session.liveEnabled;

    if (opts.kind && opts.kind !== 'network') {
      const messages = {
        console: 'UniFi OS and application updates must currently be done in UniFi.',
        application: 'UniFi OS and application updates must currently be done in UniFi.',
        protect: 'Update Protect and Access devices in UniFi.',
        access: 'Update Protect and Access devices in UniFi.',
      };
      showUnifiFallback({
        title: 'Update in UniFi',
        message: messages[opts.kind] || messages.console,
        current: opts.current,
        target: opts.target,
        hostId: opts.hostId,
        siteId: opts.siteId,
        app: opts.kind === 'protect' ? 'protect' : (opts.kind === 'access' ? 'access' : 'network'),
        outage: opts.kind === 'console'
          ? 'Updating a console can take every site on that console offline.'
          : (opts.kind === 'application'
            ? 'Updating an application interrupts that application, such as camera recording/viewing or access control.'
            : ''),
      });
      return;
    }

    if (!canStart && !isDemo()) {
      if (!live) {
        showDisabled({ hostId: opts.hostId, siteId: opts.siteId });
        return;
      }
      showUnifiFallback({
        message: (session && session.capabilities && session.capabilities.reason) ||
          'Your NOC account can view updates but can\'t start them.',
        hostId: opts.hostId,
        siteId: opts.siteId,
      });
      return;
    }

    try {
      // Demo inventory is synthetic; map any UI click onto the canned demo plan.
      const previewBody = isDemo()
        ? {
            siteId: opts.forceFail ? 'demo-site-south' : 'demo-site-north',
            deviceIds: opts.deviceId || opts.deviceIds
              ? (opts.forceFail ? ['demo-dev-ap-fail'] : ['demo-dev-ap-lobby', 'demo-dev-sw-core'])
              : undefined,
          }
        : {
            siteId: opts.siteId,
            deviceIds: opts.deviceId ? [opts.deviceId] : opts.deviceIds,
          };
      const plan = await apiPost('/api/firmware/preview', previewBody);
      if (!(plan.eligible || []).length && (plan.excluded || []).length) {
        const ex = plan.excluded[0];
        showUnifiFallback({
          title: 'Update in UniFi',
          message: ex.reason || 'This site must be updated in UniFi.',
          current: ex.version,
          target: ex.targetVersion,
        });
        return;
      }
      renderConfirm(plan, {
        preselectGateway: !!(opts.deviceId && plan.eligible && plan.eligible.some((e) => e.id === opts.deviceId && e.isGateway)),
        deviceName: opts.deviceName,
      });
    } catch (e) {
      showUnifiFallback({
        message: (e && e.message) || 'Unable to prepare an update plan.',
      });
    }
  }

  function countUpdatesForSite(site) {
    if (!site) return 0;
    let n = Number(site.pendingUpdates || 0) || 0;
    if (statusCache && statusCache.sites) {
      const row = statusCache.sites.find((s) => s.siteId === site.id || s.hostId === site.hostId);
      if (row) n = Math.max(n, row.deviceUpdateCount || 0) + (row.consoleUpdate ? 1 : 0) +
        ((row.applicationUpdates && row.applicationUpdates.length) || 0);
    }
    return n;
  }

  function focusIdForSite(site) {
    return 'fw-update-site-' + String((site && (site.id || site.hostId)) || 'unknown');
  }

  function focusIdForDevice(device) {
    return 'fw-update-device-' + String((device && device.id) || 'unknown');
  }

  function renderSiteUpdateButton(site) {
    const n = countUpdatesForSite(site);
    if (n <= 0 && !(site && site.pendingUpdates > 0)) {
      // still show if any device hasUpdate on this host
      const model = hooks.getModel && hooks.getModel();
      const has = model && model.devices && model.devices.some((d) => d.hostId === site.hostId && d.hasUpdate);
      if (!has) return '';
    }
    const count = Math.max(n, 1);
    const focusId = focusIdForSite(site);
    return '<button type="button" class="btn btn-ghost firmware-update-btn" id="' + esc(focusId) +
      '" data-fw-focus-id="' + esc(focusId) + '" data-fw-action="site" data-site-id="' +
      esc(site.id) + '" data-host-id="' + esc(site.hostId) + '" data-site-name="' + esc(site.name) + '">Update (' +
      count + ')</button>';
  }

  function renderDeviceUpdateButton(device) {
    if (!device || !device.hasUpdate) return '';
    const kind = device.isConsole ? 'console'
      : (device.productLine === 'protect' ? 'protect'
        : (device.productLine === 'access' ? 'access' : 'network'));
    const focusId = focusIdForDevice(device);
    return '<button type="button" class="btn btn-ghost firmware-update-btn" id="' + esc(focusId) +
      '" data-fw-focus-id="' + esc(focusId) + '" data-fw-action="device" data-device-id="' +
      esc(device.id) + '" data-site-id="' + esc(device.siteId || '') + '" data-host-id="' + esc(device.hostId || '') +
      '" data-kind="' + esc(kind) + '" data-name="' + esc(device.name) + '" data-version="' + esc(device.version) +
      '" data-target="' + esc(device.updateAvailable || device.targetVersion || '') + '">Update</button>';
  }

  function getCompactJobBadge(hostId) {
    const jobs = (statusCache && statusCache.jobs) || [];
    const job = jobs.find((j) => j.hostId === hostId && (j.status === 'running' || j.status === 'queued'));
    if (!job) return '';
    const done = (job.items || []).filter((i) => i.status === 'succeeded').length;
    const total = (job.items || []).length;
    return '<span class="firmware-job-badge" title="Firmware update in progress">' + done + '/' + total + '</span>';
  }

  function onClick(ev) {
    const t = ev.target && ev.target.closest && ev.target.closest('[data-fw-action], [data-fw]');
    if (!t) return;
    if (t.getAttribute('data-fw') === 'cancel' || t.getAttribute('data-fw') === 'close') {
      ev.preventDefault();
      closeModal();
      return;
    }
    if (t.getAttribute('data-fw') === 'demo-fail') {
      ev.preventDefault();
      if (!isDemo()) return;
      closeModal();
      openUpdateFlow({
        siteId: 'demo-site-south',
        deviceId: 'demo-dev-ap-fail',
        deviceName: 'AP-Fail',
        kind: 'network',
        forceFail: true,
      });
      return;
    }
    if (t.getAttribute('data-fw') === 'stop' && activeJobId) {
      ev.preventDefault();
      apiPost('/api/firmware/jobs/' + encodeURIComponent(activeJobId) + '/stop', {}).then(showProgress).catch(() => {});
      return;
    }
    if (t.getAttribute('data-fw') === 'recheck' && activeJobId) {
      ev.preventDefault();
      apiPost('/api/firmware/jobs/' + encodeURIComponent(activeJobId) + '/recheck', {}).then(showProgress).catch(() => {});
      return;
    }
    if (t.getAttribute('data-fw') === 'ack-unknown') {
      const root = $('firmware-update-modal');
      const box = t;
      const footBtn = root && root.querySelector('[data-fw="dismiss"]');
      if (box && footBtn) {
        setTimeout(() => {
          if (box.checked) {
            footBtn.removeAttribute('disabled');
            footBtn.setAttribute('aria-disabled', 'false');
          } else {
            footBtn.setAttribute('disabled', 'disabled');
            footBtn.setAttribute('aria-disabled', 'true');
          }
        }, 0);
      }
      return;
    }
    if (t.getAttribute('data-fw') === 'dismiss' && activeJobId) {
      ev.preventDefault();
      if (t.getAttribute('disabled') != null || t.getAttribute('aria-disabled') === 'true') return;
      const root = $('firmware-update-modal');
      const ack = root && root.querySelector('[data-fw="ack-unknown"]');
      if (ack && !ack.checked) return;
      apiPost('/api/firmware/jobs/' + encodeURIComponent(activeJobId) + '/dismiss', {
        confirmCheckedUniFi: true,
        acknowledgeUnknownMayStillApply: true,
      }).then(showProgress).catch(() => {});
      return;
    }
    const action = t.getAttribute('data-fw-action');
    if (!action) return;
    ev.preventDefault();
    ev.stopPropagation();
    rememberFocus(t);
    if (action === 'site') {
      openUpdateFlow({
        siteId: t.getAttribute('data-site-id'),
        siteName: t.getAttribute('data-site-name'),
        hostId: t.getAttribute('data-host-id'),
        kind: 'network',
      });
    } else if (action === 'device') {
      openUpdateFlow({
        siteId: t.getAttribute('data-site-id'),
        hostId: t.getAttribute('data-host-id'),
        deviceId: t.getAttribute('data-device-id'),
        deviceName: t.getAttribute('data-name'),
        kind: t.getAttribute('data-kind') || 'network',
        current: t.getAttribute('data-version'),
        target: t.getAttribute('data-target'),
      });
    }
  }

  function init(h) {
    hooks = h || {};
    ensureModal();
    document.addEventListener('click', onClick);
    // Demo can session immediately. Live waits until overview reports
    // firmwareConfigured (avoids 503 spam when auth is absent).
    if (isDemo()) {
      refreshSession().then(() => fetchStatus().catch(() => {}));
    }
  }

  return {
    init: init,
    refreshSession: refreshSession,
    applyReadOnlyHeader: applyReadOnlyHeader,
    renderSiteUpdateButton: renderSiteUpdateButton,
    renderDeviceUpdateButton: renderDeviceUpdateButton,
    focusIdForSite: focusIdForSite,
    focusIdForDevice: focusIdForDevice,
    openUpdateFlow: openUpdateFlow,
    getCompactJobBadge: getCompactJobBadge,
    showDisabled: showDisabled,
    showUnifiFallback: showUnifiFallback,
    _ensureModal: ensureModal,
    _closeModal: closeModal,
    _showProgress: showProgress,
    _cloudLink: cloudLink,
    _resolveLinkContext: resolveLinkContext,
    _restoreFocus: restoreFocus,
    _rememberFocus: rememberFocus,
  };
});
