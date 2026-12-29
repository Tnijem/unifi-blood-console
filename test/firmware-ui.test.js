'use strict';

/**
 * Unit regressions for firmware UI helpers (focus ids, scroll lock once,
 * Escape on terminal jobs, direct UniFi console links). No jsdom — minimal DOM.
 */
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function makeDom() {
  const listeners = new Map(); // type -> [fn]
  const byId = new Map();

  function makeEl(tag) {
    const attrs = {};
    const children = [];
    const listenersLocal = {};
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      innerHTML: '',
      textContent: '',
      isConnected: true,
      style: {},
      children,
      parentNode: null,
      getAttribute(name) { return attrs[name] == null ? null : attrs[name]; },
      setAttribute(name, value) {
        attrs[name] = String(value);
        if (name === 'id') {
          el.id = String(value);
          byId.set(el.id, el);
        }
      },
      removeAttribute(name) {
        if (name === 'id' && attrs.id) byId.delete(attrs.id);
        delete attrs[name];
        if (name === 'id') el.id = '';
      },
      appendChild(child) {
        children.push(child);
        child.parentNode = el;
        if (child.id) byId.set(child.id, child);
        return child;
      },
      querySelector(sel) {
        return queryOne(el, sel);
      },
      querySelectorAll(sel) {
        const out = [];
        walk(el, (node) => {
          if (matches(node, sel)) out.push(node);
        });
        return out;
      },
      closest(sel) {
        let n = el;
        while (n) {
          if (matches(n, sel)) return n;
          n = n.parentNode;
        }
        return null;
      },
      focus() { document.activeElement = el; },
      click() {
        const ev = { target: el, preventDefault() {}, stopPropagation() {} };
        (listenersLocal.click || []).forEach((fn) => fn(ev));
        document.dispatchEvent({ type: 'click', target: el, bubbles: true, preventDefault() {}, stopPropagation() {} });
      },
      addEventListener(type, fn) {
        listenersLocal[type] = listenersLocal[type] || [];
        listenersLocal[type].push(fn);
      },
      removeEventListener(type, fn) {
        listenersLocal[type] = (listenersLocal[type] || []).filter((f) => f !== fn);
      },
      dispatchEvent(ev) {
        (listenersLocal[ev.type] || []).forEach((fn) => fn(ev));
        return true;
      },
    };
    // Parse innerHTML setter into a crude tree for querySelector on modal pieces.
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._html || ''; },
      set(v) {
        el._html = String(v);
        // Rebuild shallow children from common firmware markup patterns.
        children.length = 0;
        const re = /<(button|div|h2|p|span)([^>]*)>([\s\S]*?)<\/\1>/gi;
        let m;
        while ((m = re.exec(el._html))) {
          const child = makeEl(m[1]);
          const attrChunk = m[2] || '';
          const idM = /id="([^"]+)"/.exec(attrChunk);
          const classM = /class="([^"]+)"/.exec(attrChunk);
          const dataFw = /data-fw="([^"]+)"/.exec(attrChunk);
          const dataFocus = /data-fw-focus-id="([^"]+)"/.exec(attrChunk);
          if (idM) child.setAttribute('id', idM[1]);
          if (classM) child.className = classM[1];
          if (dataFw) child.setAttribute('data-fw', dataFw[1]);
          if (dataFocus) child.setAttribute('data-fw-focus-id', dataFocus[1]);
          child.textContent = m[3].replace(/<[^>]+>/g, '');
          // Nested buttons in foot
          const nested = /<(button)([^>]*)>/gi;
          let nm;
          const chunk = m[3];
          while ((nm = nested.exec(chunk))) {
            const btn = makeEl('button');
            const a = nm[2] || '';
            const df = /data-fw="([^"]+)"/.exec(a);
            if (df) btn.setAttribute('data-fw', df[1]);
            child.appendChild(btn);
          }
          el.appendChild(child);
        }
      },
    });
    return el;
  }

  function walk(node, fn) {
    fn(node);
    (node.children || []).forEach((c) => walk(c, fn));
  }

  function matches(node, sel) {
    if (!sel) return false;
    if (sel.startsWith('#')) return node.id === sel.slice(1);
    if (sel.startsWith('.')) return String(node.className || '').split(/\s+/).includes(sel.slice(1));
    // [data-fw="cancel"], [data-fw="cancel"], [data-fw="close"]
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attr) {
      const v = node.getAttribute(attr[1]);
      if (attr[2] == null) return v != null;
      return v === attr[2];
    }
    // compound: [data-fw="cancel"], [data-fw="close"]
    if (sel.includes(',')) {
      return sel.split(',').map((s) => s.trim()).some((s) => matches(node, s));
    }
    return false;
  }

  function queryOne(root, sel) {
    let found = null;
    walk(root, (node) => {
      if (!found && matches(node, sel)) found = node;
    });
    return found;
  }

  const body = makeEl('body');
  const document = {
    body,
    activeElement: body,
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return queryOne(body, sel);
    },
    querySelectorAll(sel) {
      const out = [];
      walk(body, (node) => {
        if (matches(node, sel)) out.push(node);
      });
      // Also treat simple ".a .b" as class membership for applyReadOnlyHeader.
      if (!out.length && sel.includes(' ')) {
        walk(body, (node) => {
          const classes = String(node.className || '').split(/\s+/);
          if (sel.split(/\s+/).every((part) => !part.startsWith('.') || classes.includes(part.slice(1)))) {
            if (sel.split(/\s+/).filter((p) => p.startsWith('.')).every((p) => classes.includes(p.slice(1)))) {
              out.push(node);
            }
          }
        });
      }
      return out;
    },
    addEventListener(type, fn, _opts) {
      const list = listeners.get(type) || [];
      list.push({ fn, capture: !!( _opts && _opts === true || (_opts && _opts.capture)) });
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = (listeners.get(type) || []).filter((e) => e.fn !== fn);
      listeners.set(type, list);
    },
    dispatchEvent(ev) {
      const list = listeners.get(ev.type) || [];
      list.forEach((e) => e.fn(ev));
      return true;
    },
  };

  // Ensure appendChild to body registers ids
  const origAppend = body.appendChild.bind(body);
  body.appendChild = (child) => {
    const r = origAppend(child);
    if (child.id) byId.set(child.id, child);
    // Register nested ids from ensureModal's innerHTML
    walk(child, (n) => { if (n.id) byId.set(n.id, n); });
    return r;
  };

  return { document, byId, listeners };
}

function loadFirmwareUi(document) {
  const source = fs.readFileSync(path.join(ROOT, 'web/firmware-updates.js'), 'utf8');
  const sandbox = {
    module: { exports: {} },
    exports: {},
    document,
    globalThis: {},
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.globalThis = sandbox;
  sandbox.root = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'firmware-updates.js' });
  return sandbox.module.exports;
}

describe('firmware UI regressions', () => {
  let document;
  let api;
  let locks;
  let unlocks;
  let cloudCalls;
  let focusedIds;

  beforeEach(() => {
    const dom = makeDom();
    document = dom.document;
    locks = 0;
    unlocks = 0;
    cloudCalls = [];
    focusedIds = [];
    api = loadFirmwareUi(document);
    // Avoid demo init session refresh (async applyReadOnlyHeader) unless a test needs it.
    api.init({
      isDemoMode: () => false,
      isFirmwareConfigured: () => true,
      esc: (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;'),
      cloudUrl: (app, hostId, hostType, siteSlug) => {
        cloudCalls.push({ app, hostId, hostType, siteSlug });
        if (!hostId) return 'https://unifi.ui.com';
        return 'https://unifi.ui.com/consoles/' + hostId + '/network/' + (siteSlug || 'default') + '/dashboard';
      },
      cloudLinkHtml: (href, label) => '<a class="cloud-link" href="' + href + '">' + label + '</a>',
      lockBackgroundScroll: () => { locks += 1; },
      unlockBackgroundScroll: () => { unlocks += 1; },
      getModel: () => ({
        hosts: [{ id: 'host-north', hostType: 'console', name: 'North' }],
        sites: [{ id: 'demo-site-north', hostId: 'host-north', siteSlug: 'default', name: 'North Lab' }],
      }),
      fetchJson: async () => ({
        ok: true,
        data: {
          capabilities: { canStartUpdates: true },
          liveEnabled: false,
          csrfToken: 'x'.repeat(64),
          configured: true,
        },
      }),
    });
  });

  afterEach(() => {
    try { api._closeModal(); } catch (_) {}
  });

  it('renderDeviceUpdateButton exposes a stable focus id', () => {
    const html = api.renderDeviceUpdateButton({
      id: 'dev-42',
      hasUpdate: true,
      name: 'AP',
      hostId: 'host-north',
      siteId: 'demo-site-north',
      version: '1',
    });
    assert.match(html, /data-fw-focus-id="fw-update-device-dev-42"/);
    assert.match(html, /id="fw-update-device-dev-42"/);
    assert.equal(api.focusIdForDevice({ id: 'dev-42' }), 'fw-update-device-dev-42');
  });

  it('restoreFocus targets a rebuilt button by stable data-fw-focus-id', () => {
    const focusId = api.focusIdForDevice({ id: 'dev-99' });
    const oldBtn = document.createElement('button');
    oldBtn.setAttribute('data-fw-focus-id', focusId);
    oldBtn.setAttribute('id', focusId);
    oldBtn.focus = () => { focusedIds.push('old'); };
    document.body.appendChild(oldBtn);
    api._rememberFocus(oldBtn);

    // Simulate table rebuild: old node detached, new button with same stable id.
    document.body.children.splice(document.body.children.indexOf(oldBtn), 1);
    oldBtn.parentNode = null;
    oldBtn.isConnected = false;
    oldBtn.removeAttribute('id');
    oldBtn.removeAttribute('data-fw-focus-id');

    const newBtn = document.createElement('button');
    newBtn.setAttribute('data-fw-focus-id', focusId);
    newBtn.setAttribute('id', focusId);
    newBtn.focus = () => { focusedIds.push('new'); };
    document.body.appendChild(newBtn);

    api._restoreFocus();
    assert.deepEqual(focusedIds, ['new']);
  });

  it('locks scroll once across progress refreshes and unlocks once on close', () => {
    api.showUnifiFallback({ message: 'hi', hostId: 'host-north', siteId: 'demo-site-north' });
    assert.equal(locks, 1);
    api._showProgress({
      id: 'job-1',
      status: 'running',
      siteName: 'North Lab',
      hostId: 'host-north',
      demo: true,
      items: [{ name: 'AP', status: 'accepted', version: '1', targetVersion: '2' }],
      summary: { succeeded: 0, failed: 0, unknown: 0, skipped: 0, total: 1 },
    });
    assert.equal(locks, 1, 'nested open / progress must not re-lock');
    api._showProgress({
      id: 'job-1',
      status: 'succeeded',
      siteName: 'North Lab',
      hostId: 'host-north',
      demo: true,
      items: [{ name: 'AP', status: 'succeeded', version: '1', targetVersion: '2' }],
      summary: { succeeded: 1, failed: 0, unknown: 0, skipped: 0, total: 1 },
    });
    assert.equal(locks, 1);
    api._closeModal();
    assert.equal(unlocks, 1);
    assert.equal(document.getElementById('firmware-update-modal').hidden, true);
    // Re-open then close again — lock/unlock once each.
    api.showDisabled({ hostId: 'host-north' });
    assert.equal(locks, 2);
    api._closeModal();
    assert.equal(unlocks, 2);
  });

  it('Escape closes a terminal job result dialog', () => {
    api._showProgress({
      id: 'job-done',
      status: 'succeeded',
      siteName: 'North Lab',
      hostId: 'host-north',
      demo: true,
      items: [{ name: 'AP', status: 'succeeded', version: '1', targetVersion: '2' }],
      summary: { succeeded: 1, failed: 0, unknown: 0, skipped: 0, total: 1 },
    });
    assert.equal(document.getElementById('firmware-update-modal').hidden, false);
    document.dispatchEvent({
      type: 'keydown',
      key: 'Escape',
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(document.getElementById('firmware-update-modal').hidden, true);
    assert.equal(unlocks, 1);
  });

  it('stopping dialog shows stopping state and in-flight warning above the footer', () => {
    api._showProgress({
      id: 'job-stop',
      status: 'stopping',
      stopResult: 'stopping',
      warning: 'A device may already have received the update command; job is stopping, not stopped.',
      siteName: 'North Lab',
      hostId: 'host-north',
      demo: true,
      items: [
        { name: 'AP', status: 'sending', version: '1', targetVersion: '2' },
        { name: 'SW', status: 'skipped', version: '1', targetVersion: '2' },
      ],
      summary: { succeeded: 0, failed: 0, unknown: 0, skipped: 1, total: 2 },
    });
    const body = document.getElementById('firmware-modal-body').innerHTML;
    const foot = document.getElementById('firmware-modal-foot').innerHTML;
    assert.match(body, /Stopping/i);
    assert.match(body, /may already have received the update/i);
    assert.match(body, /firmware-stopping-banner/);
    // Warning lives in the scrollable body, not the pinned footer.
    assert.doesNotMatch(foot, /may already have received the update/i);
    assert.match(foot, /Close/i);
  });

  it('unknown dismiss view warns that a timed-out update may still apply', () => {
    api._showProgress({
      id: 'job-unk',
      status: 'failed',
      siteName: 'North Lab',
      hostId: 'host-north',
      demo: true,
      items: [{ name: 'AP', status: 'unknown', version: '1', targetVersion: '2' }],
      summary: { succeeded: 0, failed: 0, unknown: 1, skipped: 0, total: 1 },
    });
    const body = document.getElementById('firmware-modal-body').innerHTML;
    const foot = document.getElementById('firmware-modal-foot').innerHTML;
    assert.match(body, /timed-out or interrupted update may still reach/i);
    assert.match(body, /I checked UniFi and understand a timed-out update may still apply/i);
    assert.match(body, /firmware-dismiss-warn/);
    assert.match(body, /data-fw="ack-unknown"/);
    assert.match(foot, /Dismiss after UniFi check/);
    assert.match(foot, /disabled|aria-disabled="true"/);
    // Warning stays in the scrollable body (readable on desktop and 390×664), not the pinned foot.
    assert.doesNotMatch(foot, /timed-out or interrupted update may still reach/i);
    const css = fs.readFileSync(path.join(ROOT, 'web/app.css'), 'utf8');
    assert.match(css, /\.firmware-dismiss-warn\s*\{/);
    assert.doesNotMatch(css, /\.firmware-dismiss-warn\s*\{[^}]*display:\s*none/);
  });

  it('Open UniFi uses the direct console network link when hostId is known', () => {
    const html = api._cloudLink('Open UniFi', {
      hostId: 'host-north',
      siteId: 'demo-site-north',
      app: 'network',
    });
    assert.match(html, /unifi\.ui\.com\/consoles\/host-north\/network\/default\/dashboard/);
    assert.equal(cloudCalls[0].hostId, 'host-north');
    assert.equal(cloudCalls[0].siteSlug, 'default');
  });

  it('skips session fetch when firmware is not configured', async () => {
    let sessionHits = 0;
    const modPath = path.join(ROOT, 'web/firmware-updates.js');
    // Fresh instance with unconfigured hook
    const dom = makeDom();
    const api2 = loadFirmwareUi(dom.document);
    api2.init({
      isDemoMode: () => false,
      isFirmwareConfigured: () => false,
      fetchJson: async (url) => {
        if (String(url).includes('/api/firmware/session')) sessionHits += 1;
        return { ok: false, status: 503, data: { error: 'auth check not configured' } };
      },
    });
    const sess = await api2.refreshSession();
    assert.equal(sess, null);
    assert.equal(sessionHits, 0, 'must not request session when unconfigured');
  });
});

describe('firmware CSS regressions', () => {
  it('Robbie firmware panel is forced opaque', () => {
    const css = fs.readFileSync(path.join(ROOT, 'web/robbie.css'), 'utf8');
    const block = css.match(/\[data-skin="robbie"\] \.firmware-modal-panel\s*\{[^}]+\}/)[0];
    assert.match(block, /background:\s*#1A1028/);
    assert.doesNotMatch(block, /background:\s*rgba?\(/);
  });

  it('phone firmware plan table stacks with full name cells', () => {
    const css = fs.readFileSync(path.join(ROOT, 'web/app.css'), 'utf8');
    assert.match(css, /table\.data-table\.firmware-plan-table tbody td\.fw-cell-name/);
    assert.match(css, /table\.data-table\.firmware-device-table tbody td\.fw-list-model/);
    assert.match(css, /attr\(data-label\)/);
    assert.match(css, /overflow-wrap:\s*anywhere/);
    assert.match(css, /firmware-modal-foot \.btn/);
  });

  it('app keeps expanded site cards across refresh and restores Update focus', () => {
    const app = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
    assert.match(app, /expandedSiteIds/);
    assert.match(app, /rememberExpandedSite/);
    const fw = fs.readFileSync(path.join(ROOT, 'web/firmware-updates.js'), 'utf8');
    assert.match(fw, /is-expanded/);
    assert.match(fw, /rememberExpandedSite/);
  });

  it('agents summary is compact under 640px', () => {
    const css = fs.readFileSync(path.join(ROOT, 'web/app.css'), 'utf8');
    assert.match(css, /agents-summary \.status-tile-val/);
    assert.match(css, /font-size:\s*18px/);
  });
});

describe('app.js firmware focus / row-click regressions', () => {
  it('ignores Update button clicks on device table rows', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
    assert.match(src, /firmware-update-btn,\s*\[data-fw-action\]/);
    assert.match(src, /do not rebuild the row/);
  });

  it('waits for runtime before treating firmware as configured', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
    assert.match(src, /if \(!state\.raw \|\| !state\.raw\.runtime\) return false/);
  });
});
