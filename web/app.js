// UniFi Command Console — Precision Instrument Telemetry UI (Read-Only)
(() => {
  'use strict';

  const ARC_R = 46;
  const ARC_C = 2 * Math.PI * ARC_R; // 289.0265
  const ARC_VISIBLE = ARC_C * (240 / 360); // 192.684

  function readStoredFlag(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function writeStoredFlag(key, on) {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  const state = {
    raw: null,
    scope: 'all',
    view: 'devices',
    siteView: 'cards',
    siteFilter: '',
    siteTableSort: { key: 'name', dir: 'asc' },
    siteColWidths: {},
    sitesShowAllCards: readStoredFlag('unifi_sites_show_all_cards', false),
    topoShowAllLabels: readStoredFlag('unifi_topo_show_all_labels', false),
    deviceFilter: 'all',
    deviceSearch: '',
    agentsView: 'list',
    agentsActivityFilter: 'all',
    agentsTableSort: { key: 'name', dir: 'asc' },
    agentsColWidths: {},
    homelab: {
      topology: null,
      topologyReason: '',
      tailnet: null,
      tailnetReason: '',
      traffic: null,
      trafficReason: '',
      agents: null,
      agentsReason: '',
      activity: null,
      activityReason: '',
      lmstudio: null,
      lmReason: '',
      selectedModel: '',
      speed: { running: false, tokensPerSec: null, loadTimeMs: null, reason: '', model: '' }
    },
    modal: {
      open: false,
      title: '',
      context: '',
      columns: [],
      rows: [],
      search: '',
      status: 'all',
      site: 'all',
      density: 'comfy',
      sort: { key: 'name', dir: 'asc' },
      colWidths: {},
      selectedId: null,
      tableClass: '',
    },
    expandedSiteIds: {},
    model: {
      sites: [],
      devices: [],
      protectCameras: [],
      protectSecurity: [],
      accessHardware: [],
      accessDoors: [],
      nvr: null,
      protectVersion: null,
    }
  };

  const $ = (id) => document.getElementById(id);

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtBytes(bytes) {
    if (!bytes || bytes <= 0) return '—';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function fmtTimeET(epochSec) {
    if (!epochSec) return '—';
    const d = new Date(epochSec * 1000);
    return d.toLocaleTimeString('en-US', {
      timeZone: 'America/New_York',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }) + ' ET';
  }

  function fmtPct(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    if (v >= 99.995) return '100%';
    if (v >= 10) return v.toFixed(1) + '%';
    return v.toFixed(2) + '%';
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // ISO timestamp -> "Dec 16, 2026, 3:00 AM" in local Eastern time
  function fmtDateTimeET(v) {
    if (v === null || v === undefined || v === '' || v === '—') return '—';
    const d = new Date(typeof v === 'number' ? v * 1000 : String(v));
    if (Number.isNaN(d.getTime())) return String(v);
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    }).formatToParts(d).forEach((p) => { parts[p.type] = p.value; });
    return MONTHS[Number(parts.month) - 1] + ' ' + Number(parts.day) + ', ' + parts.year + ', ' +
      parts.hour + ':' + parts.minute + ' ' + String(parts.dayPeriod || '').toUpperCase();
  }

  const ENUM_LABELS = {
    upToDate: 'Up to date',
    updateAvailable: 'Update available',
    updateRequired: 'Update required',
    network: 'Network',
    protect: 'Protect',
    access: 'Access',
    connected: 'Connected',
    disconnected: 'Disconnected',
    online: 'Online',
    offline: 'Offline'
  };

  // Machine strings -> plain labels: camelCase / snake_case / UPPER_CASE enums, ISO timestamps
  function humanizeValue(v) {
    if (typeof v !== 'string') return v;
    const t = v.trim();
    if (!t) return v;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) return fmtDateTimeET(t);
    if (ENUM_LABELS[t]) return ENUM_LABELS[t];
    if (/^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(t)) {
      const words = t.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
    if (/^[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(t) || /^[a-z]+(?:_[a-z0-9]+)+$/.test(t)) {
      const words = t.toLowerCase().replace(/_/g, ' ');
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
    if (/^[a-z]+$/.test(t) && t.length > 2) return t.charAt(0).toUpperCase() + t.slice(1);
    return v;
  }

  const DETAIL_LABELS = {
    ip: 'IP address', mac: 'MAC address', productLine: 'Product line', firmwareStatus: 'Firmware',
    startupTime: 'Startup time', adoptionTime: 'Adoption time', updateAvailable: 'Update available',
    version: 'Version', site: 'Site', name: 'Name', model: 'Model', status: 'Status', kind: 'Type',
    detail: 'Notes', value: 'Value'
  };

  function detailLabel(k) {
    if (DETAIL_LABELS[k]) return DETAIL_LABELS[k];
    const words = k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim().toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  function statusMeta(sev, label) {
    const cls = sev === 'ok' ? 's-ok' : sev === 'warn' ? 's-warn' : sev === 'crit' ? 's-crit' : 's-idle';
    return '<span class="status-inline ' + cls + '"><span class="s-dot" aria-hidden="true"></span><span>' + esc(label) + '</span></span>';
  }

  const Skins = (typeof window !== 'undefined' && window.UniFiSkins) ? window.UniFiSkins : {
    DEFAULT_SKIN: 'hifi',
    ROBBIE_LABEL: 'Robbie',
    SKINS: [{ id: 'unifi', label: 'UniFi' }, { id: 'hifi', label: 'HiFi' }, { id: 'robbie', label: 'Robbie' }],
    normalizeSkin: (v) => {
      const s = String(v || '').trim().toLowerCase();
      return (s === 'unifi' || s === 'hifi' || s === 'robbie') ? s : 'hifi';
    },
    isHifi: (v) => String(v) === 'hifi',
    isRobbie: (v) => String(v) === 'robbie',
  };

  function activeSkin() {
    return Skins.normalizeSkin(document.documentElement.getAttribute('data-skin'));
  }

  function gaugeSvg(pct, colorVar, primaryText, secondaryText, meterId) {
    const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
    const fillLen = (clamped / 100) * ARC_VISIBLE;
    const skin = activeSkin();
    const hifi = Skins.isHifi(skin);
    const missing = !Number.isFinite(pct);
    return (
      '<div class="gauge-svg-wrap"' + (hifi ? ' aria-hidden="true"' : '') + '>' +
        '<svg class="gauge-svg" viewBox="0 0 120 120" aria-hidden="true">' +
          '<circle cx="60" cy="60" r="' + ARC_R + '" fill="none" stroke="var(--gauge-track)" stroke-width="8" stroke-linecap="round" ' +
            'stroke-dasharray="' + ARC_VISIBLE.toFixed(2) + ' ' + ARC_C.toFixed(2) + '" transform="rotate(150 60 60)" />' +
          '<circle class="gauge-arc-progress" cx="60" cy="60" r="' + ARC_R + '" fill="none" stroke="' + colorVar + '" stroke-width="8" stroke-linecap="round" ' +
            'stroke-dasharray="' + fillLen.toFixed(2) + ' ' + ARC_C.toFixed(2) + '" transform="rotate(150 60 60)" />' +
        '</svg>' +
        '<div class="gauge-center">' +
          '<span class="gauge-val tabular">' + esc(primaryText) + '</span>' +
          (secondaryText ? '<span class="gauge-pct tabular">' + esc(secondaryText) + '</span>' : '') +
        '</div>' +
      '</div>' +
      vuMeterSvg(missing ? 0 : clamped, meterId || 'g', { missing }) +
      '<div class="vu-readout"' + (hifi ? '' : ' aria-hidden="true"') + '>' +
        (function () {
          // Percentage reads on the left; ratio / sub-stat on the right — never jittered by needle bounce
          const pIsPct = /%/.test(String(primaryText)) || !secondaryText || !/%/.test(String(secondaryText));
          const left = pIsPct ? primaryText : secondaryText;
          const right = pIsPct ? secondaryText : primaryText;
          return '<span class="vu-readout-val tabular">' + esc(left) + '</span>' +
            (right ? '<span class="vu-readout-sub tabular">' + esc(right) + '</span>' : '');
        })() +
      '</div>'
    );
  }


  // ---- HiFi skin: Marantz-style backlit analog VU meter (viewBox 0 0 180 86) ----
  let vuSeq = 0;
  const VU_CX = 90;
  const VU_CY = 96;

  function vuPoint(deg, r) {
    const a = (deg * Math.PI) / 180;
    return [VU_CX + r * Math.sin(a), VU_CY - r * Math.cos(a)];
  }

  function vuArcPath(r, d0, d1) {
    const [x0, y0] = vuPoint(d0, r);
    const [x1, y1] = vuPoint(d1, r);
    return 'M ' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' A ' + r + ' ' + r + ' 0 0 1 ' + x1.toFixed(2) + ' ' + y1.toFixed(2);
  }

  function vuAngle(pct) {
    const c = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
    return -48 + (c / 100) * 96;
  }

  function vuMeterSvg(pct, meterId, opts) {
    opts = opts || {};
    const id = 'vu' + (meterId || 'g') + '-' + (++vuSeq);
    const mid = esc(String(meterId || 'g'));
    const missing = !!opts.missing;
    const deg = vuAngle(pct);
    const parts = [];
    parts.push('<div class="vu-wrap" data-meter-id="' + mid + '" aria-hidden="true">');
    parts.push('<svg class="vu-svg" viewBox="0 0 180 86" preserveAspectRatio="xMidYMid meet">');
    parts.push('<defs>' +
      '<radialGradient id="' + id + 'g" cx="50%" cy="62%" r="72%">' +
        '<stop offset="0" stop-color="#39E5FF" />' +
        '<stop offset="0.55" stop-color="#12A8D8" />' +
        '<stop offset="1" stop-color="#0A5D82" />' +
      '</radialGradient>' +
      '<linearGradient id="' + id + 's" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#FFFFFF" stop-opacity="0.22" />' +
        '<stop offset="1" stop-color="#FFFFFF" stop-opacity="0" />' +
      '</linearGradient>' +
      '<clipPath id="' + id + 'c"><rect x="3.5" y="3.5" width="173" height="79" rx="3" /></clipPath>' +
    '</defs>');
    parts.push('<rect x="2" y="2" width="176" height="82" rx="4" fill="url(#' + id + 'g)" stroke="#05090C" stroke-width="2.5" />');
    parts.push('<g clip-path="url(#' + id + 'c)">');
    parts.push('<rect x="3.5" y="3.5" width="173" height="14" fill="url(#' + id + 's)" />');
    parts.push('<path d="' + vuArcPath(62.5, -48, vuAngle(70)) + '" fill="none" stroke="#B91C1C" stroke-width="3" />');
    parts.push('<path d="' + vuArcPath(62.5, vuAngle(70), vuAngle(85)) + '" fill="none" stroke="#92400E" stroke-width="3" />');
    parts.push('<path d="' + vuArcPath(68, -48, 48) + '" fill="none" stroke="#051017" stroke-width="1.1" />');
    for (let v = 0; v <= 100; v += 5) {
      const d = vuAngle(v);
      const major = v % 25 === 0;
      const [x1, y1] = vuPoint(d, 68);
      const [x2, y2] = vuPoint(d, major ? 60.5 : 63.5);
      parts.push('<line x1="' + x1.toFixed(2) + '" y1="' + y1.toFixed(2) + '" x2="' + x2.toFixed(2) + '" y2="' + y2.toFixed(2) +
        '" stroke="#051017" stroke-width="' + (major ? '1.6' : '0.9') + '" />');
    }
    [[0, '0'], [50, '50'], [100, '100']].forEach(([v, label]) => {
      const [x, y] = vuPoint(vuAngle(v), 54);
      parts.push('<text x="' + x.toFixed(2) + '" y="' + (y + 3.2).toFixed(2) + '" text-anchor="middle" font-size="9" font-weight="700" ' +
        'font-family="var(--font-mono)" fill="#051017">' + label + '</text>');
    });
    // Fixed true-reading mark (does not bounce); needle animates around it
    if (!missing) {
      parts.push('<g class="vu-true-mark" data-meter-id="' + mid + '" transform="rotate(' + deg.toFixed(2) + ' 90 96)">' +
        '<line x1="90" y1="28" x2="90" y2="34" stroke="#051017" stroke-width="2" stroke-linecap="round" opacity="0.55" />' +
        '<circle cx="90" cy="27" r="1.6" fill="#051017" opacity="0.7" />' +
      '</g>');
    }
    parts.push('<g class="vu-needle" data-meter-id="' + mid + '" data-deg="' + deg.toFixed(2) + '" style="transform: rotate(' + (missing ? deg.toFixed(2) : '-48') + 'deg)">' +
      '<line x1="91" y1="97" x2="91" y2="23" stroke="#042433" stroke-width="2.2" stroke-linecap="round" opacity="0.45" />' +
      '<line x1="90" y1="96" x2="90" y2="22" stroke="#080D11" stroke-width="2.2" stroke-linecap="round" />' +
      '<line x1="90" y1="30" x2="90" y2="22" stroke="#D92D20" stroke-width="2.4" stroke-linecap="round" />' +
    '</g>');
    parts.push('</g>');
    parts.push('<circle cx="90" cy="86" r="7" fill="#182026" stroke="#6E7B85" stroke-width="1.5" />');
    parts.push('<circle cx="90" cy="86" r="2.2" fill="#6E7B85" />');
    parts.push('</svg></div>');
    return parts.join('');
  }

  // Shared HiFi needle engine (ballistics + decorative bounce). See web/vu-needles.js.
  const vuApi = (typeof window !== 'undefined' && window.UniFiVuNeedles) ? window.UniFiVuNeedles : null;
  const vuEngine = vuApi ? vuApi.createEngine() : null;
  if (vuEngine && typeof window !== 'undefined') window.__unifiVuEngine = vuEngine;
  let vuHoldTouchId = null;

  function vuIntensityFor(kind) {
    if (!vuApi) return 0;
    return vuApi.intensityFromSignal(kind, state.model, state.homelab && state.homelab.traffic);
  }

  function syncVuNeedles(root, specs) {
    if (!vuEngine || !vuApi) return;
    if (!Skins.isHifi(activeSkin())) {
      vuEngine.stopLoop();
      return;
    }
    vuEngine.syncFromDom(root || document, specs || []);
    vuEngine.setModalOpen(!!(state.modal && state.modal.open));
  }

  function bindVuHold(root) {
    const scope = root || document;
    scope.querySelectorAll('.gauge-tile[data-gauge], .vu-wrap[data-meter-id]').forEach((el) => {
      if (el.getAttribute('data-vu-hold') === '1') return;
      el.setAttribute('data-vu-hold', '1');
      const id = el.getAttribute('data-gauge') || el.getAttribute('data-meter-id');
      if (!id || !vuEngine) return;
      const set = (on) => vuEngine.setHolding(id, on);
      el.addEventListener('mouseenter', () => set(true));
      el.addEventListener('mouseleave', () => set(false));
      el.addEventListener('focusin', () => set(true));
      el.addEventListener('focusout', () => set(false));
      el.addEventListener('touchstart', (ev) => {
        if (vuHoldTouchId != null) return;
        const t = ev.changedTouches && ev.changedTouches[0];
        if (!t) return;
        vuHoldTouchId = t.identifier;
        set(true);
      }, { passive: true });
      el.addEventListener('touchend', (ev) => {
        const t = ev.changedTouches && ev.changedTouches[0];
        if (!t || t.identifier !== vuHoldTouchId) return;
        vuHoldTouchId = null;
        set(false);
      }, { passive: true });
      el.addEventListener('touchcancel', () => { vuHoldTouchId = null; set(false); }, { passive: true });
    });
  }

  function swingNeedles(root) {
    // Legacy no-op kept for call sites; engine drives transforms via rAF.
    if (vuEngine) vuEngine.ensureLoop();
  }

  function vuTone(colorVar) {
    if (/status-ok/.test(colorVar)) return 'ok';
    if (/status-warn/.test(colorVar)) return 'warn';
    if (/status-crit/.test(colorVar)) return 'crit';
    if (/status-idle/.test(colorVar)) return 'idle';
    // Devices gauge uses cyan when some devices are offline: amber jewel
    return 'warn';
  }

  const UNIFI_CLOUD = 'https://unifi.ui.com';

  function demoCookieOn() {
    try {
      return document.cookie.split(';').some((c) => c.trim() === 'unifi_console_demo=1');
    } catch (e) {
      return false;
    }
  }

  function demoQueryOn() {
    try {
      return new URLSearchParams(location.search).get('demo') === '1';
    } catch (e) {
      return false;
    }
  }

  function isDemoMode() {
    const rt = (state.raw && state.raw.runtime) || {};
    return rt.demoMode === true || demoCookieOn() || demoQueryOn();
  }

  function prefersReducedMotion() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) {
      return false;
    }
  }

  // Which UniFi apps a host runs, from Site Manager host controllers (installed apps).
  // Self-hosted Network servers (type network-server) run Network only.
  function cloudAppsForHost(host, isSite) {
    if (!host) return isSite ? ['network'] : [];
    if (host.hostType === 'network-server') return ['network'];
    const inst = host.installedApps || host.apps || [];
    const out = ['network', 'protect', 'access'].filter((a) => inst.includes(a));
    if (isSite && !out.includes('network')) out.unshift('network');
    return out;
  }

  function cloudPathSeg(v) {
    return encodeURIComponent(String(v)).replace(/%3A/gi, ':');
  }

  // Verified unifi.ui.com routes:
  //   consoles:        /consoles/<hostId>/network/<siteSlug>/dashboard, /consoles/<hostId>/protect/dashboard, /consoles/<hostId>/access
  //   network servers: /network-servers/<hostId>/network/<siteSlug>/dashboard
  // Demo mode always links to the Site Manager root so no host/console IDs are exposed.
  function cloudUrl(app, hostId, hostType, siteSlug) {
    if (isDemoMode() || !hostId) return UNIFI_CLOUD;
    const id = cloudPathSeg(hostId);
    if (hostType === 'network-server') {
      return app === 'network'
        ? UNIFI_CLOUD + '/network-servers/' + id + '/network/' + cloudPathSeg(siteSlug || 'default') + '/dashboard'
        : UNIFI_CLOUD;
    }
    if (app === 'network') return UNIFI_CLOUD + '/consoles/' + id + '/network/' + cloudPathSeg(siteSlug || 'default') + '/dashboard';
    if (app === 'protect') return UNIFI_CLOUD + '/consoles/' + id + '/protect/dashboard';
    if (app === 'access') return UNIFI_CLOUD + '/consoles/' + id + '/access';
    return UNIFI_CLOUD;
  }

  function cloudLinkHtml(href, label, extraClass, title) {
    if (isDemoMode()) {
      return '<span class="cloud-link cloud-link-disabled' + (extraClass ? ' ' + extraClass : '') + '"' +
        ' title="' + esc(title || 'Cloud console link is off in demo — no live UniFi session') + '" aria-disabled="true">' +
        esc(label) + ' <em class="demo-link-off-hint">(demo · link off)</em></span>';
    }
    return '<a class="cloud-link' + (extraClass ? ' ' + extraClass : '') + '" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer"' +
      (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(label) + ' <span aria-hidden="true">↗</span>' +
      '<span class="skip-link"> (opens in a new tab)</span></a>';
  }

  function normalizeData(data) {
    const hosts = (data.hosts && Array.isArray(data.hosts.data)) ? data.hosts.data : [];
    const sitesRaw = (data.sites && Array.isArray(data.sites.data)) ? data.sites.data : [];
    const devGroups = (data.devices && Array.isArray(data.devices.data)) ? data.devices.data : [];

    const hostMap = new Map();
    for (const h of hosts) {
      const rs = h.reportedState || {};
      const hw = rs.hardware || {};
      const apps = (rs.controllers || []).filter((c) => c && c.isInstalled).map((c) => c.name);
      const installedApps = (rs.controllers || []).filter((c) => c && (c.isInstalled || c.installState === 'installed')).map((c) => c.name);
      hostMap.set(h.id, {
        id: h.id,
        name: (rs.name || h.id || 'Unnamed Host').trim(),
        hardware: hw.shortname || hw.name || rs.hostname || 'UniFi Console',
        ip: h.ipAddress || rs.ip || '—',
        version: rs.version || '—',
        apps,
        installedApps,
        hostType: h.type || 'console',
        mac: String(rs.mac || '').toUpperCase()
      });
    }

    // Flatten all fleet devices
    const devices = [];
    for (const grp of devGroups) {
      const host = hostMap.get(grp.hostId);
      const siteName = (grp.hostName || (host && host.name) || 'Unknown Site').trim();
      for (const d of (grp.devices || [])) {
        const isOnline = String(d.status || '').toLowerCase() === 'online';
        const fwStatus = String(d.firmwareStatus || '');
        const hasUpdate = fwStatus === 'updateAvailable' || Boolean(d.updateAvailable);
        const sev = !isOnline ? 'crit' : hasUpdate ? 'warn' : 'ok';
        const statusText = !isOnline
          ? 'Offline'
          : hasUpdate
            ? ('Update ' + (d.version || '') + (d.updateAvailable ? ' → ' + d.updateAvailable : ''))
            : 'Online';

        devices.push({
          id: (grp.hostId || '') + ':' + (d.id || d.mac || d.name),
          hostId: grp.hostId || '',
          site: siteName,
          name: d.name || d.model || d.mac || 'Unnamed Device',
          model: d.model || d.shortname || '—',
          productLine: (d.productLine || 'network').toLowerCase(),
          ip: d.ip || '—',
          mac: d.mac || '—',
          version: d.version || '—',
          updateAvailable: d.updateAvailable || '',
          firmwareStatus: fwStatus || (hasUpdate ? 'updateAvailable' : 'upToDate'),
          hasUpdate,
          isOnline,
          status: statusText,
          sev,
          startupTime: d.startupTime || '—',
          adoptionTime: d.adoptionTime || '—',
          note: d.note || ''
        });
      }
    }

    // Build Site Manager sites list
    const sites = sitesRaw.map((s) => {
      const meta = s.meta || {};
      const st = s.statistics || {};
      const c = st.counts || {};
      const host = hostMap.get(s.hostId) || { name: meta.desc || meta.name || 'Site', hardware: 'UniFi Console', ip: '—', apps: [] };
      const desc = (meta.desc || '').trim();
      const displayName = (!desc || desc.toLowerCase() === 'default') ? host.name : (host.name + ' · ' + desc);

      const wansObj = st.wans || {};
      const wanEntries = Object.entries(wansObj).filter(([, v]) => v && typeof v === 'object');
      const primaryWan = wanEntries.length > 0 ? wanEntries[0][1] : null;
      const wanUptime = primaryWan && typeof primaryWan.wanUptime === 'number' ? primaryWan.wanUptime : null;
      const ispName = (primaryWan && primaryWan.ispInfo && primaryWan.ispInfo.name)
        || (st.ispInfo && st.ispInfo.name)
        || '—';
      const wanIp = (primaryWan && primaryWan.externalIp) || host.ip || '—';

      const totalDevice = Number(c.totalDevice || 0);
      const offlineDevice = Number(c.offlineDevice || 0);
      const onlineDevice = Math.max(0, totalDevice - offlineDevice);
      const pendingUpdates = Number(c.pendingUpdateDevice || 0);
      const clients = Number(c.wifiClient || 0) + Number(c.wiredClient || 0);

      const siteDevices = devices.filter((d) => d.hostId === s.hostId);
      const protectCount = siteDevices.filter((d) => d.productLine === 'protect').length;
      const accessCount = siteDevices.filter((d) => d.productLine === 'access').length;

      let sev = 'ok';
      let statusLabel = 'Healthy';
      if (offlineDevice > 0 || (wanUptime !== null && wanUptime < 95)) {
        sev = 'crit';
        statusLabel = offlineDevice > 0 ? (offlineDevice + ' offline') : 'WAN degraded';
      } else if (pendingUpdates > 0 || (wanUptime !== null && wanUptime < 99.9)) {
        sev = 'warn';
        statusLabel = pendingUpdates > 0 ? (pendingUpdates + ' update' + (pendingUpdates > 1 ? 's' : '')) : 'WAN dip';
      }

      return {
        id: s.siteId || s.hostId || displayName,
        hostId: s.hostId || '',
        name: displayName,
        site: displayName,
        hardware: host.hardware,
        isp: ispName,
        wanIp,
        wanCount: wanEntries.length,
        wanUptime,
        totalDevice,
        onlineDevice,
        offlineDevice,
        pendingUpdates,
        clients,
        protectCount,
        accessCount,
        apps: host.apps,
        siteSlug: (meta.name || 'default').trim() || 'default',
        hostType: host.hostType || 'console',
        cloudApps: cloudAppsForHost(host, true),
        sev,
        status: statusLabel
      };
    });

    // Sort sites: issues first, then by total devices desc
    sites.sort((a, b) => {
      const rank = { crit: 0, warn: 1, ok: 2, idle: 3 };
      if (rank[a.sev] !== rank[b.sev]) return rank[a.sev] - rank[b.sev];
      return b.totalDevice - a.totalDevice || a.name.localeCompare(b.name);
    });

    // Protect data
    const prot = data.protect || {};
    const nvr = prot.nvrs && typeof prot.nvrs === 'object' ? prot.nvrs : null;
    const protectSiteName = (nvr && nvr.name) ? nvr.name : 'Protect Console';
    const protectVersion = (prot.meta && prot.meta.applicationVersion) ? prot.meta.applicationVersion : null;

    const protCameras = (Array.isArray(prot.cameras) ? prot.cameras : []).map((cam) => {
      const connected = String(cam.state || '').toUpperCase() === 'CONNECTED';
      return {
        id: 'cam:' + (cam.id || cam.name),
        site: protectSiteName,
        name: cam.name || 'Camera',
        kind: 'Camera',
        model: cam.type || cam.modelKey || 'Protect Camera',
        ip: cam.host || '—',
        mac: cam.mac || '—',
        version: 'Protect ' + (protectVersion || '—'),
        isOnline: connected,
        sev: connected ? 'ok' : 'crit',
        status: connected ? 'Connected' : 'Disconnected',
        detail: cam.isMicEnabled ? 'Mic enabled' : 'Video stream'
      };
    });

    const protSecurity = [];
    for (const sr of (Array.isArray(prot.sirens) ? prot.sirens : [])) {
      const connected = String(sr.state || '').toUpperCase() === 'CONNECTED';
      const active = Boolean(sr.sirenStatus && sr.sirenStatus.isActive);
      protSecurity.push({
        id: 'siren:' + (sr.id || sr.name),
        site: protectSiteName,
        name: sr.name || 'Siren',
        kind: 'Siren',
        model: sr.type || 'USL Siren',
        ip: '—',
        mac: sr.mac || '—',
        version: 'Protect ' + (protectVersion || '—'),
        isOnline: connected,
        sev: !connected ? 'crit' : active ? 'warn' : 'ok',
        status: !connected ? 'Offline' : active ? 'ACTIVE' : 'Idle · Armed Ready',
        detail: active ? 'Siren active' : 'Siren idle'
      });
    }
    for (const sn of (Array.isArray(prot.sensors) ? prot.sensors : [])) {
      const connected = String(sn.state || '').toUpperCase() === 'CONNECTED';
      const opened = sn.isOpened === true;
      const bat = sn.batteryStatus && typeof sn.batteryStatus.percentage === 'number' ? (sn.batteryStatus.percentage + '%') : null;
      const temp = sn.stats && sn.stats.temperature && typeof sn.stats.temperature.value === 'number'
        ? (sn.stats.temperature.value.toFixed(1) + '°C') : null;
      protSecurity.push({
        id: 'sensor:' + (sn.id || sn.name),
        site: protectSiteName,
        name: sn.name || 'Sensor',
        kind: 'Sensor',
        model: sn.type || 'Protect Sensor',
        ip: '—',
        mac: sn.mac || '—',
        version: bat ? ('Battery ' + bat) : '—',
        isOnline: connected,
        sev: !connected ? 'crit' : (sn.batteryStatus && sn.batteryStatus.isLow) ? 'warn' : 'ok',
        status: !connected ? 'Offline' : opened ? 'Open' : 'Connected',
        detail: [bat ? ('Bat ' + bat) : '', temp || ''].filter(Boolean).join(' · ') || 'Nominal'
      });
    }
    for (const ch of (Array.isArray(prot.chimes) ? prot.chimes : [])) {
      const connected = String(ch.state || '').toUpperCase() === 'CONNECTED';
      protSecurity.push({
        id: 'chime:' + (ch.id || ch.name),
        site: protectSiteName,
        name: ch.name || 'Chime',
        kind: 'Chime',
        model: ch.type || 'UP Chime',
        ip: '—',
        mac: ch.mac || '—',
        version: 'Protect ' + (protectVersion || '—'),
        isOnline: connected,
        sev: connected ? 'ok' : 'crit',
        status: connected ? 'Connected' : 'Offline',
        detail: 'Doorbell chime'
      });
    }

    // Merge Protect alarm/SuperLink hardware from Site Manager devices (Keypad, SuperLink Gateway, Alarm Hub Kit)
    const existingNames = new Set([
      ...protCameras.map((x) => x.name.toLowerCase()),
      ...protSecurity.map((x) => x.name.toLowerCase())
    ]);
    for (const d of devices) {
      if (d.productLine === 'protect' && d.site.toLowerCase() === protectSiteName.toLowerCase()) {
        if (!existingNames.has(d.name.toLowerCase())) {
          protSecurity.push({
            id: 'smprot:' + d.id,
            site: d.site,
            name: d.name,
            kind: 'Alarm / Bridge',
            model: d.model,
            ip: d.ip,
            mac: d.mac,
            version: d.version,
            isOnline: d.isOnline,
            sev: d.sev,
            status: d.status,
            detail: 'Site Manager Protect device'
          });
        }
      }
    }

    // Access hardware from Site Manager
    const accessHardware = devices
      .filter((d) => d.productLine === 'access')
      .map((d) => ({
        ...d,
        kind: d.model.toLowerCase().includes('hub') ? 'Door Hub' : 'Reader'
      }));

    const accessDoors = (data.access && Array.isArray(data.access.doors)) ? data.access.doors : [];

    // Protect Integration feed belongs to the NVR whose MAC matches a Site Manager host.
    const nvrMac = nvr && nvr.mac ? String(nvr.mac).toUpperCase() : '';
    let protectHost = null;
    if (nvrMac) {
      for (const h of hostMap.values()) {
        if (h.mac && h.mac === nvrMac) { protectHost = h; break; }
      }
    }
    if (!protectHost && protectSiteName) {
      for (const h of hostMap.values()) {
        if (h.name.toLowerCase() === protectSiteName.toLowerCase()) { protectHost = h; break; }
      }
    }

    state.model = {
      sites,
      devices,
      hosts: Array.from(hostMap.values()),
      protectHost,
      protectCameras: protCameras,
      protectSecurity: protSecurity,
      accessHardware,
      accessDoors,
      nvr,
      protectVersion,
      protectSiteName,
      protectConfigured: Boolean(prot.configured),
      accessMeta: data.access || {}
    };
  }

  function renderHeader() {
    const rt = (state.raw && state.raw.runtime) || {};
    const titleEl = document.querySelector('.brand-text-default');
    if (titleEl && rt.consoleTitle) titleEl.textContent = rt.consoleTitle;

    const pillText = $('runtime-pill-text');
    if (pillText) {
      const lang = String(rt.language || 'Blood').toUpperCase();
      const ver = String(rt.version || '0.0.25').replace(/^v/i, '');
      const size = rt.binaryBytes ? (' · ' + fmtBytes(rt.binaryBytes)) : '';
      pillText.textContent = lang + ' v' + ver + size + ' · ' + (rt.pollMs || 0) + ' ms';
    }
    const demoOn = isDemoMode();
    const demoTag = $('demo-tag');
    if (demoTag) demoTag.hidden = !demoOn;
    const demoToggle = $('demo-toggle');
    if (demoToggle) {
      const label = demoOn ? 'Demo mode on' : 'Demo mode';
      demoToggle.setAttribute('aria-pressed', String(demoOn));
      demoToggle.removeAttribute('aria-label');
      demoToggle.textContent = label;
    }
    const logout = $('logout-link');
    if (logout) {
      const href = (rt.logoutUrl && String(rt.logoutUrl).trim()) || logout.getAttribute('href') || 'https://auth.nijemtech.com/logout';
      logout.setAttribute('href', href);
      logout.setAttribute('title', 'Log out of NOC, Brains, and Fleet (shared nijemtech SSO)');
    }
    const smLink = $('site-manager-cloud-link');
    if (smLink) {
      if (demoOn) {
        if (smLink.tagName === 'A') {
          const span = document.createElement('span');
          span.id = 'site-manager-cloud-link';
          span.className = 'cloud-link cloud-link-top cloud-link-disabled';
          span.setAttribute('aria-disabled', 'true');
          span.title = 'UniFi console links are disabled in demo mode';
          span.textContent = 'Open in UniFi ·';
          smLink.replaceWith(span);
        }
      } else if (smLink.tagName !== 'A') {
        const a = document.createElement('a');
        a.id = 'site-manager-cloud-link';
        a.className = 'cloud-link cloud-link-top';
        a.href = UNIFI_CLOUD;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.title = 'Open UniFi Site Manager';
        a.innerHTML = 'Open in UniFi <span aria-hidden="true">↗</span><span class="skip-link"> (opens in a new tab)</span>';
        smLink.replaceWith(a);
      }
    }
    const upd = $('updated-text');
    if (upd) {
      upd.textContent = 'Updated ' + fmtTimeET(rt.lastPollEpoch);
    }
  }

  function renderGauges() {
    const m = state.model;
    const totalSites = m.sites.length;
    const healthySites = m.sites.filter((s) => s.sev !== 'crit').length;
    const degradedSites = totalSites - healthySites;
    const sitePct = totalSites ? (healthySites / totalSites) * 100 : 0;

    const totalDev = m.devices.length;
    const onlineDev = m.devices.filter((d) => d.isOnline).length;
    const offlineDev = totalDev - onlineDev;
    const devPct = totalDev ? (onlineDev / totalDev) * 100 : 0;

    const outdatedDev = m.devices.filter((d) => d.hasUpdate).length;
    const currentDev = totalDev - outdatedDev;
    const fwPct = totalDev ? (currentDev / totalDev) * 100 : 0;

    const wanSites = m.sites.filter((s) => s.wanUptime !== null);
    const avgWan = wanSites.length
      ? wanSites.reduce((acc, s) => acc + s.wanUptime, 0) / wanSites.length
      : null;
    const wanDipCount = wanSites.filter((s) => s.wanUptime < 99.9).length;

    const allProtect = [...m.protectCameras, ...m.protectSecurity];
    const protOnline = allProtect.filter((x) => x.isOnline).length;
    const protOffline = allProtect.length - protOnline;
    const protPct = allProtect.length ? (protOnline / allProtect.length) * 100 : 0;
    const siren = m.protectSecurity.find((x) => x.kind === 'Siren');

    const accAndSens = [...m.accessHardware, ...m.protectSecurity.filter((x) => x.kind === 'Sensor')];
    const accOnline = accAndSens.filter((x) => x.isOnline).length;
    const accPct = accAndSens.length ? (accOnline / accAndSens.length) * 100 : 0;

    const gauges = [
      {
        id: 'sites',
        title: 'Sites Online',
        pct: sitePct,
        missing: totalSites === 0,
        color: degradedSites > 0 ? 'var(--status-warn)' : 'var(--status-ok)',
        primary: fmtPct(sitePct),
        secondary: healthySites + '/' + totalSites,
        sub: degradedSites > 0 ? (degradedSites + ' with offline gear') : 'All sites nominal',
        onClick: () => openSitesModal('All Managed Sites', 'Site Manager Fleet')
      },
      {
        id: 'devices',
        title: 'Devices Online',
        pct: devPct,
        missing: totalDev === 0,
        color: offlineDev > 0 ? 'var(--accent-cyan)' : 'var(--status-ok)',
        primary: fmtPct(devPct),
        secondary: onlineDev + '/' + totalDev,
        sub: offlineDev > 0 ? (offlineDev + ' offline across fleet') : 'Zero offline devices',
        onClick: () => openDevicesModal('Fleet Devices', 'All Sites · Click any row for telemetry', m.devices)
      },
      {
        id: 'firmware',
        title: 'Firmware Current',
        pct: fwPct,
        missing: totalDev === 0,
        color: outdatedDev > 0 ? 'var(--status-warn)' : 'var(--status-ok)',
        primary: fmtPct(fwPct),
        secondary: currentDev + '/' + totalDev,
        sub: outdatedDev > 0 ? (outdatedDev + ' updates available') : 'All firmware current',
        onClick: () => openDevicesModal(
          outdatedDev > 0 ? 'Firmware Status (Updates Pending)' : 'Firmware Status (All Current)',
          'All Sites · Sorted with pending updates first',
          [...m.devices].sort((a, b) => Number(b.hasUpdate) - Number(a.hasUpdate)),
          outdatedDev > 0 ? 'warn' : 'all'
        )
      },
      {
        id: 'wan',
        title: 'WAN Uptime',
        pct: avgWan !== null ? avgWan : 0,
        missing: avgWan === null,
        color: avgWan === null ? 'var(--status-idle)' : avgWan >= 99.5 ? 'var(--status-ok)' : 'var(--status-warn)',
        primary: avgWan !== null ? fmtPct(avgWan) : '—',
        secondary: wanSites.length + ' WANs',
        sub: wanDipCount > 0 ? (wanDipCount + (wanDipCount === 1 ? ' site' : ' sites') + ' below 99.9%') : '100% monitored WANs',
        onClick: () => openSitesModal('WAN & ISP Uptime by Site', 'Site Manager · Live WAN telemetry')
      },
      {
        id: 'protect',
        title: 'Protect Gear',
        pct: protPct,
        missing: allProtect.length === 0,
        color: protOffline > 0 ? 'var(--status-warn)' : 'var(--status-ok)',
        primary: fmtPct(protPct),
        secondary: protOnline + '/' + allProtect.length,
        sub: siren ? (siren.name + ': ' + (siren.status.startsWith('Idle') ? 'Idle' : siren.status)) : (protOffline + ' offline'),
        onClick: () => openProtectModal('Protect Cameras, Sensors & Alarm', m.protectSiteName + (m.protectVersion ? ' · Protect v' + m.protectVersion : ''), allProtect)
      },
      {
        id: 'access',
        title: 'Access & Sensors',
        pct: accPct,
        missing: accAndSens.length === 0,
        color: accAndSens.length === 0 ? 'var(--status-idle)' : accOnline === accAndSens.length ? 'var(--status-ok)' : 'var(--status-warn)',
        primary: fmtPct(accPct),
        secondary: accOnline + '/' + accAndSens.length,
        sub: m.accessHardware.length + ' hubs/readers · ' + m.protectSecurity.filter((x) => x.kind === 'Sensor').length + ' sensor',
        onClick: () => openProtectModal('Access Hubs, Readers & Sensors', 'Fleet Access + Protect Sensors', accAndSens)
      }
    ];

    const grid = $('gauge-grid');
    grid.innerHTML = gauges.map((g) => (
      '<button type="button" class="gauge-tile" data-gauge="' + g.id + '" title="Inspect ' + esc(g.title) + '">' +
        '<div class="gauge-head">' +
          '<span class="gauge-title">' + esc(g.title) + '</span>' +
          '<span class="gauge-head-right">' +
            '<span class="vu-jewel tone-' + vuTone(g.color) + '" aria-hidden="true"></span>' +
            '<span class="inspect-arrow" aria-hidden="true">↗</span>' +
          '</span>' +
        '</div>' +
        gaugeSvg(g.missing ? NaN : g.pct, g.color, g.primary, g.secondary, g.id) +
        '<span class="gauge-sub">' + esc(g.sub) + '</span>' +
      '</button>'
    )).join('');

    for (const g of gauges) {
      const btn = grid.querySelector('[data-gauge="' + g.id + '"]');
      if (btn) btn.addEventListener('click', g.onClick);
    }
    syncVuNeedles(grid, gauges.map((g) => ({
      id: g.id,
      kind: g.id,
      pct: g.pct,
      missing: g.missing,
      intensity: vuIntensityFor(g.id),
    })));
    bindVuHold(grid);
  }

  function wanSegmentsHtml(site) {
    const segs = [];
    if (site.wanUptime === null) {
      for (let i = 0; i < 24; i++) segs.push('<span class="wan-seg idle"></span>');
      return segs.join('');
    }
    const upSegs = Math.round((site.wanUptime / 100) * 24);
    const downSegs = Math.max(0, 24 - upSegs);
    for (let i = 0; i < 24; i++) {
      if (i >= 24 - downSegs) {
        segs.push('<span class="wan-seg ' + (site.wanUptime < 95 ? 'crit' : 'warn') + '"></span>');
      } else {
        segs.push('<span class="wan-seg"></span>');
      }
    }
    return segs.join('');
  }

  function filteredSites() {
    const q = state.siteFilter.trim().toLowerCase();
    if (!q) return state.model.sites;
    return state.model.sites.filter((s) =>
      s.name.toLowerCase().includes(q) ||
      s.hardware.toLowerCase().includes(q) ||
      s.isp.toLowerCase().includes(q) ||
      s.wanIp.toLowerCase().includes(q)
    );
  }

  function siteTrafficFor(site) {
    const traffic = state.homelab.traffic || {};
    const list = asArray(traffic.sites);
    const hit = list.find((t) => t.id === site.id || t.id === site.siteId || t.name === site.name || ('site:' + t.id) === ('site:' + site.id));
    if (!hit) return null;
    const series = asArray(hit.series);
    return {
      sent: numOrNull(hit.sentTotal ?? hit.sentBytes ?? hit.txTotal) || 0,
      recv: numOrNull(hit.recvTotal ?? hit.receivedBytes ?? hit.rxTotal) || 0,
      rx: series.map((p) => Number(p.rx ?? p.received ?? 0) || 0),
      tx: series.map((p) => Number(p.tx ?? p.sent ?? 0) || 0),
      available: hit.available !== false,
      reason: hit.reason || ''
    };
  }

  function renderSites() {
    const list = filteredSites();
    const totalClients = state.model.sites.reduce((a, s) => a + s.clients, 0);
    const sub = $('sites-summary-sub');
    if (sub) {
      sub.textContent = state.model.sites.length + ' sites · ' + state.model.devices.length + ' devices · ' + totalClients + ' clients · problem sites first';
    }
    const note = $('gateway-metrics-note');
    if (note) {
      note.hidden = false;
      note.textContent = 'Gateway CPU, RAM, and storage are not reported on the Site Manager feed. Metrics appear on Tailnet host cards when Tailscale provides them.';
    }

    const container = $('sites-container');
    if (list.length === 0) {
      container.innerHTML = '<div class="table-shell"><div class="empty-state">No sites match "' + esc(state.siteFilter) + '".</div></div>';
      return;
    }

    if (state.siteView === 'cards') {
      const trafficAvail = list.filter((s) => {
        const tr = siteTrafficFor(s);
        return tr && tr.available !== false && ((tr.rx && tr.rx.length) || (tr.tx && tr.tx.length) || tr.sent || tr.recv);
      }).length;
      const trafficNote = trafficAvail === 0
        ? '<p class="section-traffic-note honest-note" id="sites-traffic-note">Site traffic series unavailable for this fleet — sparklines omitted on cards.</p>'
        : (trafficAvail < list.length
          ? '<p class="section-traffic-note honest-note" id="sites-traffic-note">Traffic series missing for ' + (list.length - trafficAvail) + ' of ' + list.length + ' sites — those cards omit sparklines.</p>'
          : '');
      const problems = list.filter((s) => s.sev === 'crit' || s.sev === 'warn');
      const healthy = list.filter((s) => s.sev !== 'crit' && s.sev !== 'warn');
      container.classList.remove('sites-show-all-cards');

      // Dense fleets: omit per-card sparklines so problem cards stay short (page height targets).
      const denseFleet = list.length > 24;
      function siteCardHtml(s, opts) {
        opts = opts || {};
        const wanText = s.wanUptime !== null ? fmtPct(s.wanUptime) : 'No WAN';
        const tr = siteTrafficFor(s);
        const hasTraffic = !denseFleet && tr && tr.available !== false && ((tr.rx && tr.rx.length) || (tr.tx && tr.tx.length) || tr.sent || tr.recv);
        const sparkBlock = hasTraffic
          ? ('<div class="site-spark site-card-expand">' +
              '<div class="spark-head"><span class="spark-title">Traffic</span><span class="spark-totals">' +
                esc('↓ ' + fmtBytesLong(tr.recv) + ' · ↑ ' + fmtBytesLong(tr.sent)) + '</span></div>' +
              sparklineSvg(tr.rx.length ? tr.rx : [0], tr.tx.length ? tr.tx : [0]) +
            '</div>')
          : '';
        const problem = s.sev === 'crit' || s.sev === 'warn';
        const oneLine = !!opts.oneLine;
        const expanded = !!(state.expandedSiteIds && state.expandedSiteIds[s.id]);
        return (
          '<article class="site-card site-card-compact' +
            (problem ? ' site-card-problem' : ' site-card-healthy') +
            (oneLine ? ' site-card-oneline' : '') +
            (denseFleet && problem ? ' site-card-dense' : '') +
            (expanded ? ' is-expanded' : '') +
            '" data-site-id="' + esc(s.id) + '"' +
            (problem || oneLine ? ' data-compact-collapsible="1"' : '') + '>' +
            '<div class="site-card-head">' +
              '<button type="button" class="site-name-btn" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                '<span class="site-name">' + esc(s.name) + '</span>' +
                (oneLine
                  ? '<span class="site-hw site-hw-compact">' + s.onlineDevice + '/' + s.totalDevice + ' · ' + s.clients + ' cli</span>'
                  : '<span class="site-hw">' + esc(s.hardware) + ' · ' + esc(s.isp) + '</span>') +
              '</button>' +
              statusMeta(s.sev, s.status) +
            '</div>' +
            (oneLine ? '' : (
              '<div class="kpi-strip kpi-strip-compact site-card-expand">' +
                '<button type="button" class="kpi-cell" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                  '<span class="kpi-cell-lbl">Dev</span><span class="kpi-cell-val">' + s.onlineDevice + '/' + s.totalDevice + '</span></button>' +
                '<button type="button" class="kpi-cell" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                  '<span class="kpi-cell-lbl">Cli</span><span class="kpi-cell-val">' + s.clients + '</span></button>' +
                '<button type="button" class="kpi-cell" data-action="site-updates" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                  '<span class="kpi-cell-lbl">Upd</span><span class="kpi-cell-val">' + s.pendingUpdates + '</span></button>' +
                '<button type="button" class="kpi-cell" data-action="site-wan" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                  '<span class="kpi-cell-lbl">WAN</span><span class="kpi-cell-val">' + esc(wanText) + '</span></button>' +
              '</div>' +
              sparkBlock +
              (denseFleet
                ? '<div class="site-footer site-card-expand site-footer-dense">' +
                    '<button type="button" class="link-chip" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">Inspect</button>' +
                  '</div>'
                : ('<div class="site-footer site-card-expand">' +
                    '<span class="site-isp" title="' + esc(s.isp + ' · ' + s.wanIp) + '">' + esc(s.wanIp) + '</span>' +
                    '<div class="site-links">' +
                      (s.protectCount > 0 ? '<button type="button" class="link-chip" data-action="site-protect" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' + s.protectCount + ' Protect</button>' : '') +
                      (s.accessCount > 0 ? '<button type="button" class="link-chip" data-action="site-access" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' + s.accessCount + ' Access</button>' : '') +
                      (window.UniFiFirmwareUpdates ? window.UniFiFirmwareUpdates.renderSiteUpdateButton(s) : '') +
                      '<button type="button" class="link-chip" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">Inspect</button>' +
                    '</div>' +
                  '</div>'))
            )) +
          '</article>'
        );
      }

      const problemBlock = problems.length
        ? ('<div class="site-grid site-grid-problems" id="sites-problem-grid">' +
            problems.map((s) => siteCardHtml(s, { oneLine: false })).join('') +
          '</div>')
        : '';
      const healthyBlock = healthy.length
        ? ('<div class="sites-healthy-block">' +
            '<div class="sites-healthy-head"><span class="section-sub">' + healthy.length + ' healthy sites</span></div>' +
            '<div class="site-grid site-grid-healthy" id="sites-healthy-grid">' +
              healthy.map((s) => siteCardHtml(s, { oneLine: true })).join('') +
            '</div>' +
          '</div>')
        : '';
      const summary = '<div class="sites-view-toggle"><span class="section-sub">' +
        problems.length + ' problem · ' + healthy.length + ' healthy</span></div>';

      container.innerHTML = trafficNote + summary + problemBlock + healthyBlock;

      container.querySelectorAll('[data-action]').forEach((el) => {
        el.addEventListener('click', (ev) => {
          const action = el.getAttribute('data-action');
          const hostId = el.getAttribute('data-host');
          const name = el.getAttribute('data-name') || 'Site';
          // On phone, tapping the problem card title toggles details instead of opening a modal.
          if (action === 'site-devices' && el.classList.contains('site-name-btn')) {
            const card = el.closest('.site-card-problem');
            if (card && window.matchMedia && window.matchMedia('(max-width: 640px)').matches) {
              const siteId = card.getAttribute('data-site-id');
              const nowExpanded = card.classList.toggle('is-expanded');
              if (siteId) {
                state.expandedSiteIds = state.expandedSiteIds || {};
                if (nowExpanded) state.expandedSiteIds[siteId] = true;
                else delete state.expandedSiteIds[siteId];
              }
              ev.preventDefault();
              return;
            }
          }
          const devs = state.model.devices.filter((d) => d.hostId === hostId);
          if (action === 'site-updates') openDevicesModal(name + ' — Firmware & Devices', 'Site Manager · ' + name, devs, 'warn');
          else if (action === 'site-protect') openDevicesModal(name + ' — Protect Devices', 'Site Manager · ' + name, devs.filter((d) => d.productLine === 'protect'));
          else if (action === 'site-access') openDevicesModal(name + ' — Access Devices', 'Site Manager · ' + name, devs.filter((d) => d.productLine === 'access'));
          else if (action === 'site-wan') openSitesModal(name + ' — WAN & Site Telemetry', 'Site Manager · ' + name, hostId);
          else openDevicesModal(name + ' — Managed Devices', 'Site Manager · ' + name, devs);
        });
      });
    } else {
      container.classList.remove('sites-show-all-cards');
      const cols = [
        { key: 'name', label: 'Site', width: 220 },
        { key: 'status', label: 'Status', width: 130, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'hardware', label: 'Console', width: 140, mono: true },
        { key: 'isp', label: 'Primary ISP', width: 210 },
        { key: 'wanUptime', label: 'WAN Up', width: 95, num: true, render: (r) => r.wanUptime !== null ? fmtPct(r.wanUptime) : '—' },
        { key: 'totalDevice', label: 'Devices', width: 95, num: true, render: (r) => r.onlineDevice + '/' + r.totalDevice },
        { key: 'clients', label: 'Clients', width: 85, num: true },
        { key: 'pendingUpdates', label: 'Updates', width: 85, num: true }
      ];
      const sorted = sortRows(list, state.siteTableSort);
      container.innerHTML = '<div class="table-shell"><div class="table-scroll" id="site-table-scroll"></div></div>';
      renderDataTable($('site-table-scroll'), {
        columns: cols,
        rows: sorted,
        sort: state.siteTableSort,
        colWidths: state.siteColWidths,
        density: 'compact',
        onSort: (key) => { state.siteTableSort = toggleSort(state.siteTableSort, key); renderSites(); },
        onResize: (key, w) => { state.siteColWidths[key] = w; },
        onRowClick: (row) => openSitesModal(row.name, 'Site Manager · ' + row.name, row.hostId),
        selectedId: null
      });
    }
  }

  function renderCloudSectionLinks() {
    const m = state.model;
    const protEl = $('protect-cloud-link');
    if (protEl) {
      const ph = m.protectHost;
      protEl.innerHTML = cloudLinkHtml(cloudUrl('protect', ph && ph.id, ph && ph.hostType), 'Open Protect in UniFi', '', 'Open ' + (m.protectSiteName || 'Protect') + ' in UniFi Protect');
    }
    const accEl = $('access-cloud-links');
    if (accEl) {
      const hosts = (m.hosts || []).filter((h) => h.hostType !== 'network-server' && (h.installedApps || []).includes('access'));
      hosts.sort((a, b) => a.name.localeCompare(b.name));
      accEl.innerHTML = hosts.map((h) => cloudLinkHtml(
        cloudUrl('access', h.id, h.hostType),
        hosts.length > 1 ? 'Access · ' + h.name : 'Open Access in UniFi',
        '',
        'Open ' + h.name + ' in UniFi Access'
      )).join('');
      if (!hosts.length) accEl.innerHTML = cloudLinkHtml(UNIFI_CLOUD, 'Open Access in UniFi');
    }
  }

  function renderProtectAndAccess() {
    const m = state.model;
    const sub = $('protect-summary-sub');
    if (sub) {
      sub.textContent = (m.protectSiteName || 'Protect') + (m.protectVersion ? ' · Protect v' + m.protectVersion : '') + ' · ' + m.accessHardware.length + ' Access hubs/readers';
    }

    const camOnline = m.protectCameras.filter((c) => c.isOnline).length;
    const camPct = m.protectCameras.length ? (camOnline / m.protectCameras.length) * 100 : 0;

    const secOnline = m.protectSecurity.filter((s) => s.isOnline).length;
    const siren = m.protectSecurity.find((s) => s.kind === 'Siren');

    const accOnline = m.accessHardware.filter((a) => a.isOnline).length;

    const paGrid = $('pa-grid');
    paGrid.innerHTML =
      // Panel 1: Protect Cameras
      '<article class="pa-card">' +
        '<div class="pa-head">' +
          '<div><h3 class="pa-title">Protect Cameras</h3><div class="pa-sub">' + esc(m.protectSiteName) + (m.nvr && m.nvr.type ? ' · ' + esc(m.nvr.type) : '') + '</div></div>' +
          statusMeta(camOnline === m.protectCameras.length ? 'ok' : 'warn', camOnline + '/' + m.protectCameras.length + ' online') +
        '</div>' +
        '<div class="pa-body-split">' +
          gaugeSvg(m.protectCameras.length ? camPct : NaN, camOnline === m.protectCameras.length ? 'var(--status-ok)' : 'var(--status-warn)', camOnline + '/' + m.protectCameras.length, fmtPct(camPct), 'cameras') +
          '<div class="pa-list">' +
            (m.protectCameras.length ? m.protectCameras.map((c) => (
              '<button type="button" class="pa-row" data-pa="cameras">' +
                '<span class="pa-row-name">' + esc(c.name) + '</span>' +
                statusMeta(c.sev, c.status) +
              '</button>'
            )).join('') : '<div class="empty-state">No Protect cameras configured</div>') +
          '</div>' +
        '</div>' +
        '<button type="button" class="pa-foot-btn" data-pa="cameras"><span>Inspect all cameras &amp; NVR telemetry</span><span aria-hidden="true">↗</span></button>' +
      '</article>' +

      // Panel 2: Sensors, Siren & Alarm
      '<article class="pa-card">' +
        '<div class="pa-head">' +
          '<div><h3 class="pa-title">Sensors, Siren &amp; Alarm</h3><div class="pa-sub">' + esc(m.protectSiteName) + ' · SuperLink &amp; Sense</div></div>' +
          statusMeta(siren && siren.sev === 'warn' ? 'warn' : (secOnline === m.protectSecurity.length ? 'ok' : 'crit'), siren ? (siren.name + ' ' + (siren.status.startsWith('Idle') ? 'Idle' : siren.status)) : (secOnline + '/' + m.protectSecurity.length)) +
        '</div>' +
        '<div class="pa-list">' +
          (m.protectSecurity.length ? m.protectSecurity.slice(0, 6).map((s) => (
            '<button type="button" class="pa-row" data-pa="security">' +
              '<span class="pa-row-name">' + esc(s.name) + ' <span class="pa-row-meta">(' + esc(s.model) + ')</span></span>' +
              statusMeta(s.sev, s.status) +
            '</button>'
          )).join('') : '<div class="empty-state">No Protect sensors or sirens configured</div>') +
        '</div>' +
        '<button type="button" class="pa-foot-btn" data-pa="security"><span>Inspect all sensors, keypad &amp; siren (' + m.protectSecurity.length + ')</span><span aria-hidden="true">↗</span></button>' +
      '</article>' +

      // Panel 3: UniFi Access Hubs & Readers
      '<article class="pa-card">' +
        '<div class="pa-head">' +
          '<div><h3 class="pa-title">UniFi Access Doors &amp; Hubs</h3><div class="pa-sub">Site Manager Access Hardware</div></div>' +
          statusMeta(m.accessHardware.length && accOnline === m.accessHardware.length ? 'ok' : 'idle', accOnline + '/' + m.accessHardware.length + ' online') +
        '</div>' +
        '<div class="cloud-links pa-cloud-links" id="access-cloud-links" aria-label="Open UniFi Access consoles"></div>' +
        '<div class="pa-list">' +
          (m.accessHardware.length ? m.accessHardware.slice(0, 5).map((a) => (
            '<button type="button" class="pa-row" data-pa="access">' +
              '<span class="pa-row-name">' + esc(a.name) + ' <span class="pa-row-meta">· ' + esc(a.site) + '</span></span>' +
              statusMeta(a.sev, a.status) +
            '</button>'
          )).join('') : '<div class="empty-state">No UniFi Access devices found</div>') +
        '</div>' +
        (m.accessMeta && m.accessMeta.connectorStatus !== 'connected'
          ? '<div class="honest-note honest-note-slim">' + esc(friendlyFeedNote(m.accessMeta.note, 'access')) + '</div>'
          : '') +
        '<button type="button" class="pa-foot-btn" data-pa="access"><span>Inspect all Access hubs &amp; readers (' + m.accessHardware.length + ')</span><span aria-hidden="true">↗</span></button>' +
      '</article>';

    syncVuNeedles(paGrid, [{
      id: 'cameras',
      kind: 'cameras',
      pct: camPct,
      missing: m.protectCameras.length === 0,
      intensity: vuIntensityFor('cameras'),
    }]);
    bindVuHold(paGrid);
    // Protect Cameras VU meter / radial gauge opens the same cameras drill-down
    const skin = activeSkin();
    paGrid.querySelectorAll('.pa-body-split > .gauge-svg-wrap, .pa-body-split > .vu-wrap, .pa-body-split > .vu-readout').forEach((el) => {
      const isVu = el.classList.contains('vu-wrap') || el.classList.contains('vu-readout');
      const isSvg = el.classList.contains('gauge-svg-wrap');
      // Only the visible skin control is keyboard-focusable (avoids aria-hidden + focus).
      if (Skins.isHifi(skin) && isSvg) return;
      if (!Skins.isHifi(skin) && isVu) return;
      el.classList.add('pa-gauge-click');
      if (isVu) el.removeAttribute('aria-hidden');
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('title', 'Inspect Protect cameras');
      const open = () => openProtectModal('Protect Cameras', m.protectSiteName, m.protectCameras);
      el.addEventListener('click', open);
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
      });
    });

    paGrid.querySelectorAll('[data-pa="cameras"]').forEach((el) =>
      el.addEventListener('click', () => openProtectModal('Protect Cameras', m.protectSiteName, m.protectCameras))
    );
    paGrid.querySelectorAll('[data-pa="security"]').forEach((el) =>
      el.addEventListener('click', () => openProtectModal('Protect Sensors, Siren & Alarm Hardware', m.protectSiteName, m.protectSecurity))
    );
    paGrid.querySelectorAll('[data-pa="access"]').forEach((el) =>
      el.addEventListener('click', () => openDevicesModal('UniFi Access Hubs & Readers', 'Fleet Access Hardware', m.accessHardware))
    );  renderCloudSectionLinks();
  }

  // ---- Shared DataTable Renderer (sortable, resizable, single-line, hover popover) ----
  function toggleSort(sort, key) {
    if (sort.key === key) return { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' };
    return { key, dir: 'asc' };
  }

  function sortRows(rows, sort) {
    const dir = sort.dir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }

  function renderDataTable(hostEl, cfg) {
    if (!cfg.rows.length) {
      hostEl.innerHTML = '<div class="empty-state">No matching objects found.</div>';
      return;
    }
    const tableCls = [
      'data-table',
      cfg.density === 'compact' ? 'compact' : '',
      cfg.tableClass || '',
    ].filter(Boolean).join(' ');
    const colgroup = cfg.columns.map((c) => {
      const w = Math.max(cfg.colWidths[c.key] || c.width || 140, c.minWidth || 0);
      return '<col data-col="' + esc(c.key) + '" style="width:' + w + 'px' + (c.minWidth ? ';min-width:' + c.minWidth + 'px' : '') + '" />';
    }).join('');

    const thead = cfg.columns.map((c) => {
      const isSorted = cfg.sort.key === c.key;
      const ariaSort = isSorted ? (cfg.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
      const chev = isSorted ? (cfg.sort.dir === 'asc' ? '▲' : '▼') : '↕';
      return (
        '<th class="' + (c.num ? 'num' : '') + '" aria-sort="' + ariaSort + '" data-th="' + esc(c.key) + '">' +
          '<button type="button" class="th-btn" data-sort="' + esc(c.key) + '">' +
            '<span>' + esc(c.label) + '</span>' +
            '<span aria-hidden="true" style="opacity:' + (isSorted ? '1' : '0.4') + ';font-size:10px">' + chev + '</span>' +
          '</button>' +
          '<span class="col-resizer" data-resize="' + esc(c.key) + '" title="Drag to resize · Double-click to auto-fit"></span>' +
        '</th>'
      );
    }).join('');

    const tbody = cfg.rows.map((r, idx) => {
      const sel = cfg.selectedId && r.id === cfg.selectedId ? ' class="selected"' : '';
      const tds = cfg.columns.map((c) => {
        const html = c.render ? c.render(r) : esc(r[c.key] ?? '—');
        const cls = [
          c.num ? 'num' : '',
          c.mono ? 'mono' : '',
          c.cellClass || '',
          c.wrap ? 'fw-cell-wrap' : '',
        ].filter(Boolean).join(' ');
        const rawText = r[c.key] !== undefined && r[c.key] !== null ? String(r[c.key]) : '';
        const label = c.label ? ' data-label="' + esc(c.label) + '"' : '';
        return '<td class="' + cls + '"' + label + ' data-full="' + esc(rawText) + '">' + html + '</td>';
      }).join('');
      return '<tr data-row-idx="' + idx + '"' + sel + '>' + tds + '</tr>';
    }).join('');

    const minTableW = cfg.columns.reduce((sum, c) => sum + (cfg.colWidths[c.key] || c.width || 140), 0);
    hostEl.innerHTML =
      '<table class="' + tableCls + '" style="min-width:' + minTableW + 'px">' +
        '<colgroup>' + colgroup + '</colgroup>' +
        '<thead><tr>' + thead + '</tr></thead>' +
        '<tbody>' + tbody + '</tbody>' +
      '</table>';
    if (window.UniFiTailnetSsh) window.UniFiTailnetSsh.bindRoot(hostEl);

    // Sort clicks
    hostEl.querySelectorAll('[data-sort]').forEach((btn) => {
      btn.addEventListener('click', () => cfg.onSort(btn.getAttribute('data-sort')));
    });

    // Column resize (drag + double-click auto-fit)
    hostEl.querySelectorAll('[data-resize]').forEach((handle) => {
      const key = handle.getAttribute('data-resize');
      handle.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        const th = handle.parentElement;
        const startX = ev.clientX;
        const startW = th.getBoundingClientRect().width;
        const col = hostEl.querySelector('col[data-col="' + key + '"]');
        const onMove = (mEv) => {
          const colDef = cfg.columns.find((c) => c.key === key);
          const nw = Math.max((colDef && colDef.minWidth) || 70, Math.round(startW + (mEv.clientX - startX)));
          if (col) col.style.width = nw + 'px';
          if (cfg.onResize) cfg.onResize(key, nw);
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
      handle.addEventListener('dblclick', () => {
        const colDef = cfg.columns.find((c) => c.key === key);
        const defW = (colDef && colDef.width) || 140;
        const col = hostEl.querySelector('col[data-col="' + key + '"]');
        if (col) col.style.width = defW + 'px';
        if (cfg.onResize) cfg.onResize(key, defW);
      });
    });

    // Row click + truncated cell hover popover
    hostEl.querySelectorAll('tbody tr').forEach((tr) => {
      const idx = Number(tr.getAttribute('data-row-idx'));
      tr.addEventListener('click', (ev) => {
        // Firmware Update buttons own the click — do not rebuild the row (focus loss).
        if (ev.target && ev.target.closest && ev.target.closest('.firmware-update-btn, [data-fw-action]')) {
          return;
        }
        if (cfg.onRowClick) cfg.onRowClick(cfg.rows[idx]);
      });
    });
    hostEl.querySelectorAll('tbody td').forEach((td) => {
      td.addEventListener('mouseenter', (ev) => {
        if (td.scrollWidth > td.clientWidth + 1) {
          const full = td.getAttribute('data-full') || td.textContent || '';
          const clipped = full.length > 260 ? full.slice(0, 260) : full;
          showPopover(ev, clipped + ' … Click for full details');
        }
      });
      td.addEventListener('mousemove', movePopover);
      td.addEventListener('mouseleave', hidePopover);
    });
  }

  // ---- Hover Popover ----
  const popEl = $('cell-popover');
  function showPopover(ev, text) {
    if (!popEl) return;
    popEl.textContent = text;
    popEl.hidden = false;
    movePopover(ev);
  }
  function movePopover(ev) {
    if (!popEl || popEl.hidden) return;
    const x = Math.min(window.innerWidth - 420, ev.clientX + 14);
    const y = Math.min(window.innerHeight - 90, ev.clientY + 14);
    popEl.style.left = Math.max(8, x) + 'px';
    popEl.style.top = Math.max(8, y) + 'px';
  }
  function hidePopover() {
    if (popEl) popEl.hidden = true;
  }

  // ---- Click-Anywhere Drill-Down Modal ----
  // Background scroll lock: body overflow alone fails on iOS Safari, so we pin
  // the document with position:fixed and restore the exact scrollY on close.
  // Track last unlocked page Y on scroll + pointerdown so we can restore even
  // when focus / automation scrolls the opener into view before openModal runs.
  const scrollLock = {
    depth: 0,
    y: 0,
    lastUnlockedY: 0,
    pendingY: null,
    pendingAt: 0,
    bodyPad: '',
    htmlOverflow: '',
    bodyOverflow: '',
    bodyPosition: '',
    bodyTop: '',
    bodyLeft: '',
    bodyRight: '',
    bodyWidth: ''
  };

  function readScrollY() {
    return window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
  }

  function rememberUnlockedScrollY() {
    if (scrollLock.depth > 0) return;
    scrollLock.lastUnlockedY = readScrollY();
  }

  function rememberPointerScrollY() {
    if (scrollLock.depth > 0) return;
    const y = readScrollY();
    scrollLock.pendingY = y;
    scrollLock.pendingAt = Date.now();
    scrollLock.lastUnlockedY = y;
  }

  window.addEventListener('scroll', rememberUnlockedScrollY, { passive: true, capture: true });
  document.addEventListener('pointerdown', rememberPointerScrollY, true);
  document.addEventListener('touchstart', rememberPointerScrollY, { capture: true, passive: true });
  document.addEventListener('mousedown', rememberPointerScrollY, true);

  function scrollbarGutter() {
    return Math.max(0, window.innerWidth - document.documentElement.clientWidth);
  }

  function isScrollableTarget(el) {
    let node = el;
    while (node && node !== document.body && node !== document.documentElement) {
      if (node.nodeType === 1) {
        const style = window.getComputedStyle(node);
        const oy = style.overflowY;
        if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && node.scrollHeight > node.clientHeight + 1) {
          return true;
        }
      }
      node = node.parentElement;
    }
    return false;
  }

  function onLockTouchMove(ev) {
    if (scrollLock.depth <= 0) return;
    if (ev.touches && ev.touches.length > 1) return;
    if (isScrollableTarget(ev.target)) return;
    ev.preventDefault();
  }

  function onLockWheel(ev) {
    if (scrollLock.depth <= 0) return;
    if (isScrollableTarget(ev.target)) return;
    ev.preventDefault();
  }

  function onLockKey(ev) {
    if (scrollLock.depth <= 0) return;
    const keys = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar'];
    if (keys.indexOf(ev.key) < 0) return;
    const tag = (ev.target && ev.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable)) return;
    if (isScrollableTarget(ev.target)) return;
    ev.preventDefault();
  }

  function resolveLockScrollY(explicitY) {
    const pendingFresh = scrollLock.pendingY != null && (Date.now() - scrollLock.pendingAt) < 1500;
    const pending = pendingFresh ? scrollLock.pendingY : null;
    const current = readScrollY();
    const hinted = Number.isFinite(explicitY) && explicitY >= 0 ? explicitY : current;
    // Prefer the last real page Y when focus/automation already scrolled the
    // opener into view (current/hinted collapse to ~0 while lastUnlockedY holds).
    const candidates = [hinted, current];
    if (pending != null) candidates.push(pending);
    if (scrollLock.lastUnlockedY > 0) candidates.push(scrollLock.lastUnlockedY);
    return Math.max.apply(null, candidates);
  }

  function lockBackgroundScroll(explicitY) {
    if (scrollLock.depth === 0) {
      scrollLock.y = resolveLockScrollY(explicitY);
      scrollLock.pendingY = null;
      const body = document.body;
      const html = document.documentElement;
      scrollLock.htmlOverflow = html.style.overflow;
      scrollLock.bodyOverflow = body.style.overflow;
      scrollLock.bodyPosition = body.style.position;
      scrollLock.bodyTop = body.style.top;
      scrollLock.bodyLeft = body.style.left;
      scrollLock.bodyRight = body.style.right;
      scrollLock.bodyWidth = body.style.width;
      scrollLock.bodyPad = body.style.paddingRight;
      const gutter = scrollbarGutter();
      html.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
      body.style.position = 'fixed';
      body.style.top = '-' + scrollLock.y + 'px';
      body.style.left = '0';
      body.style.right = '0';
      body.style.width = '100%';
      if (gutter > 0) body.style.paddingRight = gutter + 'px';
      document.addEventListener('touchmove', onLockTouchMove, { passive: false });
      document.addEventListener('wheel', onLockWheel, { passive: false });
      document.addEventListener('keydown', onLockKey, true);
      body.classList.add('modal-scroll-locked');
      html.classList.add('modal-scroll-locked');
    }
    scrollLock.depth += 1;
  }

  function applyRestoredScrollY(y) {
    const html = document.documentElement;
    const body = document.body;
    html.scrollTop = y;
    body.scrollTop = y;
    window.scrollTo(0, y);
  }

  function unlockBackgroundScroll() {
    if (scrollLock.depth <= 0) return;
    scrollLock.depth -= 1;
    if (scrollLock.depth > 0) return;
    const body = document.body;
    const html = document.documentElement;
    document.removeEventListener('touchmove', onLockTouchMove);
    document.removeEventListener('wheel', onLockWheel);
    document.removeEventListener('keydown', onLockKey, true);
    body.classList.remove('modal-scroll-locked');
    html.classList.remove('modal-scroll-locked');
    html.style.overflow = scrollLock.htmlOverflow;
    body.style.overflow = scrollLock.bodyOverflow;
    body.style.position = scrollLock.bodyPosition;
    body.style.top = scrollLock.bodyTop;
    body.style.left = scrollLock.bodyLeft;
    body.style.right = scrollLock.bodyRight;
    body.style.width = scrollLock.bodyWidth;
    body.style.paddingRight = scrollLock.bodyPad;
    const y = scrollLock.y;
    // Force reflow so scroll height returns before we restore Y (position:fixed
    // collapses the scrollport on some engines, including headless Chrome).
    void body.offsetHeight;
    applyRestoredScrollY(y);
    window.requestAnimationFrame(() => {
      applyRestoredScrollY(y);
    });
    return y;
  }

  function openModal(opts) {
    const wasOpen = !!state.modal.open;
    state.modal.open = true;
    if (!wasOpen) state.modal.opener = document.activeElement;
    state.modal.title = opts.title;
    state.modal.context = opts.context || 'All Sites';
    state.modal.agentsModal = !!opts.agentsModal;
    state.modal.columns = opts.columns;
    state.modal.rows = opts.rows;
    state.modal.search = '';
    state.modal.status = opts.initialStatus || 'all';
    state.modal.site = 'all';
    state.modal.sort = opts.initialSort || { key: opts.columns[0].key, dir: 'asc' };
    state.modal.colWidths = {};
    state.modal.tableClass = opts.tableClass || '';
    const initSorted = sortRows(opts.rows, state.modal.sort);
    state.modal.selectedId = initSorted.length ? initSorted[0].id : null;

    $('modal-search').value = '';
    buildModalSiteCombo();
    syncModalControls();
    renderModalTable();
    $('drilldown-modal').hidden = false;
    // Resolve Y inside lockBackgroundScroll so pointerdown pendingY wins over
    // any focus-driven scroll that happened between mousedown and click.
    if (!wasOpen) lockBackgroundScroll();
    if (vuEngine) vuEngine.setModalOpen(true);
    // Avoid popping the virtual keyboard on narrow viewports.
    if (window.matchMedia && window.matchMedia('(min-width: 821px)').matches) {
      $('modal-search').focus({ preventScroll: true });
    } else {
      $('modal-close-btn').focus({ preventScroll: true });
    }
  }

  function closeModal() {
    if (!state.modal.open) return;
    state.modal.open = false;
    $('drilldown-modal').hidden = true;
    closeModalSiteCombo(false);
    hidePopover();
    const restoredY = unlockBackgroundScroll();
    if (vuEngine) {
      vuEngine.setModalOpen(false);
      vuEngine.ensureLoop();
    }
    const opener = state.modal.opener;
    state.modal.opener = null;
    if (opener && typeof opener.focus === 'function' && document.contains(opener)) {
      try { opener.focus({ preventScroll: true }); } catch (e) {
        try { opener.focus(); } catch (e2) {}
      }
    }
    // Re-assert scroll after focus — some engines still nudge the viewport.
    if (typeof restoredY === 'number') {
      applyRestoredScrollY(restoredY);
      window.requestAnimationFrame(() => applyRestoredScrollY(restoredY));
    }
  }

  function modalSiteOptions() {
    const sites = Array.from(new Set(state.modal.rows.map((r) => r.site).filter(Boolean))).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    return ['all', ...sites];
  }

  function renderModalSiteOptions(query) {
    const q = String(query || '').trim().toLowerCase();
    const list = $('modal-site-options');
    const items = modalSiteOptions().filter((s) => s === 'all' ? (!q || 'all sites'.includes(q)) : s.toLowerCase().includes(q));
    if (!items.length) {
      list.innerHTML = '<div class="combo-empty">No sites match "' + esc(query) + '"</div>';
      return;
    }
    list.innerHTML = items.map((s) => (
      '<button type="button" class="combo-item' + (state.modal.site === s ? ' active' : '') + '" role="option" aria-selected="' + (state.modal.site === s) + '" data-site-opt="' + esc(s) + '">' +
        esc(s === 'all' ? 'All Sites' : s) +
      '</button>'
    )).join('');
    list.querySelectorAll('[data-site-opt]').forEach((btn) => {
      btn.addEventListener('click', () => chooseModalSite(btn.getAttribute('data-site-opt')));
    });
  }

  function chooseModalSite(site) {
    state.modal.site = site || 'all';
    $('modal-site-label').textContent = state.modal.site === 'all' ? 'All Sites' : state.modal.site;
    closeModalSiteCombo(true);
    renderModalTable();
  }

  function openModalSiteCombo() {
    const menu = $('modal-site-menu');
    const search = $('modal-site-search');
    menu.hidden = false;
    $('modal-site-btn').setAttribute('aria-expanded', 'true');
    search.value = '';
    renderModalSiteOptions('');
    search.focus();
  }

  function closeModalSiteCombo(refocus) {
    const menu = $('modal-site-menu');
    if (menu.hidden) return;
    menu.hidden = true;
    $('modal-site-btn').setAttribute('aria-expanded', 'false');
    if (refocus) $('modal-site-btn').focus();
  }

  function buildModalSiteCombo() {
    $('modal-site-label').textContent = state.modal.site === 'all' ? 'All Sites' : state.modal.site;
    $('modal-site-menu').hidden = true;
    $('modal-site-btn').setAttribute('aria-expanded', 'false');
    $('modal-site-search').value = '';
    renderModalSiteOptions('');
  }

  function syncModalControls() {
    $('modal-title').textContent = state.modal.title;
    $('modal-context').textContent = state.modal.context;
    $('modal-status-filter').querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-status') === state.modal.status);
    });
    $('modal-density').querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-density') === state.modal.density);
    });
  }

  function renderModalTable() {
    const wrap = $('modal-table-wrap');
    const savedScroll = wrap ? wrap.scrollTop : 0;
    const q = state.modal.search.trim().toLowerCase();
    const filtered = state.modal.rows.filter((r) => {
      if (state.modal.status !== 'all' && r.sev !== state.modal.status) return false;
      if (state.modal.site !== 'all' && r.site !== state.modal.site) return false;
      if (!q) return true;
      return Object.values(r).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q));
    });

    const sorted = sortRows(filtered, state.modal.sort);
    $('modal-count').textContent = sorted.length + ' of ' + state.modal.rows.length;
    $('modal-foot-count').textContent = 'Showing ' + sorted.length + ' of ' + state.modal.rows.length + ' objects';

    renderDataTable(wrap, {
      columns: state.modal.columns,
      rows: sorted,
      sort: state.modal.sort,
      colWidths: state.modal.colWidths,
      density: state.modal.density,
      tableClass: state.modal.tableClass || '',
      selectedId: state.modal.selectedId,
      onSort: (key) => {
        state.modal.sort = toggleSort(state.modal.sort, key);
        renderModalTable();
      },
      onResize: (key, w) => { state.modal.colWidths[key] = w; },
      onRowClick: (row) => {
        state.modal.selectedId = row.id;
        renderModalTable();
      }
    });

    if (wrap) wrap.scrollTop = savedScroll;

    const selected = sorted.find((r) => r.id === state.modal.selectedId) || null;
    renderModalDetail(selected);
  }

  function renderModalDetail(row) {
    const el = $('modal-detail');
    if (!row) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const skip = new Set(['id', 'hostId', 'sev', 'isOnline', 'hasUpdate', 'apps', 'addresses', 'nodeId', 'online', 'os', 'raw']);
    const entries = Object.entries(row).filter(([k, v]) => !skip.has(k) && v !== '' && v !== null && v !== undefined);
    const fwBtn = (row.hasUpdate && window.UniFiFirmwareUpdates)
      ? window.UniFiFirmwareUpdates.renderDeviceUpdateButton(row)
      : '';
    const sshIp = !!(window.UniFiTailnetSsh && row.ip && (row.nodeId || row.kind === 'tailnet' || String(row.id || '').startsWith('tn:') || String(row.id || '').startsWith('peer:')));
    el.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid var(--border-subtle);padding-bottom:8px">' +
        '<strong style="font-size:14px">' + esc(row.name || 'Details') + '</strong>' +
        statusMeta(row.sev || 'idle', row.status || '—') +
      '</div>' +
      (fwBtn ? '<div class="firmware-detail-action">' + fwBtn + '</div>' : '') +
      '<div class="detail-kv">' +
        entries.map(([k, v]) => {
          let valHtml;
          if (k === 'ip' && sshIp) {
            valHtml = window.UniFiTailnetSsh.renderIpControl({
              nodeId: row.nodeId || String(row.id || '').replace(/^(tn:|peer:)/, ''),
              ip: row.ip,
              addresses: row.addresses,
              os: row.os || row.model,
              online: row.online !== false && String(row.status || '').toLowerCase() !== 'offline',
            });
          } else {
            valHtml = esc(String((k === 'startupTime' || k === 'adoptionTime') ? fmtDateTimeET(v) : humanizeValue(v)));
          }
          return (
            '<span class="detail-k">' + esc(detailLabel(k)) + '</span>' +
            '<span class="detail-v">' + valHtml + '</span>'
          );
        }).join('') +
      '</div>' +
      cloudLinksForRowHtml(row);
    if (window.UniFiTailnetSsh) window.UniFiTailnetSsh.bindRoot(el);
  }

  // Deep links for the inspected object's site/host: only the apps that host runs.
  function cloudLinksForRowHtml(row) {
    const m = state.model;
    const links = [];
    const idStr = String(row.id || '');
    const isProtectRow = /^(cam|siren|sensor|chime|smprot):/.test(idStr);
    if (isProtectRow) {
      const ph = m.protectHost;
      links.push(cloudLinkHtml(cloudUrl('protect', ph && ph.id, ph && ph.hostType), 'Open Protect in UniFi', '', 'Open ' + (m.protectSiteName || 'Protect') + ' in UniFi Protect'));
    } else if (row.hostId) {
      const host = (m.hosts || []).find((h) => h.id === row.hostId) || null;
      const hostSites = m.sites.filter((s) => s.hostId === row.hostId);
      const isSiteRow = hostSites.some((s) => s.id === row.id);
      const apps = isSiteRow ? row.cloudApps : cloudAppsForHost(host, hostSites.length > 0);
      const hostType = (host && host.hostType) || row.hostType || 'console';
      if (apps.includes('network')) {
        if (isSiteRow || hostSites.length <= 1) {
          const slug = isSiteRow ? row.siteSlug : (hostSites[0] && hostSites[0].siteSlug);
          links.push(cloudLinkHtml(cloudUrl('network', row.hostId, hostType, slug), 'Open Network in UniFi'));
        } else {
          hostSites.forEach((s) => links.push(cloudLinkHtml(cloudUrl('network', row.hostId, hostType, s.siteSlug), 'Open Network in UniFi · ' + s.name)));
        }
      }
      if (apps.includes('protect')) links.push(cloudLinkHtml(cloudUrl('protect', row.hostId, hostType), 'Open Protect in UniFi'));
      if (apps.includes('access')) links.push(cloudLinkHtml(cloudUrl('access', row.hostId, hostType), 'Open Access in UniFi'));
    }
    if (!links.length) return '';
    return '<div class="cloud-links detail-cloud-links" aria-label="Open in UniFi cloud">' + links.join('') + '</div>';
  }

  function openDevicesModal(title, context, rows, initialStatus) {
    openModal({
      title,
      context,
      rows,
      initialStatus: initialStatus || 'all',
      columns: [
        { key: 'name', label: 'Device', width: 165, wrap: true, cellClass: 'fw-list-name' },
        { key: 'status', label: 'Status', width: 135, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'site', label: 'Site', width: 145, wrap: true, cellClass: 'fw-list-site' },
        { key: 'model', label: 'Model', width: 120, mono: true, wrap: true, cellClass: 'fw-list-model' },
        { key: 'ip', label: 'IP Address', width: 140, minWidth: 132, mono: true },
        { key: 'version', label: 'Firmware', width: 115, mono: true },
        {
          key: 'hasUpdate',
          label: 'Action',
          width: 100,
          cellClass: 'fw-list-action',
          render: (r) => (window.UniFiFirmwareUpdates ? window.UniFiFirmwareUpdates.renderDeviceUpdateButton(r) : '')
        }
      ],
      tableClass: 'firmware-device-table'
    });
  }

  function openSitesModal(title, context, focusHostId) {
    const rows = focusHostId ? state.model.sites.filter((s) => s.hostId === focusHostId) : state.model.sites;
    openModal({
      title,
      context,
      rows,
      columns: [
        { key: 'name', label: 'Site', width: 210 },
        { key: 'status', label: 'Status', width: 130, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'hardware', label: 'Console', width: 135, mono: true },
        { key: 'isp', label: 'Primary ISP', width: 200 },
        { key: 'wanUptime', label: 'WAN Up', width: 90, num: true, render: (r) => r.wanUptime !== null ? fmtPct(r.wanUptime) : '—' },
        { key: 'totalDevice', label: 'Devices', width: 85, num: true, render: (r) => r.onlineDevice + '/' + r.totalDevice },
        { key: 'clients', label: 'Clients', width: 80, num: true }
      ]
    });
  }

  function openProtectModal(title, context, rows) {
    openModal({
      title,
      context,
      rows,
      columns: [
        { key: 'name', label: 'Object', width: 195 },
        { key: 'status', label: 'Status', width: 160, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'kind', label: 'Type', width: 115 },
        { key: 'model', label: 'Model', width: 155, mono: true },
        { key: 'site', label: 'Site', width: 145 },
        { key: 'version', label: 'Firmware / Info', width: 150, mono: true }
      ]
    });
  }

  function openRuntimeModal() {
    const rt = (state.raw && state.raw.runtime) || {};
    const rows = [
      { id: 'rt-lang', site: 'Runtime', name: 'Server Runtime', value: (rt.language || 'Blood') + ' v' + (rt.version || '0.0.25'), status: 'Native ELF', sev: 'ok', detail: 'Compiled native HTTP/1.1 server with linear-typed TCP sockets' },
      { id: 'rt-bin', site: 'Runtime', name: 'Compiled Binary Size', value: fmtBytes(rt.binaryBytes) + ' (' + (rt.binaryBytes || 0) + ' B)', status: 'Stripped', sev: 'ok', detail: 'Single native x86_64 release executable' },
      { id: 'rt-poll', site: 'Runtime', name: 'Live API Poll Latency', value: (rt.pollMs || 0) + ' ms', status: 'Cached (' + (rt.cacheAgeSec || 0) + 's old)', sev: 'ok', detail: 'Outbound HTTPS via curl over std.sys.Process' },
      { id: 'rt-sm', site: 'Feeds', name: 'UniFi Site Manager Feed', value: state.model.sites.length + ' sites · ' + state.model.devices.length + ' devices', status: rt.siteManagerOk ? 'Connected' : 'Error', sev: rt.siteManagerOk ? 'ok' : 'crit', detail: 'api.ui.com/v1 hosts, sites, devices' },
      { id: 'rt-pr', site: 'Feeds', name: 'UniFi Protect Feed', value: (state.model.protectCameras.length + state.model.protectSecurity.length) + ' objects', status: rt.protectOk ? 'Connected' : (rt.protectConfigured ? 'Error' : 'Not configured'), sev: rt.protectOk ? 'ok' : 'warn', detail: 'Protect Integration API v1' },
      { id: 'rt-ac', site: 'Feeds', name: 'UniFi Access Feed', value: state.model.accessHardware.length + ' hubs/readers', status: rt.accessOk ? 'Connected' : 'Hardware via SM', sev: rt.accessOk ? 'ok' : 'warn', detail: (state.model.accessMeta && state.model.accessMeta.note) || '' },
      { id: 'rt-ro', site: 'Security', name: 'Read-Only Guard', value: 'GET / HEAD only (405 on writes)', status: 'Enforced', sev: 'ok', detail: 'PID ' + (rt.pid || '—') + ' · ' + (rt.requests || 0) + ' requests served' }
    ];
    openModal({
      title: 'Blood Server Runtime & Feed Telemetry',
      context: 'Native Blood HTTP/1.1 Engine',
      rows,
      columns: [
        { key: 'name', label: 'Metric', width: 210 },
        { key: 'status', label: 'State', width: 155, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'value', label: 'Value', width: 220, mono: true },
        { key: 'detail', label: 'Notes', width: 320 }
      ]
    });
  }

  function applyView() {
    const devices = state.view === 'devices';
    const viewDevices = $('view-devices');
    const viewAgents = $('view-agents');
    const viewActivity = $('view-activity');
    if (viewDevices) viewDevices.hidden = !devices;
    if (viewAgents) viewAgents.hidden = state.view !== 'agents';
    if (viewActivity) viewActivity.hidden = state.view !== 'activity';
    const scopeSwitch = $('scope-switch');
    if (scopeSwitch) scopeSwitch.hidden = !devices;
    const tabs = $('view-switch');
    if (tabs) {
      tabs.querySelectorAll('[data-view]').forEach((b) => {
        const act = b.getAttribute('data-view') === state.view;
        b.classList.toggle('active', act);
        b.setAttribute('aria-selected', String(act));
        b.removeAttribute('aria-pressed');
      });
    }
    if (devices) applyScope();
    if (state.view === 'agents' && typeof renderAgents === 'function') renderAgents();
    if (state.view === 'activity' && typeof renderActivity === 'function') renderActivity();
    if (devices && typeof startTopologyMotion === 'function') startTopologyMotion();
    updateRobbiePageSub();
  }

  function applyScope() {
    $('section-sites').hidden = state.scope === 'protect';
    $('section-protect').hidden = state.scope === 'sites';
    $('scope-switch').querySelectorAll('.seg-btn').forEach((b) => {
      const act = b.getAttribute('data-scope') === state.scope;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
  }

  async function loadOverview(force) {
    const btn = $('refresh-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Polling…'; }
    try {
      const resp = await fetch('/api/overview' + (force ? '?refresh=1' : ''), { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const demoHeader = resp.headers.get('X-Demo-Mode');
      state.raw = await resp.json();
      if (demoHeader === '1' || demoHeader === 'true') {
        state.raw.runtime = state.raw.runtime || {};
        state.raw.runtime.demoMode = true;
      }
      normalizeData(state.raw);
      renderHeader();
      if (window.UniFiFirmwareUpdates) {
        const rt = state.raw.runtime || {};
        const fwReady = !!rt.demoMode || rt.firmwareConfigured !== false;
        if (fwReady) {
          window.UniFiFirmwareUpdates.refreshSession().catch(() => {});
        }
        if (rt.canStartFirmwareUpdates) {
          window.UniFiFirmwareUpdates.applyReadOnlyHeader(true);
        }
      }
      renderGauges();
      renderSites();
      renderProtectAndAccess();
      state.homelab.topology = null;
      state.homelab.tailnet = null;
      state.homelab.traffic = null;
      state.homelab.agents = null;
      state.homelab.activity = null;
      if (typeof ingestHomelabFromOverview === 'function') ingestHomelabFromOverview(state.raw);
      if (typeof loadHomelabFeeds === 'function') await loadHomelabFeeds(force);
      if (typeof renderHomelab === 'function') renderHomelab();
      applyView();
    } catch (err) {
      $('updated-text').textContent = 'Poll failed: ' + err.message;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Refresh'; }
    }
  }

  // ---- Wire Static Controls ----
  $('scope-switch').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.scope = b.getAttribute('data-scope');
      applyScope();
    });
  });

  $('site-view-switch').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.siteView = b.getAttribute('data-view');
      $('site-view-switch').querySelectorAll('.seg-btn').forEach((x) => {
        const act = x.getAttribute('data-view') === state.siteView;
        x.classList.toggle('active', act);
        x.setAttribute('aria-pressed', String(act));
      });
      renderSites();
    });
  });

  $('site-filter-input').addEventListener('input', (ev) => {
    state.siteFilter = ev.target.value;
    renderSites();
  });

  $('refresh-btn').addEventListener('click', () => loadOverview(true));
  $('runtime-pill').addEventListener('click', openRuntimeModal);

  const viewSwitch = $('view-switch');
  if (viewSwitch) {
    viewSwitch.querySelectorAll('[data-view]').forEach((b) => {
      b.addEventListener('click', () => {
        state.view = b.getAttribute('data-view') || 'devices';
        applyView();
      });
    });
    viewSwitch.addEventListener('keydown', (ev) => {
      const tabs = Array.from(viewSwitch.querySelectorAll('[data-view]'));
      const idx = tabs.indexOf(document.activeElement);
      if (idx < 0) return;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const next = ev.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
        tabs[next].focus();
        tabs[next].click();
      }
    });
  }

  const demoToggle = $('demo-toggle');
  if (demoToggle) {
    demoToggle.addEventListener('click', () => {
      const turningOn = !isDemoMode();
      try {
        if (turningOn) {
          document.cookie = 'unifi_console_demo=1; path=/; SameSite=Lax';
        } else {
          document.cookie = 'unifi_console_demo=; path=/; Max-Age=0; SameSite=Lax';
        }
      } catch (e) {}
      try {
        const url = new URL(location.href);
        if (turningOn) url.searchParams.set('demo', '1');
        else url.searchParams.delete('demo');
        location.assign(url.pathname + url.search + url.hash);
      } catch (e) {
        location.reload();
      }
    });
  }

  const deviceSearch = $('device-search-input');
  if (deviceSearch) {
    deviceSearch.addEventListener('input', (ev) => {
      state.deviceSearch = ev.target.value;
      if (typeof renderDeviceCards === 'function') renderDeviceCards();
    });
  }

  const agentsViewSwitch = $('agents-view-switch');
  if (agentsViewSwitch) {
    agentsViewSwitch.querySelectorAll('[data-agents-view]').forEach((b) => {
      b.addEventListener('click', () => {
        state.agentsView = b.getAttribute('data-agents-view') || 'list';
        agentsViewSwitch.querySelectorAll('[data-agents-view]').forEach((x) => {
          const act = x.getAttribute('data-agents-view') === state.agentsView;
          x.classList.toggle('active', act);
          x.setAttribute('aria-pressed', String(act));
        });
        if (typeof renderAgents === 'function') renderAgents();
      });
    });
  }
  $('quick-find-btn').addEventListener('click', () =>
    openDevicesModal('Quick Inspect — All Fleet Devices', 'All Sites', state.model.devices)
  );

  // Modal controls
  $('modal-close-btn').addEventListener('click', closeModal);
  $('drilldown-modal').addEventListener('click', (ev) => {
    if (ev.target === $('drilldown-modal')) closeModal();
  });
  $('modal-search').addEventListener('input', (ev) => {
    state.modal.search = ev.target.value;
    renderModalTable();
  });
  $('modal-status-filter').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.modal.status = b.getAttribute('data-status');
      syncModalControls();
      renderModalTable();
    });
  });
  $('modal-density').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.modal.density = b.getAttribute('data-density');
      syncModalControls();
      renderModalTable();
    });
  });
  $('modal-reset-cols').addEventListener('click', () => {
    state.modal.colWidths = {};
    renderModalTable();
  });
  $('modal-site-btn').addEventListener('click', () => {
    if ($('modal-site-menu').hidden) openModalSiteCombo();
    else closeModalSiteCombo(false);
  });
  $('modal-site-btn').addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); openModalSiteCombo(); }
  });
  $('modal-site-search').addEventListener('input', (ev) => renderModalSiteOptions(ev.target.value));
  $('modal-site-menu').addEventListener('keydown', (ev) => {
    const opts = Array.from($('modal-site-options').querySelectorAll('[data-site-opt]'));
    const idx = opts.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (opts.length) opts[idx < 0 ? 0 : Math.min(idx + 1, opts.length - 1)].focus();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (idx <= 0) $('modal-site-search').focus();
      else opts[idx - 1].focus();
    } else if (ev.key === 'Enter' && ev.target === $('modal-site-search')) {
      ev.preventDefault();
      if (opts.length) opts[0].click();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeModalSiteCombo(true);
    }
  });
  document.addEventListener('click', (ev) => {
    if (!$('modal-site-combo').contains(ev.target)) closeModalSiteCombo(false);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (ev) => {
    // Firmware dialog stacks above the drilldown — let it own Escape first.
    const fwModal = $('firmware-update-modal');
    if (ev.key === 'Escape' && fwModal && !fwModal.hidden) {
      return;
    }
    if (ev.key === 'Escape' && state.modal.open && !$('modal-site-menu').hidden) {
      ev.preventDefault();
      closeModalSiteCombo(true);
      return;
    }
    if (ev.key === 'Escape' && state.modal.open) {
      ev.preventDefault();
      closeModal();
      return;
    }
    if ((ev.key === '/' || ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k')) && !state.modal.open) {
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') {
        ev.preventDefault();
        openDevicesModal('Quick Inspect — All Fleet Devices', 'All Sites', state.model.devices);
      }
    }
  });

  // ---- Skin switcher: UniFi | HiFi | Robbie (localStorage 'unifi_console_skin') ----
  function currentSkin() {
    return activeSkin();
  }

  function syncSkinSwitch() {
    const skin = currentSkin();
    const sw = $('skin-switch');
    if (!sw) return;
    sw.querySelectorAll('[data-skin-choice]').forEach((b) => {
      const id = b.getAttribute('data-skin-choice');
      b.setAttribute('aria-pressed', String(id === skin));
      if (id === 'robbie') b.textContent = Skins.ROBBIE_LABEL;
    });
    syncRobbieChrome();
  }

  function syncRobbieChrome() {
    const robbie = Skins.isRobbie(currentSkin());
    const rail = $('robbie-rail');
    const head = $('robbie-page-head');
    const chips = $('robbie-status-chips');
    if (rail) {
      rail.hidden = !robbie;
      rail.setAttribute('aria-hidden', robbie ? 'false' : 'true');
    }
    if (head) {
      head.hidden = !robbie;
    }
    if (chips) {
      chips.hidden = !robbie;
      chips.setAttribute('aria-hidden', robbie ? 'false' : 'true');
    }
    const demoChip = $('robbie-chip-demo');
    if (demoChip) demoChip.hidden = !(robbie && isDemoMode());
    updateRobbiePageSub();
  }

  function updateRobbiePageSub() {
    const sub = $('robbie-page-sub');
    if (!sub || !Skins.isRobbie(currentSkin())) return;
    const m = state.model || {};
    const hosts = typeof allHostCards === 'function' ? allHostCards() : [];
    const online = hosts.filter((h) => h.connectionType !== 'offline').length;
    const total = hosts.length;
    const sites = (m.sites || []).length;
    if (state.view === 'agents') {
      sub.textContent = ($('agents-summary-sub') && $('agents-summary-sub').textContent) || 'Homelab agents';
      const title = $('robbie-page-title');
      if (title) title.textContent = 'Agents';
      return;
    }
    if (state.view === 'activity') {
      sub.textContent = ($('activity-summary-sub') && $('activity-summary-sub').textContent) || 'Recent events';
      const title = $('robbie-page-title');
      if (title) title.textContent = 'Activity';
      return;
    }
    const title = $('robbie-page-title');
    if (title) title.textContent = 'Connections';
    if (total) sub.textContent = online + ' of ' + total + ' hosts online · ' + sites + ' sites';
    else sub.textContent = sites + ' sites · ' + ((m.devices || []).length) + ' UniFi devices';
  }

  function setSkin(skin, persist) {
    const next = Skins.normalizeSkin(skin);
    document.documentElement.setAttribute('data-skin', next);
    if (persist) {
      try { localStorage.setItem('unifi_console_skin', next); } catch (e) {}
      try {
        const url = new URL(location.href);
        if (url.searchParams.has('skin')) {
          url.searchParams.delete('skin');
          history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
        }
      } catch (e) {}
    }
    syncSkinSwitch();
    if (Skins.isHifi(next)) {
      if (vuEngine) vuEngine.ensureLoop();
    } else if (vuEngine) {
      vuEngine.stopLoop();
    }
    if (window.UniFiHifiMusic && typeof window.UniFiHifiMusic.onSkin === 'function') {
      window.UniFiHifiMusic.onSkin(Skins.isHifi(next) ? 'hifi' : next);
    }
    // Re-render visible skin-specific chrome (VU vs radial, device card art).
    if (state.raw) {
      if (typeof renderGauges === 'function') renderGauges();
      if (typeof renderProtectAndAccess === 'function') renderProtectAndAccess();
      if (typeof renderDeviceCards === 'function') renderDeviceCards();
    }
  }

  const skinSwitch = $('skin-switch');
  if (skinSwitch) {
    skinSwitch.querySelectorAll('[data-skin-choice]').forEach((b) => {
      b.addEventListener('click', () => setSkin(b.getAttribute('data-skin-choice'), true));
    });
  }
  syncSkinSwitch();

  const robbieRail = $('robbie-rail');
  if (robbieRail) {
    robbieRail.querySelectorAll('[data-robbie-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jump = btn.getAttribute('data-robbie-jump');
        if (jump === 'agents') {
          state.view = 'agents';
          applyView();
          return;
        }
        if (jump === 'activity') {
          state.view = 'activity';
          applyView();
          return;
        }
        state.view = 'devices';
        applyView();
        const map = { gauges: 'section-gauges', topology: 'section-topology', hosts: 'section-hosts' };
        const el = $(map[jump] || jump);
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  function tickRobbieClock() {
    const el = $('robbie-chip-clock');
    if (!el || !Skins.isRobbie(currentSkin())) return;
    try {
      el.textContent = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      }).format(new Date());
    } catch (e) {
      el.textContent = new Date().toLocaleTimeString();
    }
  }
  setInterval(tickRobbieClock, 1000);
  tickRobbieClock();

  // ---- Homelab feeds: topology, tailnet, traffic, agents, activity, LM Studio ----
  const topoMotion = { raf: 0, packets: [], links: [], running: false };

  function stopTopologyMotion() {
    topoMotion.running = false;
    if (topoMotion.raf) cancelAnimationFrame(topoMotion.raf);
    topoMotion.raf = 0;
  }

  function startTopologyMotion() {
    stopTopologyMotion();
    if (state.view !== 'devices') return;
    if (prefersReducedMotion() || document.hidden) return;
    const svg = document.querySelector('#topology-map .topology-svg');
    if (!svg || !topoMotion.packets.length) return;
    const topoApi = window.UniFiTopology;
    topoMotion.running = true;
    let last = performance.now();
    const tick = (now) => {
      if (!topoMotion.running || document.hidden || state.view !== 'devices') {
        stopTopologyMotion();
        return;
      }
      const dt = Math.min(48, now - last) / 1000;
      last = now;
      topoMotion.packets.forEach((p) => {
        p.t = (p.t + p.speed * dt) % 1;
        const link = topoMotion.links[p.linkIdx];
        if (!link) return;
        const t = p.t;
        let x;
        let y;
        if (link.points && link.points.length >= 2 && topoApi && topoApi.pointAlongPolyline) {
          const pt = topoApi.pointAlongPolyline(link.points, t);
          x = pt.x;
          y = pt.y;
        } else if (link.mx != null && link.my != null) {
          const u = 1 - t;
          x = u * u * link.x1 + 2 * u * t * link.mx + t * t * link.x2;
          y = u * u * link.y1 + 2 * u * t * link.my + t * t * link.y2;
        } else {
          x = link.x1 + (link.x2 - link.x1) * t;
          y = link.y1 + (link.y2 - link.y1) * t;
        }
        p.el.setAttribute('cx', x.toFixed(1));
        p.el.setAttribute('cy', y.toFixed(1));
      });
      topoMotion.raf = requestAnimationFrame(tick);
    };
    topoMotion.raf = requestAnimationFrame(tick);
  }

  function enrichTopologyTailnetIps(graph) {
    if (!graph || !asArray(graph.nodes).length) return graph;
    const byId = new Map();
    asArray(state.homelab.tailnet && state.homelab.tailnet.devices).forEach((d) => {
      const id = String(d.id || d.name || '');
      if (id) byId.set(id, d);
      if (d.name) byId.set(String(d.name), d);
    });
    graph.nodes.forEach((n) => {
      if (!n || n.kind !== 'tailnet') return;
      if (n.id === 'tailnet-hub') return;
      const key = String(n.nodeId || n.id || '').replace(/^peer:/, '');
      const d = byId.get(key) || byId.get(String(n.name || ''));
      if (!d) return;
      const addresses = asArray(d.addresses).map(String).filter(Boolean);
      const ip = d.ipv4 || d.ip || addresses[0] || n.ip || '';
      n.nodeId = String(d.id || n.nodeId || key);
      n.ip = ip;
      n.ipv4 = ip;
      n.addresses = addresses.length ? addresses : asArray(n.addresses);
      n.os = d.os || d.osName || n.os || '';
      if (!n.raw) n.raw = d;
    });
    return graph;
  }

  function topologyGraph() {
    const raw = state.homelab.topology;
    if (raw && asArray(raw.nodes).length) return enrichTopologyTailnetIps(raw);
    return enrichTopologyTailnetIps(synthesizeTopology());
  }

  function asArray(v) {
    return Array.isArray(v) ? v : [];
  }

  function numOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function fmtRate(bps) {
    const n = Number(bps);
    if (!Number.isFinite(n) || n <= 0) return '0 B/s';
    if (n < 1024) return n.toFixed(0) + ' B/s';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB/s';
    return (n / (1024 * 1024)).toFixed(2) + ' MB/s';
  }

  function fmtUptime(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n < 0) return '—';
    const d = Math.floor(n / 86400);
    const h = Math.floor((n % 86400) / 3600);
    const m = Math.floor((n % 3600) / 60);
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    return m + 'm';
  }

  function seriesValues(series, keyA, keyB) {
    if (series && !Array.isArray(series) && typeof series === 'object') {
      const nested = series[keyA] || series[keyB] || series.values;
      if (nested) return seriesValues(nested, keyA, keyB);
    }
    const rows = asArray(series);
    return rows.map((p) => {
      if (typeof p === 'number') return p;
      if (!p || typeof p !== 'object') return 0;
      const v = p[keyA] ?? p[keyB] ?? p.value ?? p.v ?? p.y;
      return Number(v) || 0;
    });
  }

  async function fetchJson(path, opts) {
    try {
      const resp = await fetch(path, Object.assign({ credentials: 'same-origin' }, opts || {}));
      if (resp.status === 404 || resp.status === 405) {
        return { ok: false, status: resp.status, reason: path + ' is not available (' + resp.status + ')' };
      }
      if (!resp.ok) {
        let data = null;
        try { data = await resp.json(); } catch (_) { data = null; }
        return {
          ok: false,
          status: resp.status,
          data: data,
          reason: (data && data.error) || (path + ' returned HTTP ' + resp.status)
        };
      }
      const data = await resp.json();
      return { ok: true, status: resp.status, data, demoHeader: resp.headers.get('X-Demo-Mode') };
    } catch (err) {
      return { ok: false, status: 0, reason: path + ' could not be reached (' + (err && err.message ? err.message : 'network error') + ')' };
    }
  }

  function looksLikeOverview(data) {
    return Boolean(data && (data.hosts || data.sites || data.runtime) && !data.nodes && !data.devices && !data.items && !data.events && !data.models);
  }

  function pickEmbedded(overview, key) {
    if (!overview || typeof overview !== 'object') return null;
    if (overview[key] && typeof overview[key] === 'object') return overview[key];
    return null;
  }

  function ingestHomelabFromOverview(overview) {
    const h = state.homelab;
    const topo = pickEmbedded(overview, 'topology');
    if (topo && (topo.nodes || topo.links)) {
      h.topology = topo;
      h.topologyReason = '';
    }
    const tail = pickEmbedded(overview, 'tailnet');
    if (tail) {
      h.tailnet = tail;
      h.tailnetReason = tail.reason || '';
    }
    const traffic = pickEmbedded(overview, 'traffic');
    if (traffic) {
      h.traffic = traffic;
      h.trafficReason = '';
    }
    const agents = pickEmbedded(overview, 'agents');
    if (agents) {
      h.agents = agents;
      h.agentsReason = '';
    }
    const activity = pickEmbedded(overview, 'activity');
    if (activity) {
      h.activity = activity;
      h.activityReason = '';
    }
    const sources = overview && overview.sources;
    if (sources && typeof sources === 'object') {
      if (!h.topology && sources.topology && sources.topology.reason) h.topologyReason = sources.topology.reason;
      if (!h.tailnet && sources.tailnet && sources.tailnet.reason) h.tailnetReason = sources.tailnet.reason;
    }
  }

  async function loadHomelabFeeds() {
    const h = state.homelab;
    const jobs = [];

    if (!h.topology) {
      jobs.push(fetchJson('/api/topology').then((r) => {
        if (r.ok && r.data && (r.data.nodes || r.data.links || (r.data.topology && r.data.topology.nodes))) {
          h.topology = r.data.nodes ? r.data : r.data.topology;
          h.topologyReason = '';
        } else if (r.ok && looksLikeOverview(r.data) && r.data.topology) {
          h.topology = r.data.topology;
        } else {
          h.topologyReason = (r.data && r.data.reason) || r.reason || 'Topology feed unavailable';
        }
      }));
    }
    if (!h.tailnet) {
      jobs.push(fetchJson('/api/tailnet').then((r) => {
        if (r.ok && r.data && (Array.isArray(r.data.devices) || r.data.configured !== undefined || r.data.tailnet)) {
          h.tailnet = r.data.devices || r.data.configured !== undefined ? r.data : r.data.tailnet;
          h.tailnetReason = h.tailnet.reason || '';
        } else if (r.ok && looksLikeOverview(r.data) && r.data.tailnet) {
          h.tailnet = r.data.tailnet;
        } else {
          h.tailnetReason = (r.data && r.data.reason) || r.reason || 'Tailnet feed unavailable';
        }
      }));
    }
    if (!h.traffic) {
      jobs.push(fetchJson('/api/traffic').then((r) => {
        if (r.ok && r.data && (r.data.sites || r.data.devices || r.data.traffic)) {
          h.traffic = (r.data.sites || r.data.devices) ? r.data : r.data.traffic;
        } else if (r.ok && looksLikeOverview(r.data) && r.data.traffic) {
          h.traffic = r.data.traffic;
        } else {
          h.trafficReason = (r.data && r.data.reason) || r.reason || 'Traffic feed unavailable';
        }
      }));
    }
    if (!h.agents) {
      jobs.push(fetchJson('/api/agents').then((r) => {
        if (r.ok && r.data && (r.data.items || r.data.agents)) {
          h.agents = r.data.items ? r.data : { items: r.data.agents };
        } else if (r.ok && looksLikeOverview(r.data) && r.data.agents) {
          h.agents = r.data.agents;
        } else {
          h.agentsReason = (r.data && r.data.reason) || r.reason || 'Agents feed unavailable';
        }
      }));
    }
    if (!h.activity) {
      jobs.push(fetchJson('/api/activity').then((r) => {
        if (r.ok && r.data && (r.data.events || r.data.activity)) {
          h.activity = r.data.events ? r.data : r.data.activity;
        } else if (r.ok && looksLikeOverview(r.data) && r.data.activity) {
          h.activity = r.data.activity;
        } else {
          h.activityReason = (r.data && r.data.reason) || r.reason || 'Activity feed unavailable';
        }
      }));
    }
    jobs.push(fetchJson('/api/lmstudio/models').then((r) => {
      if (r.ok && r.data && (Array.isArray(r.data.models) || r.data.configured !== undefined)) {
        h.lmstudio = r.data;
        h.lmReason = r.data.reason || '';
      } else if (r.ok && looksLikeOverview(r.data)) {
        h.lmstudio = { configured: false, models: [], reason: 'LM Studio models endpoint returned overview data' };
        h.lmReason = h.lmstudio.reason;
      } else {
        h.lmstudio = { configured: false, models: [] };
        h.lmReason = (r.data && r.data.reason) || r.reason || 'LM Studio is not reachable';
      }
    }));

    await Promise.all(jobs);
  }

  function nodeOnline(n) {
    if (!n) return false;
    if (n.online === false || n.offline === true) return false;
    const st = String(n.status || n.state || '').toLowerCase();
    if (st === 'offline' || st === 'disconnected' || st === 'down') return false;
    return true;
  }

  function nodeSev(n) {
    if (!nodeOnline(n)) return 'crit';
    const st = String(n.status || '').toLowerCase();
    if (st === 'warn' || st === 'warning' || st === 'degraded' || st === 'unknown') return 'warn';
    return 'ok';
  }

  function metricValue(m) {
    if (m === null || m === undefined || m === '') return { value: null, reason: '' };
    if (typeof m === 'number') return { value: Number.isFinite(m) ? m : null, reason: '' };
    if (typeof m === 'object') {
      if (m.available === false) return { value: null, reason: m.reason || 'unavailable' };
      const v = numOrNull(m.value ?? m.pct ?? m.percent);
      return { value: v, reason: v === null ? (m.reason || '') : '' };
    }
    return { value: numOrNull(m), reason: '' };
  }

  function fmtBytesLong(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n < 1024) return n.toFixed(0) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function synthesizeTopology() {
    const sites = (state.model && state.model.sites) || [];
    const nodes = [{ id: 'wan-hub', name: 'Internet', kind: 'wan', status: 'online', online: true }];
    const links = [];
    sites.forEach((s) => {
      const offline = s.sev === 'crit';
      nodes.push({
        id: 'site:' + s.id,
        name: s.name,
        kind: 'site',
        status: offline ? 'offline' : 'online',
        online: !offline,
        hostId: s.hostId,
        site: s.name,
        sev: s.sev
      });
      links.push({
        id: 'wan:' + s.id,
        source: 'wan-hub',
        target: 'site:' + s.id,
        kind: 'wan',
        bytesPerSec: Math.max(8000, (s.clients || 1) * 12000),
        status: offline ? 'offline' : 'up'
      });
    });
    const tailDevs = asArray(state.homelab.tailnet && state.homelab.tailnet.devices);
    if (tailDevs.length) {
      nodes.push({ id: 'tailnet-hub', name: 'Tailnet', kind: 'tailnet', status: 'online', online: true });
      tailDevs.forEach((d, i) => {
        const id = 'peer:' + (d.id || d.name || i);
        const online = d.online !== false && String(d.connectionType || '').toLowerCase() !== 'offline';
        const addresses = asArray(d.addresses).map(String).filter(Boolean);
        const ip = d.ipv4 || d.ip || addresses[0] || '';
        nodes.push({
          id,
          name: d.name || d.hostname || 'Tailnet host',
          kind: 'tailnet',
          status: online ? 'online' : 'offline',
          online,
          site: 'Tailnet',
          nodeId: String(d.id || d.name || ('peer-' + i)),
          ip,
          ipv4: ip,
          addresses,
          os: d.os || d.osName || '',
          raw: d
        });
        links.push({
          id: 'tn:' + id,
          source: 'tailnet-hub',
          target: id,
          kind: 'tailnet',
          bytesPerSec: Number(d.bytesPerSec || 8000) || 8000,
          status: online ? 'up' : 'offline'
        });
      });
    }
    return { nodes, links, synthesized: true };
  }

  function isMobileTopology() {
    try { return window.matchMedia('(max-width: 640px)').matches; } catch (e) { return window.innerWidth <= 640; }
  }

  function layoutTopology(nodes) {
    const api = window.UniFiTopology;
    if (!api || !api.layoutTopology) {
      return { placed: {}, width: 1000, height: 420, mode: 'desktop', boxes: [], labeledIds: [], unlabeledIds: [] };
    }
    const host = $('topology-map');
    const panelWidth = host && host.clientWidth > 40 ? host.clientWidth : (window.innerWidth > 40 ? Math.min(1100, window.innerWidth - 48) : 1100);
    return api.layoutTopology(nodes, {
      mobile: isMobileTopology(),
      ensureSites: (state.model && state.model.sites) || [],
      showAllLabels: !!state.topoShowAllLabels,
      panelWidth: panelWidth
    });
  }

  function collapseGatewayHops(nodes, links) {
    // Prefer site↔WAN and peer↔tailnet. Drop gateway-only hops when a site exists.
    const gwToSite = {};
    links.forEach((l) => {
      const srcGw = String(l.source).indexOf('gw:') === 0;
      const dstGw = String(l.target).indexOf('gw:') === 0;
      const srcSite = String(l.source).indexOf('site:') === 0;
      const dstSite = String(l.target).indexOf('site:') === 0;
      if (srcGw && dstSite) gwToSite[l.source] = l.target;
      if (dstGw && srcSite) gwToSite[l.target] = l.source;
    });
    if (!Object.keys(gwToSite).length) return { nodes, links };
    const wan = nodes.find((n) => n.id === 'wan-hub' || n.kind === 'wan' || n.kind === 'internet');
    const wanId = wan ? wan.id : 'wan-hub';
    const keep = nodes.filter((n) => n.kind !== 'gateway');
    const remap = (id) => gwToSite[id] || id;
    const out = [];
    const seen = new Set();
    links.forEach((l) => {
      let source = remap(l.source);
      let target = remap(l.target);
      const kind = String(l.kind || '');
      if (kind.indexOf('tail') >= 0) {
        // Keep tailnet links as-is after remap (never invent site↔tailnet)
      } else if (kind.indexOf('wan') >= 0 || String(l.source).indexOf('gw:') === 0 || String(l.target).indexOf('gw:') === 0) {
        const siteEnd = String(source).indexOf('site:') === 0 ? source : (String(target).indexOf('site:') === 0 ? target : '');
        if (siteEnd) {
          source = wanId;
          target = siteEnd;
        }
      }
      if (!source || !target || source === target) return;
      const key = source + '>' + target + '>' + kind;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(Object.assign({}, l, { source, target }));
    });
    return { nodes: keep, links: out };
  }

  function renderTopology() {
    const host = $('topology-map');
    const sub = $('topology-summary-sub');
    if (!host) return;
    stopTopologyMotion();
    topoMotion.packets = [];
    topoMotion.links = [];

    let graph = topologyGraph();
    if ((!graph || !asArray(graph.nodes).length) && (state.model.sites || []).length) {
      graph = synthesizeTopology();
    }
    if (!graph || !asArray(graph.nodes).length) {
      host.removeAttribute('role');
      host.innerHTML = '<div class="panel-empty"><strong>Topology unavailable</strong>' +
        esc(state.homelab.topologyReason || 'No topology nodes were returned. Site Manager fleet data is also empty.') +
        '</div>';
      if (sub) sub.textContent = 'No map data';
      return;
    }

    let nodes = asArray(graph.nodes).map((n, i) => {
      const id = String(n.id || n.name || ('node-' + i));
      const kind = String(n.kind || n.type || 'site').toLowerCase();
      let name = n.name || n.label || n.id || 'Node';
      // Fixed hub labels — never show masked clinic/site names on WAN/Tailnet hubs.
      if (id === 'wan-hub' || kind === 'wan' || kind === 'internet') name = 'Internet';
      else if (id === 'tailnet-hub') name = 'Tailnet';
      return {
        id,
        name,
        kind,
        status: n.status || (nodeOnline(n) ? 'online' : 'offline'),
        online: nodeOnline(n),
        hostId: n.hostId || n.siteId || '',
        site: n.site || n.label || n.name,
        raw: n,
        sev: n.sev
      };
    });
    // Merge Site Manager sites that are truly missing — match by site:id, bare id, or hostId
    // so masked siteIds that already appear in the graph are not drawn twice.
    // Also stamp Site Manager severity onto existing graph site nodes so problem labels
    // stay named even when the topology feed omits sev.
    const siteNodes = nodes.filter((n) => n.kind === 'site');
    const siteIds = new Set(siteNodes.map((n) => n.id));
    const siteHostIds = new Set(siteNodes.map((n) => String(n.hostId || '')).filter(Boolean));
    function stampSiteSev(node, s) {
      if (!node || !s) return;
      if (s.sev) node.sev = s.sev;
      if (s.sev === 'crit') {
        node.online = false;
        node.status = 'offline';
      } else if (s.sev === 'warn' && node.online !== false) {
        node.status = node.status || 'online';
      }
      if (s.hostId && !node.hostId) node.hostId = s.hostId;
    }
    (state.model.sites || []).forEach((s) => {
      const id = 'site:' + s.id;
      const bare = String(s.id || '');
      let existing = nodes.find((n) => n.kind === 'site' && (
        n.id === id || n.id === bare || (s.hostId && String(n.hostId || '') === String(s.hostId))
      ));
      // Name match only when that name is unique on both sides (avoid collapsing clones).
      if (!existing && s.name) {
        const nameHits = nodes.filter((n) => n.kind === 'site' && n.name === s.name);
        const modelNameHits = (state.model.sites || []).filter((x) => x.name === s.name);
        if (nameHits.length === 1 && modelNameHits.length === 1) existing = nameHits[0];
      }
      if (existing) {
        stampSiteSev(existing, s);
        siteIds.add(existing.id);
        if (s.hostId) siteHostIds.add(String(s.hostId));
        return;
      }
      if (siteIds.has(id) || siteIds.has(bare) || (s.hostId && siteHostIds.has(String(s.hostId)))) return;
      siteIds.add(id);
      if (s.hostId) siteHostIds.add(String(s.hostId));
      nodes.push({
        id,
        name: s.name,
        kind: 'site',
        status: s.sev === 'crit' ? 'offline' : 'online',
        online: s.sev !== 'crit',
        hostId: s.hostId,
        site: s.name,
        sev: s.sev,
        raw: s
      });
    });
    // If graph site count matches Site Manager but ids drifted, stamp severity by hostId.
    const modelSites = state.model.sites || [];
    const graphSites = nodes.filter((n) => n.kind === 'site');
    if (modelSites.length && graphSites.length === modelSites.length) {
      modelSites.forEach((s) => {
        if (!s.sev || s.sev === 'ok') return;
        const target = graphSites.find((n) => n.hostId && s.hostId && String(n.hostId) === String(s.hostId)) ||
          graphSites.find((n) => n.id === 'site:' + s.id || n.id === String(s.id));
        if (target) stampSiteSev(target, s);
      });
    }
    if (!nodes.some((n) => n.id === 'wan-hub' || n.kind === 'wan' || n.kind === 'internet')) {
      nodes.unshift({ id: 'wan-hub', name: 'Internet', kind: 'wan', status: 'online', online: true, raw: {} });
    }

    let links = asArray(graph.links).map((l, i) => ({
      id: String(l.id || ('link-' + i)),
      source: String(l.source || l.from || l.a || ''),
      target: String(l.target || l.to || l.b || ''),
      kind: String(l.kind || l.type || 'wan').toLowerCase(),
      bytesPerSec: numOrNull(l.bytesPerSec ?? l.bps ?? l.rate) || 0,
      status: String(l.status || 'up').toLowerCase()
    }));
    // Ensure every site has a WAN link
    const wanId = (nodes.find((n) => n.id === 'wan-hub' || n.kind === 'wan' || n.kind === 'internet') || {}).id || 'wan-hub';
    const linkedSites = new Set();
    links.forEach((l) => {
      if (String(l.source).indexOf('site:') === 0) linkedSites.add(l.source);
      if (String(l.target).indexOf('site:') === 0) linkedSites.add(l.target);
    });
    nodes.filter((n) => n.kind === 'site').forEach((n) => {
      if (linkedSites.has(n.id)) return;
      links.push({
        id: 'wan-auto:' + n.id,
        source: wanId,
        target: n.id,
        kind: 'wan',
        bytesPerSec: 8000,
        status: n.online ? 'up' : 'offline'
      });
    });

    const collapsed = collapseGatewayHops(nodes, links);
    nodes = collapsed.nodes;
    links = collapsed.links.filter((l) => {
      // Drop dishonest site↔tailnet links (sites are not on the tailnet unless Tailscale says so)
      const a = nodes.find((n) => n.id === l.source);
      const b = nodes.find((n) => n.id === l.target);
      if (!a || !b) return false;
      if (l.kind.indexOf('tail') >= 0) {
        const siteEnd = a.kind === 'site' || b.kind === 'site';
        const tnEnd = a.id === 'tailnet-hub' || b.id === 'tailnet-hub' || a.kind === 'tailnet' || b.kind === 'tailnet' || a.kind === 'peer' || b.kind === 'peer';
        if (siteEnd && !(a.id === 'tailnet-hub' || b.id === 'tailnet-hub')) return false;
        if (siteEnd && tnEnd && (a.kind === 'site' || b.kind === 'site')) return false;
      }
      return true;
    });
    const idSet = new Set(nodes.map((n) => n.id));
    links = links.filter((l) => idSet.has(l.source) && idSet.has(l.target));

    const layout = layoutTopology(nodes);
    state.homelab._topoLayout = layout;
    const reduced = prefersReducedMotion();
    const unlabeledSet = new Set(Array.isArray(layout.unlabeledIds) ? layout.unlabeledIds : []);
    const siteCount = nodes.filter((n) => n.kind === 'site').length;
    const peerCount = nodes.filter((n) => n.kind === 'tailnet' && n.id !== 'tailnet-hub').length;
    const unlabeledCount = unlabeledSet.size || (Array.isArray(layout.unlabeledIds) ? layout.unlabeledIds.length : 0);
    const parts = [];

    // Phone: HTML list at real CSS type size — never a scaled-down SVG.
    if (layout.mode === 'mobile') {
      const order = Object.keys(layout.placed);
      // Prefer layout order by y then hubs first
      order.sort((a, b) => {
        const pa = layout.placed[a];
        const pb = layout.placed[b];
        return (pa.y - pb.y) || (pa.x - pb.x);
      });
      parts.push('<ul class="topology-list" role="list" aria-label="Fleet topology">');
      order.forEach((id) => {
        const n = nodes.find((x) => x.id === id) || layout.placed[id].node;
        if (!n) return;
        const p = layout.placed[id];
        const sev = n.online ? (n.sev || nodeSev(n.raw) || 'ok') : 'crit';
        const hub = n.kind === 'wan' || n.kind === 'internet' || n.id === 'tailnet-hub' || n.id === layout.wanHubId || n.id === layout.tnHubId;
        const hideLabel = !state.topoShowAllLabels && (
          (p.labelBox && p.labelBox.hidden) ||
          unlabeledSet.has(n.id) ||
          (p.labelBox == null && !hub && layout.unlabeledIds)
        );
        // Phone list: always the full name (wrap) — never an ellipsis truncation
        const label = hideLabel ? '' : n.name;
        parts.push(
          '<li class="topology-node' + (hub ? ' topology-hub' : '') + (hideLabel ? ' topology-unlabeled' : '') +
            (n.online ? ' ' + sev : ' offline crit') + '" data-node-id="' + esc(n.id) + '">' +
            '<button type="button" class="topology-node-disk" data-node-id="' + esc(n.id) + '" ' +
              'aria-label="' + esc(n.name + ', ' + n.kind + ', ' + (n.online ? 'online' : 'offline')) + '"></button>' +
            (label ? '<span class="topology-node-label">' + esc(label) + '</span>' : '<span class="skip-link">' + esc(n.name) + '</span>') +
          '</li>'
        );
      });
      parts.push('</ul>');
      parts.push('<div class="topology-legend"><span><i class="topology-swatch" aria-hidden="true"></i> WAN</span><span><i class="topology-swatch tailnet" aria-hidden="true"></i> Tailnet</span><span><i class="topology-swatch offline" aria-hidden="true"></i> Offline</span><span class="topo-count">' + siteCount + ' sites · ' + peerCount + ' tailnet hosts</span></div>');
      if (unlabeledCount > 0 || state.topoShowAllLabels) {
        parts.push(
          '<div class="topology-label-controls">' +
            '<button type="button" class="btn btn-ghost" id="topology-show-all-labels" aria-pressed="' + !!state.topoShowAllLabels + '">' +
              (state.topoShowAllLabels ? 'Auto-hide dense labels' : 'Show all labels') +
            '</button></div>'
        );
      }
      if (graph.synthesized) {
        parts.push('<div class="honest-note" style="margin:0 14px 12px">Topology feed unavailable' +
          (state.homelab.topologyReason ? ' (' + esc(state.homelab.topologyReason) + ')' : '') +
          '. List is drawn from Site Manager sites and Tailscale peers only.</div>');
      }
      host.innerHTML = parts.join('');
      host.setAttribute('role', 'group');
      host.setAttribute('aria-label', 'Fleet topology list');
      host.classList.add('topo-mobile');
      host.classList.remove('topo-svg-mode');
    } else {
      parts.push('<svg class="topology-svg" viewBox="0 0 ' + layout.width + ' ' + layout.height + '" role="group" aria-label="Fleet topology" preserveAspectRatio="xMidYMid meet">');
      const topoApi = window.UniFiTopology;
      links.forEach((l, idx) => {
        const a = layout.placed[l.source];
        const b = layout.placed[l.target];
        if (!a || !b) return;
        const srcNode = nodes.find((n) => n.id === l.source);
        const dstNode = nodes.find((n) => n.id === l.target);
        const linkDown = l.status === 'offline' || l.status === 'down' || l.status === 'disconnected';
        const offline = linkDown || (srcNode && !srcNode.online) || (dstNode && !dstNode.online);
        const srcSev = srcNode ? (srcNode.online ? (srcNode.sev || nodeSev(srcNode.raw) || 'ok') : 'crit') : 'ok';
        const dstSev = dstNode ? (dstNode.online ? (dstNode.sev || nodeSev(dstNode.raw) || 'ok') : 'crit') : 'ok';
        let linkSev = 'ok';
        if (offline || srcSev === 'crit' || dstSev === 'crit') linkSev = 'crit';
        else if (srcSev === 'warn' || dstSev === 'warn') linkSev = 'warn';
        const kindCls = l.kind.indexOf('tail') >= 0 ? 'tailnet' : 'wan';
        const sevCls = linkSev === 'crit' ? ' offline crit' : (linkSev === 'warn' ? ' warn' : ' ok');
        const cls = 'topology-link ' + kindCls + sevCls;
        const routed = topoApi && topoApi.routeLink
          ? topoApi.routeLink(l.source, l.target, layout)
          : null;
        const points = (routed && routed.points) || [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
        const d = (routed && routed.d) ||
          ('M ' + a.x.toFixed(1) + ' ' + a.y.toFixed(1) + ' L ' + b.x.toFixed(1) + ' ' + b.y.toFixed(1));
        parts.push('<path class="' + cls + '" d="' + d + '" data-link-src="' + esc(l.source) + '" data-link-dst="' + esc(l.target) + '" />');
        topoMotion.links[idx] = {
          x1: points[0].x,
          y1: points[0].y,
          x2: points[points.length - 1].x,
          y2: points[points.length - 1].y,
          points,
          offline,
          bytesPerSec: l.bytesPerSec,
          kind: l.kind
        };
      });
      if (!reduced) {
        links.forEach((l, idx) => {
          const meta = topoMotion.links[idx];
          if (!meta || meta.offline) return;
          const density = Math.max(1, Math.min(4, Math.round((l.bytesPerSec || 8000) / 50000) + 1));
          for (let i = 0; i < density; i++) {
            parts.push('<circle class="topology-packet' + (l.kind.indexOf('tail') >= 0 ? ' tailnet' : '') + '" r="3" cx="' + meta.x1 + '" cy="' + meta.y1 + '" />');
          }
        });
      }
      nodes.forEach((n) => {
        const p = layout.placed[n.id];
        if (!p) return;
        const sev = n.online ? (n.sev || nodeSev(n.raw) || 'ok') : 'crit';
        const hub = n.kind === 'wan' || n.kind === 'internet' || n.id === 'tailnet-hub' || n.id === layout.wanHubId || n.id === layout.tnHubId;
        const hideLabel = !state.topoShowAllLabels && (
          (p.labelBox && p.labelBox.hidden) ||
          unlabeledSet.has(n.id) ||
          (p.labelBox == null && !hub && layout.unlabeledIds)
        );
        const lb = hideLabel ? null : (p.labelBox || { x: p.x + 12, y: p.y - 6, w: 80, h: 14, text: n.name, fullText: n.name });
        const r = hub ? 14 : (n.kind === 'gateway' ? 7 : 10);
        const leftSide = p.labelSide === 'left';
        const anchor = leftSide ? 'end' : 'start';
        const tx = lb ? (leftSide ? (lb.x + lb.w) : lb.x) : p.x;
        const fullName = (lb && lb.fullText) || n.name;
        // Full name lives on <g><title> (hover/focus); visible text may be truncated.
        const labelTexts = lb
          ? ('<text class="topology-node-label" text-anchor="' + anchor + '" x="' + tx.toFixed(1) + '" y="' + (lb.y + 12).toFixed(1) + '">' +
            esc(lb.text || n.name) + '</text>')
          : '';
        parts.push(
          '<g class="topology-node' + (hub ? ' topology-hub' : '') + (hideLabel ? ' topology-unlabeled' : '') + (n.online ? ' ' + sev : ' offline crit') + '" data-node-id="' + esc(n.id) + '">' +
            '<title>' + esc(fullName) + '</title>' +
            '<circle class="topology-node-disk" tabindex="0" role="button" focusable="true" data-node-id="' + esc(n.id) + '" ' +
              'aria-label="' + esc(n.name + ', ' + n.kind + ', ' + (n.online ? 'online' : 'offline')) + '" ' +
              'cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + r + '" />' +
            labelTexts +
          '</g>'
        );
      });
      parts.push('</svg>');
      parts.push('<div class="topology-legend"><span><i class="topology-swatch" aria-hidden="true"></i> WAN</span><span><i class="topology-swatch tailnet" aria-hidden="true"></i> Tailnet</span><span><i class="topology-swatch offline" aria-hidden="true"></i> Offline</span><span class="topo-count">' + siteCount + ' sites · ' + peerCount + ' tailnet hosts</span></div>');
      if (unlabeledCount > 0 || state.topoShowAllLabels) {
        parts.push(
          '<div class="topology-label-controls">' +
            '<button type="button" class="btn btn-ghost" id="topology-show-all-labels" aria-pressed="' + !!state.topoShowAllLabels + '">' +
              (state.topoShowAllLabels ? 'Auto-hide dense labels' : 'Show all labels') +
            '</button>' +
            (state.topoShowAllLabels
              ? '<span class="section-sub">All labels shown</span>'
              : '<span class="section-sub">' + unlabeledCount + ' healthy nodes unlabeled — name on hover, focus, or tap</span>') +
          '</div>'
        );
      }
      if (graph.synthesized) {
        parts.push('<div class="honest-note" style="margin:0 14px 12px">Topology feed unavailable' +
          (state.homelab.topologyReason ? ' (' + esc(state.homelab.topologyReason) + ')' : '') +
          '. Map is drawn from Site Manager sites and Tailscale peers only.</div>');
      }
      host.innerHTML = parts.join('');
      host.setAttribute('role', 'group');
      host.setAttribute('aria-label', 'Animated fleet topology map');
      host.classList.remove('topo-mobile');
      host.classList.add('topo-svg-mode');
    }

    const showAllBtn = $('topology-show-all-labels');
    if (showAllBtn) {
      showAllBtn.addEventListener('click', () => {
        state.topoShowAllLabels = !state.topoShowAllLabels;
        writeStoredFlag('unifi_topo_show_all_labels', state.topoShowAllLabels);
        renderTopology();
      });
    }
    const topoToggle = $('topology-summary-toggle');
    if (topoToggle) {
      const mobile = layout.mode === 'mobile';
      topoToggle.hidden = !mobile;
      if (mobile) {
        const expanded = state.homelab._topoExpanded === true;
        host.classList.toggle('topo-collapsed-mobile', !expanded);
        topoToggle.setAttribute('aria-expanded', String(expanded));
        topoToggle.textContent = expanded
          ? ('Hide map · ' + siteCount + ' sites · ' + peerCount + ' hosts')
          : ('Show full topology · ' + siteCount + ' sites · ' + peerCount + ' hosts');
        if (!topoToggle._bound) {
          topoToggle._bound = true;
          topoToggle.addEventListener('click', () => {
            state.homelab._topoExpanded = !state.homelab._topoExpanded;
            renderTopology();
          });
        }
      } else {
        host.classList.remove('topo-collapsed-mobile');
      }
    }

    const packetEls = host.querySelectorAll('.topology-packet');
    let pIdx = 0;
    if (layout.mode !== 'mobile') {
      links.forEach((l, idx) => {
        const meta = topoMotion.links[idx];
        if (!meta || meta.offline || reduced) return;
        const density = Math.max(1, Math.min(4, Math.round((l.bytesPerSec || 8000) / 50000) + 1));
        const speed = Math.max(0.08, Math.min(0.5, (l.bytesPerSec || 8000) / 180000));
        for (let i = 0; i < density; i++) {
          const el = packetEls[pIdx++];
          if (!el) break;
          topoMotion.packets.push({ el, linkIdx: idx, t: i / density, speed });
        }
      });
    }

    const openNode = (id) => {
      const n = nodes.find((x) => x.id === id);
      if (!n) return;
      if (n.hostId && state.model.devices) {
        const site = state.model.sites.find((s) => s.hostId === n.hostId || ('site:' + s.id) === n.id);
        if (site) {
          openDevicesModal(site.name + ' — Topology', 'Fleet topology · ' + site.name, state.model.devices.filter((d) => d.hostId === site.hostId));
          return;
        }
      }
      const addresses = asArray(n.addresses || (n.raw && n.raw.addresses)).map(String).filter(Boolean);
      const ip = n.ip || n.ipv4 || (n.raw && (n.raw.ip || n.raw.ipv4)) || addresses[0] || '—';
      const os = n.os || (n.raw && (n.raw.os || n.raw.osName)) || '';
      const nodeId = n.nodeId || (n.raw && n.raw.id) || String(n.id || '').replace(/^peer:/, '');
      const isTail = n.kind === 'tailnet' || String(n.id || '').startsWith('peer:');
      openModal({
        title: n.name,
        context: 'Topology node · ' + n.kind,
        rows: [{
          id: n.id,
          nodeId: nodeId,
          name: n.name,
          site: n.site || n.kind,
          status: n.online ? 'Online' : 'Offline',
          sev: n.online ? 'ok' : 'crit',
          kind: n.kind,
          ip: ip,
          addresses: addresses,
          os: os,
          online: !!n.online,
          version: os || (n.raw && n.raw.version) || '—'
        }],
        columns: [
          { key: 'name', label: 'Node', width: 180 },
          { key: 'status', label: 'Status', width: 120, render: (r) => statusMeta(r.sev, r.status) },
          { key: 'kind', label: 'Type', width: 110 },
          {
            key: 'ip',
            label: 'Address',
            width: 160,
            mono: true,
            render: (r) => (isTail && window.UniFiTailnetSsh
              ? window.UniFiTailnetSsh.renderIpControl({
                  nodeId: r.nodeId,
                  ip: r.ip,
                  addresses: r.addresses,
                  os: r.os,
                  online: r.online !== false,
                })
              : esc(r.ip || '—'))
          }
        ]
      });
    };

    host.querySelectorAll('.topology-node-disk[role="button"], button.topology-node-disk').forEach((el) => {
      el.addEventListener('click', () => openNode(el.getAttribute('data-node-id')));
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openNode(el.getAttribute('data-node-id'));
        }
      });
    });

    if (sub) {
      sub.textContent = siteCount + ' sites · ' + peerCount + ' tailnet hosts · ' + links.length + ' links' +
        (layout.mode === 'mobile' ? ' · compact phone layout' : '') +
        (graph.synthesized ? ' · derived' : '');
    }
    startTopologyMotion();
  }

  function gatewayCards() {
    const hosts = (state.model && state.model.hosts) || [];
    const sites = (state.model && state.model.sites) || [];
    return hosts.map((h) => {
      const site = sites.find((s) => s.hostId === h.id);
      const online = !site || site.sev !== 'crit';
      return {
        id: 'gw:' + h.id,
        kind: 'gateway',
        typeLabel: 'UniFi gateway',
        name: h.name,
        site: (site && site.name) || h.name,
        hostId: h.id,
        status: online ? 'Online' : 'Offline',
        sev: online ? (site && site.sev === 'warn' ? 'warn' : 'ok') : 'crit',
        connectionType: online ? 'direct' : 'offline',
        ip: h.ip,
        model: h.hardware,
        version: h.version,
        metrics: null,
        metricsReason: 'See site card; gateway host metrics are not on the Site Manager feed'
      };
    });
  }

  function tailnetCards() {
    const tn = state.homelab.tailnet;
    const devices = asArray(tn && tn.devices);
    return devices.map((d, i) => {
      const conn = String(d.connectionType || d.connection || d.path || '').toLowerCase();
      const online = d.online !== false && conn !== 'offline' && String(d.status || '').toLowerCase() !== 'offline';
      const connectionType = !online ? 'offline' : (conn === 'relay' || conn === 'derp' ? 'relay' : 'direct');
      const metrics = d.metrics || {};
      const cpuM = metricValue(d.cpu ?? d.cpuPct ?? metrics.cpu);
      const ramM = metricValue(d.ram ?? d.mem ?? d.memory ?? metrics.ram ?? metrics.memory);
      const storageM = metricValue(d.storage ?? d.disk ?? metrics.storage ?? metrics.disk);
      const uptimeM = metricValue(d.uptime ?? d.uptimeSec ?? metrics.uptimeSec ?? metrics.uptime);
      const cpu = cpuM.value;
      const ram = ramM.value;
      const storage = storageM.value;
      const uptime = uptimeM.value;
      const hasMetrics = cpu !== null || ram !== null || storage !== null || uptime !== null;
      const metricReason = cpuM.reason || ramM.reason || storageM.reason || uptimeM.reason;
      const addresses = asArray(d.addresses).map(String).filter(Boolean);
      const ip = d.ipv4 || d.ip || addresses[0] || '—';
      return {
        id: 'tn:' + (d.id || d.name || i),
        nodeId: String(d.id || d.name || ('peer-' + i)),
        kind: 'tailnet',
        typeLabel: 'Tailnet host',
        name: d.name || d.hostname || 'Tailnet host',
        site: d.site || 'Tailnet',
        status: online ? 'Online' : 'Offline',
        sev: online ? 'ok' : 'crit',
        connectionType,
        online: !!online,
        ip,
        addresses,
        os: d.os || d.osName || '',
        model: d.os || d.osName || 'Tailnet',
        version: d.version || '—',
        metrics: hasMetrics ? { cpu, ram, storage, uptime } : null,
        metricsReason: d.metricsReason || d.reason || metricReason || (tn && tn.ok === false ? (tn.reason || 'Tailnet metrics unavailable') : 'Host metrics unavailable'),
        raw: d
      };
    });
  }

  function allHostCards() {
    // Site gateways live in compact site cards; host cards are tailnet-only.
    return tailnetCards();
  }

  function metricBarHtml(label, pct) {
    if (pct === null || pct === undefined) return '';
    const clamped = Math.max(0, Math.min(100, pct));
    const tone = clamped >= 90 ? 'crit' : clamped >= 75 ? 'warn' : '';
    return '<div class="metric-row"><span>' + esc(label) + '</span><span class="metric-track"><span class="metric-fill ' + tone + '" style="width:' + clamped.toFixed(0) + '%"></span></span><span class="metric-val tabular">' + clamped.toFixed(0) + '%</span></div>';
  }

  function deviceCardArt(card) {
    const kind = String((card && (card.typeLabel || card.kind || card.connectionType)) || '').toLowerCase();
    // Original line icons — not product photos.
    if (/phone|iphone|android|mobile/.test(kind)) {
      return '<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="22" y="8" width="20" height="48" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="48" r="2" fill="currentColor"/></svg>';
    }
    if (/pad|tablet/.test(kind)) {
      return '<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="14" y="10" width="36" height="44" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="32" cy="48" r="1.8" fill="currentColor"/></svg>';
    }
    if (/server|nas|unraid|proxmox|rack/.test(kind)) {
      return '<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="12" y="14" width="40" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><rect x="12" y="32" width="40" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="20" cy="21" r="2" fill="currentColor"/><circle cx="20" cy="39" r="2" fill="currentColor"/></svg>';
    }
    if (/pi|raspberry|sbc/.test(kind)) {
      return '<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="10" y="18" width="44" height="28" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M18 18v-4M26 18v-4M38 18v-4M46 18v-4M18 46v4M26 46v4M38 46v4M46 46v4" stroke="currentColor" stroke-width="2"/></svg>';
    }
    if (/gateway|router|ap|uap|udm|uxg/.test(kind)) {
      return '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M10 40h44v8H10z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 40V28h24v12" fill="none" stroke="currentColor" stroke-width="2"/><path d="M32 28V16M24 20c4-6 12-6 16 0" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
    }
    // Laptop / default host
    return '<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="12" y="14" width="40" height="26" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 44h48l-4-4H12z" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  }

  function friendlyFeedNote(raw, kind) {
    const s = String(raw || '');
    if (/LM_STUDIO_BASE_URL|not set|not configured/i.test(s) && (kind === 'lm' || /lm|studio/i.test(s))) {
      return 'Local model speed tests are optional. Connect a local OpenAI-compatible server when you want token/sec readouts here.';
    }
    if (/UNIFI_ACCESS_BASE_URL|ACCESS_API_TOKEN|door lock/i.test(s) || kind === 'access') {
      if (/unreachable/i.test(s)) {
        return 'Live door lock states are unavailable from this host. Access hubs and readers still appear from Site Manager.';
      }
      return 'Showing Access hubs and readers from Site Manager. Live door lock states need a direct controller connection — see the README to enable them.';
    }
    if (/agents\.json|ingest|AGENTS_INGEST/i.test(s) || kind === 'agents') {
      return 'No agents feed is connected yet. When you publish agent status, it will show up here.';
    }
    // Strip bare environment variable names from UI copy when a friendlier line exists above.
    return s.replace(/\b[A-Z][A-Z0-9_]{3,}\b/g, '').replace(/\s{2,}/g, ' ').trim() || s;
  }

  function renderDeviceCards() {
    const grid = $('device-card-grid');
    const chips = $('device-filter-chips');
    const sub = $('hosts-summary-sub');
    if (!grid) return;
    const cards = allHostCards();
    const types = ['all', 'direct', 'relay', 'offline'];
    if (chips && !chips.dataset.ready) {
      chips.innerHTML = types.map((t) => (
        '<button type="button" class="filter-chip' + (state.deviceFilter === t ? ' active' : '') + '" data-device-filter="' + t + '" aria-pressed="' + (state.deviceFilter === t) + '">' +
          (t === 'all' ? 'All' : t.charAt(0).toUpperCase() + t.slice(1)) +
        '</button>'
      )).join('');
      chips.dataset.ready = '1';
      chips.querySelectorAll('[data-device-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.deviceFilter = btn.getAttribute('data-device-filter') || 'all';
          chips.querySelectorAll('[data-device-filter]').forEach((b) => {
            const act = b.getAttribute('data-device-filter') === state.deviceFilter;
            b.classList.toggle('active', act);
            b.setAttribute('aria-pressed', String(act));
          });
          renderDeviceCards();
        });
      });
    } else if (chips) {
      chips.querySelectorAll('[data-device-filter]').forEach((b) => {
        const act = b.getAttribute('data-device-filter') === state.deviceFilter;
        b.classList.toggle('active', act);
        b.setAttribute('aria-pressed', String(act));
      });
    }

    const q = state.deviceSearch.trim().toLowerCase();
    const filtered = cards.filter((c) => {
      if (state.deviceFilter === 'direct' && c.connectionType !== 'direct') return false;
      if (state.deviceFilter === 'relay' && c.connectionType !== 'relay') return false;
      if (state.deviceFilter === 'offline' && c.connectionType !== 'offline') return false;
      if (!q) return true;
      return (c.name + ' ' + c.site + ' ' + c.ip + ' ' + c.model).toLowerCase().includes(q);
    });

    if (sub) {
      const tn = state.homelab.tailnet;
      if (!tn) sub.textContent = state.homelab.tailnetReason || 'Tailnet feed unavailable';
      else if (tn.configured === false) sub.textContent = tn.reason || 'Tailnet not configured';
      else sub.textContent = cards.length + ' hosts · gateway status lives on site cards';
    }

    if (!filtered.length) {
      const reason = !cards.length
        ? (state.homelab.tailnetReason || 'No Tailscale peers are available yet. Site gateways appear on the site cards above.')
        : 'No hosts match the current filter.';
      const noteElEmpty = $('tailnet-cpu-note');
      if (noteElEmpty) { noteElEmpty.hidden = true; noteElEmpty.textContent = ''; }
      grid.innerHTML = '<div class="panel-empty panel-empty-slim"><strong>No tailnet hosts to show</strong>' + esc(friendlyFeedNote(reason, 'tailnet')) + '</div>';
      return;
    }

    const cpuMissing = filtered.filter((c) => !c.metrics || c.metrics.cpu == null).length;
    const noteEl = $('tailnet-cpu-note');
    if (noteEl) {
      if (cpuMissing > 0) {
        noteEl.hidden = false;
        noteEl.textContent = 'CPU metrics are not present on ' +
          (cpuMissing === filtered.length ? 'these Tailscale peers' : (cpuMissing + ' of ' + filtered.length + ' Tailscale peers')) +
          ' — cards stay compact when host metrics are unavailable.';
      } else {
        noteEl.hidden = true;
        noteEl.textContent = '';
      }
    }

    grid.innerHTML = filtered.map((c) => {
      let metricsHtml = '';
      const compact = !c.metrics;
      if (c.metrics) {
        metricsHtml = '<div class="metric-bars">' +
          metricBarHtml('CPU', c.metrics.cpu) +
          metricBarHtml('RAM', c.metrics.ram) +
          metricBarHtml('Disk', c.metrics.storage) +
          (c.metrics.uptime !== null ? '<div class="metric-row"><span>Up</span><span class="metric-val tabular" style="grid-column:2 / span 2;text-align:left">' + esc(fmtUptime(c.metrics.uptime)) + '</span></div>' : '') +
        '</div>';
      }
      return (
        '<div class="device-card' + (compact ? ' is-compact-metrics' : '') + '" data-card-id="' + esc(c.id) +
          '" role="button" tabindex="0" title="Inspect ' + esc(c.name) + '">' +
          (compact ? '' : '<div class="device-card-art" aria-hidden="true">' + deviceCardArt(c) + '</div>') +
          '<div class="device-card-head">' +
            '<div style="min-width:0">' +
              '<div class="device-card-type">' + esc(c.typeLabel) + '</div>' +
              '<div class="device-card-name">' + esc(c.name) + '</div>' +
              '<div class="device-card-meta">' + esc(c.model) + ' · ' +
                (window.UniFiTailnetSsh
                  ? window.UniFiTailnetSsh.renderIpControl({
                      nodeId: c.nodeId,
                      ip: c.ip,
                      addresses: c.addresses,
                      os: c.os,
                      online: c.online,
                    })
                  : esc(c.ip)) +
              '</div>' +
            '</div>' +
            statusMeta(c.sev, c.status) +
          '</div>' +
          '<div class="device-card-meta">Connection · ' + esc(c.connectionType) + '</div>' +
          metricsHtml +
        '</div>'
      );
    }).join('');
    updateRobbiePageSub();
    if (window.UniFiTailnetSsh) window.UniFiTailnetSsh.bindRoot(grid);

    grid.querySelectorAll('[data-card-id]').forEach((btn) => {
      const openCard = (ev) => {
        if (ev.target.closest && ev.target.closest('[data-ssh-root]')) return;
        const card = filtered.find((c) => c.id === btn.getAttribute('data-card-id'));
        if (!card) return;
        if (card.kind === 'gateway' && card.hostId) {
          openDevicesModal(card.name + ' — Gateway devices', 'UniFi gateway · ' + card.name, state.model.devices.filter((d) => d.hostId === card.hostId));
          return;
        }
        const m = card.metrics || {};
        openModal({
          title: card.name,
          context: card.typeLabel + ' · ' + card.connectionType,
          rows: [{
            id: card.id,
            nodeId: card.nodeId,
            name: card.name,
            site: card.site,
            status: card.status,
            sev: card.sev,
            kind: card.typeLabel,
            model: card.model,
            ip: card.ip,
            addresses: card.addresses,
            os: card.os,
            online: card.online,
            version: card.version,
            connectionType: card.connectionType,
            cpu: m.cpu != null ? m.cpu : null,
            ram: m.ram != null ? m.ram : null,
            storage: m.storage != null ? m.storage : null,
            uptime: m.uptime != null ? m.uptime : null,
            detail: card.metrics ? 'Live host metrics' : (card.metricsReason || 'Metrics unavailable')
          }],
          columns: [
            { key: 'name', label: 'Host', width: 180 },
            { key: 'status', label: 'Status', width: 120, render: (r) => statusMeta(r.sev, r.status) },
            { key: 'kind', label: 'Type', width: 130 },
            {
              key: 'ip',
              label: 'Address',
              width: 160,
              mono: true,
              render: (r) => (window.UniFiTailnetSsh
                ? window.UniFiTailnetSsh.renderIpControl({
                    nodeId: r.nodeId || String(r.id || '').replace(/^tn:/, ''),
                    ip: r.ip,
                    addresses: r.addresses,
                    os: r.os || r.model,
                    online: r.online !== false && String(r.status || '').toLowerCase() !== 'offline',
                  })
                : esc(r.ip || '—'))
            },
            { key: 'model', label: 'System', width: 140, mono: true },
            { key: 'cpu', label: 'CPU', width: 72, num: true, render: (r) => r.cpu == null ? '—' : (Math.round(r.cpu) + '%') },
            { key: 'ram', label: 'RAM', width: 72, num: true, render: (r) => r.ram == null ? '—' : (Math.round(r.ram) + '%') },
            { key: 'storage', label: 'Disk', width: 72, num: true, render: (r) => r.storage == null ? '—' : (Math.round(r.storage) + '%') },
            { key: 'uptime', label: 'Uptime', width: 110, render: (r) => r.uptime == null ? '—' : fmtUptime(r.uptime) },
            { key: 'detail', label: 'Notes', width: 180 }
          ]
        });
      };
      btn.addEventListener('click', openCard);
      btn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          if (ev.target.closest && ev.target.closest('[data-ssh-root]')) return;
          ev.preventDefault();
          openCard(ev);
        }
      });
    });
  }

  function sparklineSvg(rx, tx) {
    const w = 320;
    const h = 72;
    const pad = 4;
    const a = rx.length ? rx : [0];
    const b = tx.length ? tx : [0];
    const n = Math.max(a.length, b.length, 2);
    const max = Math.max(1, ...a, ...b);
    const xy = (arr, i) => {
      const v = arr[Math.min(i, arr.length - 1)] || 0;
      const x = pad + (i / (n - 1)) * (w - pad * 2);
      const y = h - pad - (v / max) * (h - pad * 2);
      return [x, y];
    };
    const line = (arr) => {
      let d = '';
      for (let i = 0; i < n; i++) {
        const [x, y] = xy(arr, i);
        d += (i ? ' L ' : 'M ') + x.toFixed(1) + ' ' + y.toFixed(1);
      }
      return d;
    };
    const area = (arr) => {
      let d = 'M ' + pad + ' ' + (h - pad);
      for (let i = 0; i < n; i++) {
        const [x, y] = xy(arr, i);
        d += ' L ' + x.toFixed(1) + ' ' + y.toFixed(1);
      }
      d += ' L ' + (w - pad) + ' ' + (h - pad) + ' Z';
      return d;
    };
    const draw = prefersReducedMotion() ? '' : ' spark-draw';
    return '<svg class="sparkline' + draw + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
      '<path class="spark-area-rx" d="' + area(a) + '" />' +
      '<path class="spark-area-tx" d="' + area(b) + '" />' +
      '<path class="spark-line-rx" d="' + line(a) + '" />' +
      '<path class="spark-line-tx" d="' + line(b) + '" />' +
    '</svg>';
  }

  function trafficItems() {
    const t = state.homelab.traffic;
    const items = [];
    asArray(t && t.sites).forEach((s, i) => {
      items.push({
        id: 'site:' + (s.id || s.name || i),
        name: s.name || s.site || 'Site',
        kind: 'Site',
        sent: numOrNull(s.sentTotal ?? s.sentBytes ?? s.txBytes ?? s.sent ?? s.tx) || 0,
        recv: numOrNull(s.recvTotal ?? s.receivedBytes ?? s.rxBytes ?? s.received ?? s.rx) || 0,
        rx: seriesValues(s.series || s.rxSeries || s.receivedSeries, 'rx', 'received'),
        tx: seriesValues(s.series || s.txSeries || s.sentSeries, 'tx', 'sent'),
        available: s.available !== false,
        reason: s.reason || ''
      });
    });
    asArray(t && t.devices).forEach((d, i) => {
      items.push({
        id: 'dev:' + (d.id || d.name || i),
        name: d.name || d.hostname || 'Device',
        kind: 'Tailnet',
        sent: numOrNull(d.sentTotal ?? d.sentBytes ?? d.txBytes ?? d.sent ?? d.tx) || 0,
        recv: numOrNull(d.recvTotal ?? d.receivedBytes ?? d.rxBytes ?? d.received ?? d.rx) || 0,
        rx: seriesValues(d.series || d.rxSeries || d.receivedSeries, 'rx', 'received'),
        tx: seriesValues(d.series || d.txSeries || d.sentSeries, 'tx', 'sent'),
        available: d.available !== false,
        reason: d.reason || ''
      });
    });
    if (!items.length && state.model && state.model.sites.length && !state.homelab.traffic) {
      state.model.sites.forEach((s) => {
        const base = Math.max(8, s.clients || 4);
        const rx = [];
        const tx = [];
        for (let i = 0; i < 16; i++) {
          rx.push(base * (8 + ((i * 3 + s.clients) % 7)));
          tx.push(base * (4 + ((i * 5 + s.onlineDevice) % 5)));
        }
        items.push({
          id: 'derived:' + s.id,
          name: s.name,
          kind: 'Site',
          sent: tx.reduce((a, b) => a + b, 0) * 120,
          recv: rx.reduce((a, b) => a + b, 0) * 120,
          rx, tx, derived: true
        });
      });
    }
    return items;
  }

  function renderTraffic() {
    const grid = $('traffic-grid');
    const sub = $('traffic-summary-sub');
    if (!grid) return;
    const items = trafficItems();
    if (!items.length) {
      grid.innerHTML = '<div class="panel-empty"><strong>Traffic unavailable</strong>' +
        esc(state.homelab.trafficReason || 'No site or tailnet traffic series were returned.') + '</div>';
      if (sub) sub.textContent = 'No series';
      return;
    }
    const derived = items.some((x) => x.derived);
    if (sub) {
      sub.textContent = items.length + ' series' + (derived ? ' · derived from client counts until /api/traffic is live' : '');
    }
    grid.innerHTML = items.map((it) => (
      '<article class="spark-card">' +
        '<div class="spark-head">' +
          '<div class="spark-title">' + esc(it.name) + ' <span class="device-card-type">' + esc(it.kind) + '</span></div>' +
          '<div class="spark-totals">↓ ' + esc(fmtBytesLong(it.recv)) + ' · ↑ ' + esc(fmtBytesLong(it.sent)) + '</div>' +
        '</div>' +
        (it.available === false
          ? '<div class="metric-unavailable">' + esc(it.reason || 'Traffic counters unavailable for this series') + '</div>'
          : sparklineSvg(it.rx.length || it.tx.length ? it.rx : [0], it.tx.length ? it.tx : [0])) +
        '<div class="spark-legend"><span><i class="rx" aria-hidden="true"></i>Received</span><span><i class="tx" aria-hidden="true"></i>Sent</span></div>' +
      '</article>'
    )).join('') + (derived ? '<div class="honest-note" style="grid-column:1/-1">Traffic feed unavailable' +
      (state.homelab.trafficReason ? ' (' + esc(state.homelab.trafficReason) + ')' : '') +
      '. Sparklines use a placeholder series derived from site client counts.</div>' : '');
  }

  function loadedModels() {
    const models = asArray(state.homelab.lmstudio && state.homelab.lmstudio.models);
    const loaded = models.filter((m) => m && (m.loaded === true || m.loaded === undefined));
    return loaded.length ? loaded : models;
  }

  function renderLmPanel() {
    const panel = $('lm-panel');
    if (!panel) return;
    const lm = state.homelab.lmstudio;
    const reason = state.homelab.lmReason || (lm && lm.reason) || '';
    if (!lm || lm.configured === false || (!asArray(lm.models).length && reason)) {
      panel.innerHTML = '<div class="panel-empty panel-empty-slim" style="grid-column:1/-1"><strong>Local models</strong>' +
        esc(friendlyFeedNote(reason || 'LM Studio is not configured or not reachable.', 'lm')) + '</div>';
      return;
    }
    const models = loadedModels();
    if (!state.homelab.selectedModel && models[0]) state.homelab.selectedModel = models[0].id;
    const speed = state.homelab.speed;
    const reduced = prefersReducedMotion();
    const eqClass = speed.running ? (reduced ? 'eq-bars is-running is-static' : 'eq-bars is-running') : 'eq-bars is-static';
    panel.innerHTML =
      '<div class="lm-controls">' +
        '<div class="device-card-type">Loaded models</div>' +
        '<div class="lm-model-list" role="listbox" aria-label="LM Studio models">' +
          (models.length ? models.map((m) => (
            '<button type="button" class="lm-model-btn" role="option" data-model-id="' + esc(m.id) + '" aria-pressed="' + (state.homelab.selectedModel === m.id) + '">' +
              esc(m.id) + (m.loaded ? ' · loaded' : '') +
            '</button>'
          )).join('') : '<div class="empty-state">No models reported</div>') +
        '</div>' +
        '<button type="button" class="btn" id="lm-run-btn"' + (speed.running || !state.homelab.selectedModel ? ' disabled' : '') + '>Run speed test</button>' +
      '</div>' +
      '<div class="lm-readout">' +
        '<div class="' + eqClass + '" aria-hidden="true">' + '<span></span>'.repeat(10) + '</div>' +
        '<div class="lm-stat"><span>Model</span><strong>' + esc(speed.model || state.homelab.selectedModel || '—') + '</strong></div>' +
        '<div class="lm-stat"><span>Tokens / sec</span><strong class="tabular">' + (speed.tokensPerSec !== null && speed.tokensPerSec !== undefined ? Number(speed.tokensPerSec).toFixed(1) : '—') + '</strong></div>' +
        '<div class="lm-stat"><span>Load time</span><strong class="tabular">' + (speed.loadTimeMs !== null && speed.loadTimeMs !== undefined ? Math.round(speed.loadTimeMs) + ' ms' : '—') + '</strong></div>' +
        (speed.reason ? '<div class="honest-note">' + esc(speed.reason) + '</div>' : '') +
      '</div>';

    panel.querySelectorAll('[data-model-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.homelab.selectedModel = btn.getAttribute('data-model-id') || '';
        renderLmPanel();
      });
    });
    const runBtn = $('lm-run-btn');
    if (runBtn) runBtn.addEventListener('click', runSpeedTest);
  }

  async function runSpeedTest() {
    const model = state.homelab.selectedModel;
    if (!model || state.homelab.speed.running) return;
    state.homelab.speed = { running: true, tokensPerSec: null, loadTimeMs: null, reason: '', model };
    renderLmPanel();
    const result = await fetchJson('/api/lmstudio/speedtest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model })
    });
    if (!result.ok) {
      state.homelab.speed = { running: false, tokensPerSec: null, loadTimeMs: null, reason: result.reason || 'Speed test failed', model };
      renderLmPanel();
      return;
    }
    const data = result.data || {};
    state.homelab.speed = {
      running: false,
      tokensPerSec: (data.ok === false || data.available === false) ? null : numOrNull(data.tokensPerSec ?? data.tokPerSec),
      loadTimeMs: (data.ok === false || data.available === false) ? null : numOrNull(data.loadTimeMs ?? data.elapsedMs),
      reason: (data.ok === false || data.available === false) ? (data.reason || 'Speed test did not complete') : (data.reason || ''),
      model
    };
    renderLmPanel();
  }

  function agentStatus(raw) {
    const s = String(raw || 'idle').toLowerCase();
    if (s === 'running' || s === 'active' || s === 'ok') return 'running';
    if (s === 'scheduled' || s === 'queued' || s === 'pending') return 'scheduled';
    if (s === 'failed' || s === 'error' || s === 'crit') return 'failed';
    if (s === 'unknown') return 'unknown';
    if (s === 'stale') return 'stale';
    return 'idle';
  }

  function agentSev(status) {
    if (status === 'running' || status === 'active_now') return 'ok';
    if (status === 'scheduled' || status === 'today' || status === 'this_week') return 'warn';
    if (status === 'failed') return 'crit';
    return 'idle';
  }

  const ACTIVITY_BADGES = {
    active_now: { label: 'Active now', cls: 'active-now' },
    today: { label: 'Today', cls: 'today' },
    this_week: { label: 'This week', cls: 'this-week' },
    quiet: { label: 'Quiet', cls: 'quiet' },
    none: { label: 'No activity recorded', cls: 'none' },
  };

  function isActivityAgentsFeed(feed) {
    if (!feed) return false;
    const items = asArray(feed.items || feed);
    if (!items.length) return false;
    return items.every((a) => String(a.statusBasis || '') === 'activity')
      || String(feed.source || '') === 'grok-bots-local';
  }

  function agentFeedFreshness() {
    const feed = state.homelab.agents;
    if (!feed || !isActivityAgentsFeed(feed)) return null;
    const at = Date.parse(feed.updatedAt || '');
    const served = Date.parse(feed.servedAt || '');
    if (Number.isFinite(served) && feed._clockOffset === undefined) {
      feed._clockOffset = served - Date.now();
    }
    const now = Date.now() + (Number.isFinite(feed._clockOffset) ? feed._clockOffset : 0);
    const staleAfterMs = (Number.isFinite(Number(feed.staleAfterSec)) ? Number(feed.staleAfterSec) : 720) * 1000;
    const stale = !Number.isFinite(at) || now - at > staleAfterMs || at - now > 120000;
    return { stale, at: Number.isFinite(at) ? feed.updatedAt : null, now, staleAfterSec: staleAfterMs / 1000 };
  }

  function activityBucket(lastRunAt, nowMs) {
    const t = Date.parse(lastRunAt || '');
    if (!Number.isFinite(t)) return 'none';
    const age = nowMs - t;
    if (age <= 10 * 60 * 1000) return 'active_now';
    if (age <= 24 * 60 * 60 * 1000) return 'today';
    if (age <= 7 * 24 * 60 * 60 * 1000) return 'this_week';
    return 'quiet';
  }

  function fmtRelativeShort(iso, nowMs) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    const sec = Math.max(0, Math.round((nowMs - t) / 1000));
    if (sec < 60) return sec + ' sec ago';
    const min = Math.round(sec / 60);
    if (min < 60) return min + ' min ago';
    const hr = Math.round(min / 60);
    if (hr < 48) return hr + ' hr ago';
    const day = Math.round(hr / 24);
    return day + ' day' + (day === 1 ? '' : 's') + ' ago';
  }

  function agentRows() {
    const freshness = agentFeedFreshness();
    const activity = !!freshness;
    const nowMs = freshness ? freshness.now : Date.now();
    return asArray(state.homelab.agents && (state.homelab.agents.items || state.homelab.agents)).map((a, i) => {
      const statusBasis = String(a.statusBasis || (activity ? 'activity' : ''));
      const lastRun = activity
        ? (a.lastRun || a.lastRunAt || '')
        : (a.lastRun || a.lastRunAt || a.updatedAt || a.ts || '');
      let status;
      let activityKey = null;
      if (activity) {
        activityKey = activityBucket(lastRun, nowMs);
        status = freshness.stale ? 'stale' : activityKey;
      } else {
        status = agentStatus(a.status || a.state);
      }
      const history = asArray(a.recentRuns || a.history || a.runs).map((r, j) => ({
        id: String(r.id || ('run-' + i + '-' + j)),
        status: agentStatus(r.status || r.state || r.result),
        startedAt: r.startedAt || r.started || r.ts || r.at || '',
        finishedAt: r.finishedAt || r.finished || r.endedAt || '',
        durationMs: numOrNull(r.durationMs ?? r.duration ?? r.elapsedMs),
        reason: r.reason || r.error || r.failureReason || r.message || r.note || ''
      }));
      const title = a.title != null ? String(a.title).trim() : '';
      return {
        id: String(a.id || a.name || ('agent-' + i)),
        name: a.name || a.id || 'Agent',
        title: title,
        site: a.site || a.host || (activity ? 'Shared bot computer' : 'Homelab'),
        status,
        activityKey,
        statusBasis,
        sev: agentSev(status),
        kind: a.kind || a.type || (activity ? 'Grok Bot' : 'Agent'),
        detail: a.detail || a.description || a.message || a.schedule || '',
        lastRun,
        nextRun: activity ? '' : (a.nextRun || a.nextRunAt || a.scheduledAt || ''),
        durationMs: activity ? null : numOrNull(a.lastDurationMs ?? a.durationMs ?? a.duration),
        failureReason: activity ? '' : (a.failureReason || a.lastError || a.error || a.reason || ''),
        history: activity ? [] : history,
        model: a.model || a.runtime || '—',
        relativeLast: lastRun ? fmtRelativeShort(lastRun, nowMs) : '',
        lastExact: lastRun ? fmtDateTimeET(lastRun) : ''
      };
    });
  }

  function fmtDurationMs(ms) {
    if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
    const n = Number(ms);
    if (n < 1000) return Math.round(n) + ' ms';
    if (n < 60000) return (n / 1000).toFixed(1) + ' s';
    return (n / 60000).toFixed(1) + ' min';
  }

  function agentsConnectHint() {
    return 'Agent status is optional. When a feed is connected, running and failed jobs show up here. Setup details live in the README.';
  }

  function renderAgents() {
    const list = $('agents-list');
    const shell = $('agents-table-shell');
    const sub = $('agents-summary-sub');
    const summary = $('agents-summary');
    const note = $('agents-activity-note');
    const banner = $('agents-freshness');
    if (!list) return;
    let rows = agentRows();
    const freshness = agentFeedFreshness();
    const activity = !!freshness;

    if (note) note.hidden = !activity;
    if (banner) {
      banner.hidden = !activity;
      banner.className = 'agents-freshness' + (freshness && freshness.stale ? ' is-stale' : '');
      banner.textContent = freshness
        ? (freshness.stale
          ? ('Stale feed. Last update: ' + (freshness.at ? fmtDateTimeET(freshness.at) + ' ET' : 'unknown') + '.')
          : ('Feed updated ' + fmtDateTimeET(freshness.at) + ' ET.'))
        : '';
    }

    if (activity) {
      rows = rows.slice().sort((a, b) => {
        const ta = Date.parse(a.lastRun || '') || 0;
        const tb = Date.parse(b.lastRun || '') || 0;
        return tb - ta;
      });
    }

    const counts = activity
      ? { active_now: 0, today: 0, this_week: 0, quiet: 0, none: 0 }
      : { running: 0, scheduled: 0, failed: 0, idle: 0 };
    rows.forEach((r) => {
      const key = activity ? (r.activityKey || 'none') : r.status;
      counts[key] = (counts[key] || 0) + 1;
    });

    if (sub) {
      if (!rows.length) sub.textContent = state.homelab.agentsReason || 'No agent ingest connected';
      else if (activity) sub.textContent = rows.length + ' bots · sorted by most recent message';
      else sub.textContent = rows.length + ' agents · ' + counts.running + ' running · ' + counts.failed + ' failed';
    }

    if (summary) {
      if (!rows.length) {
        summary.innerHTML = '';
      } else if (activity) {
        const tiles = [
          ['active_now', 'Active now', 'ok'],
          ['today', 'Today', 'warn'],
          ['this_week', 'This week', 'warn'],
          ['quiet', 'Quiet', 'idle'],
          ['none', 'No activity', 'idle'],
        ];
        const filter = state.agentsActivityFilter || 'all';
        summary.innerHTML = '<div class="status-tiles agents-activity-tiles">' + tiles.map((t) => {
          const active = filter === t[0];
          return '<button type="button" class="status-tile ' + t[2] + (active ? ' is-active' : '') +
            '" data-agents-filter="' + t[0] + '" aria-pressed="' + active + '">' +
            '<span class="status-tile-val">' + (counts[t[0]] || 0) + '</span>' +
            '<span class="status-tile-lbl">' + t[1] + '</span></button>';
        }).join('') +
          '<button type="button" class="status-tile idle' + (filter === 'all' ? ' is-active' : '') +
          '" data-agents-filter="all" aria-pressed="' + (filter === 'all') + '">' +
          '<span class="status-tile-val">' + rows.length + '</span>' +
          '<span class="status-tile-lbl">All</span></button></div>';
        summary.querySelectorAll('[data-agents-filter]').forEach((btn) => {
          btn.addEventListener('click', () => {
            state.agentsActivityFilter = btn.getAttribute('data-agents-filter') || 'all';
            renderAgents();
          });
        });
      } else {
        summary.innerHTML =
          '<div class="status-tiles">' +
            '<div class="status-tile ok"><span class="status-tile-val">' + counts.running + '</span><span class="status-tile-lbl">Running</span></div>' +
            '<div class="status-tile warn"><span class="status-tile-val">' + counts.scheduled + '</span><span class="status-tile-lbl">Scheduled</span></div>' +
            '<div class="status-tile crit"><span class="status-tile-val">' + counts.failed + '</span><span class="status-tile-lbl">Failed</span></div>' +
            '<div class="status-tile idle"><span class="status-tile-val">' + counts.idle + '</span><span class="status-tile-lbl">Idle</span></div>' +
          '</div>';
      }
    }

    let visible = rows;
    if (activity && state.agentsActivityFilter && state.agentsActivityFilter !== 'all') {
      visible = rows.filter((r) => r.activityKey === state.agentsActivityFilter);
    }

    if (!rows.length) {
      list.hidden = false;
      if (shell) shell.hidden = true;
      list.innerHTML =
        '<div class="panel-empty panel-empty-slim">' +
          '<strong>No agents yet</strong>' +
          esc(friendlyFeedNote(state.homelab.agentsReason || agentsConnectHint(), 'agents')) +
        '</div>';
      return;
    }

    if (!activity && state.agentsView === 'table') {
      list.hidden = true;
      if (shell) shell.hidden = false;
      const cols = [
        { key: 'name', label: 'Agent', width: 180 },
        { key: 'status', label: 'Status', width: 120, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'kind', label: 'Type', width: 110 },
        { key: 'site', label: 'Host', width: 130 },
        { key: 'lastRun', label: 'Last run', width: 160, render: (r) => esc(r.lastRun ? fmtDateTimeET(r.lastRun) : '—') },
        { key: 'nextRun', label: 'Next run', width: 160, render: (r) => esc(r.nextRun ? fmtDateTimeET(r.nextRun) : '—') },
        { key: 'durationMs', label: 'Duration', width: 90, num: true, render: (r) => esc(fmtDurationMs(r.durationMs)) },
        { key: 'failureReason', label: 'Failure', width: 200, render: (r) => esc(r.failureReason || '—') }
      ];
      renderDataTable($('agents-table-scroll'), {
        columns: cols,
        rows: sortRows(rows, state.agentsTableSort),
        sort: state.agentsTableSort,
        colWidths: state.agentsColWidths,
        density: 'compact',
        onSort: (key) => {
          state.agentsTableSort = toggleSort(state.agentsTableSort, key);
          renderAgents();
        },
        onResize: (key, w) => { state.agentsColWidths[key] = w; },
        onRowClick: (row) => openAgentModal(row, rows)
      });
      return;
    }

    list.hidden = false;
    if (shell) shell.hidden = true;

    if (activity) {
      const staleCls = freshness && freshness.stale ? ' is-stale-feed' : '';
      list.innerHTML = '<div class="agent-card-grid agent-card-grid-activity' + staleCls + '">' + visible.map((r) => {
        const badge = ACTIVITY_BADGES[r.activityKey] || ACTIVITY_BADGES.none;
        const titleHtml = r.title
          ? '<span class="agent-title">' + esc(r.title) + '</span>'
          : '';
        const lastHtml = r.lastRun
          ? ('<div class="agent-last-msg" title="' + esc(r.lastExact + ' ET') + '">Last message ' +
              esc(r.relativeLast) + '</div>')
          : '';
        return (
          '<button type="button" class="agent-card agent-card-compact" data-agent-id="' + esc(r.id) + '">' +
            '<div class="agent-card-head">' +
              '<div class="agent-card-title">' +
                '<span class="agent-name agent-name-wrap">' + esc(r.name) + '</span>' +
                titleHtml +
              '</div>' +
              '<span class="agent-badge ' + esc(badge.cls) + (freshness && freshness.stale ? ' stale' : '') + '">' +
                esc(badge.label) + '</span>' +
            '</div>' +
            lastHtml +
          '</button>'
        );
      }).join('') + '</div>';
    } else {
      list.innerHTML = '<div class="agent-card-grid">' + visible.map((r) => {
        const hist = (r.history || []).slice(0, 5);
        const histHtml = hist.length
          ? ('<ol class="agent-history">' + hist.map((h) => (
              '<li class="' + esc(h.status) + '">' +
                '<span class="agent-history-status">' + esc(h.status) + '</span>' +
                '<span class="agent-history-meta">' + esc(h.startedAt ? fmtDateTimeET(h.startedAt) : '—') +
                (h.durationMs != null ? ' · ' + esc(fmtDurationMs(h.durationMs)) : '') + '</span>' +
                (h.reason ? '<span class="agent-history-reason">' + esc(h.reason) + '</span>' : '') +
              '</li>'
            )).join('') + '</ol>')
          : '<div class="agent-history-empty">No recent-run history in feed</div>';
        return (
          '<button type="button" class="agent-card" data-agent-id="' + esc(r.id) + '">' +
            '<div class="agent-card-head">' +
              '<div class="agent-card-title">' +
                '<span class="agent-name">' + esc(r.name) + '</span>' +
                '<span class="agent-meta">' + esc(r.kind) + ' · ' + esc(r.site) + '</span>' +
              '</div>' +
              '<span class="agent-badge ' + esc(r.status) + '">' + esc(r.status) + '</span>' +
            '</div>' +
            '<div class="agent-stats">' +
              '<div><span class="kpi-cell-lbl">Last</span><span class="kpi-cell-val">' + esc(r.lastRun ? fmtDateTimeET(r.lastRun) : '—') + '</span></div>' +
              '<div><span class="kpi-cell-lbl">Next</span><span class="kpi-cell-val">' + esc(r.nextRun ? fmtDateTimeET(r.nextRun) : '—') + '</span></div>' +
              '<div><span class="kpi-cell-lbl">Duration</span><span class="kpi-cell-val">' + esc(fmtDurationMs(r.durationMs)) + '</span></div>' +
            '</div>' +
            (r.failureReason ? '<div class="agent-fail">' + esc(r.failureReason) + '</div>' : '') +
            (r.detail ? '<div class="agent-detail">' + esc(r.detail) + '</div>' : '') +
            histHtml +
          '</button>'
        );
      }).join('') + '</div>';
    }

    list.querySelectorAll('[data-agent-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = rows.find((r) => r.id === btn.getAttribute('data-agent-id'));
        if (row) openAgentModal(row, rows);
      });
    });
  }

  function openAgentModal(focus, rows) {
    const freshness = agentFeedFreshness();
    const activity = !!freshness;
    const columns = activity
      ? [
          { key: 'name', label: 'Bot', width: 220 },
          {
            key: 'status',
            label: 'Activity',
            width: 140,
            render: (r) => {
              const b = ACTIVITY_BADGES[r.activityKey] || ACTIVITY_BADGES.none;
              return '<span class="agent-badge ' + esc(b.cls) + '">' + esc(b.label) + '</span>';
            }
          },
          { key: 'title', label: 'Title', width: 180, render: (r) => esc(r.title || '') },
          {
            key: 'lastRun',
            label: 'Last message',
            width: 180,
            render: (r) => esc(r.lastRun ? (r.lastExact + ' ET') : '')
          }
        ]
      : [
          { key: 'name', label: 'Agent', width: 180 },
          { key: 'status', label: 'Status', width: 120, render: (r) => statusMeta(r.sev, r.status) },
          { key: 'kind', label: 'Type', width: 110 },
          { key: 'site', label: 'Host', width: 130 },
          { key: 'lastRun', label: 'Last', width: 150, render: (r) => esc(r.lastRun ? fmtDateTimeET(r.lastRun) : '—') },
          { key: 'nextRun', label: 'Next', width: 150, render: (r) => esc(r.nextRun ? fmtDateTimeET(r.nextRun) : '—') },
          { key: 'durationMs', label: 'Dur', width: 80, render: (r) => esc(fmtDurationMs(r.durationMs)) },
          { key: 'failureReason', label: 'Failure', width: 200, render: (r) => esc(r.failureReason || '—') },
          { key: 'detail', label: 'Detail', width: 220 }
        ];
    openModal({
      title: activity ? 'Bots' : 'Homelab Agents',
      context: freshness && freshness.stale
        ? 'Stale feed. Last update: ' + (freshness.at ? fmtDateTimeET(freshness.at) + ' ET' : 'unknown')
        : (activity ? 'Last message activity' : 'Ingested agent status'),
      agentsModal: true,
      rows,
      columns
    });
    if (focus) {
      state.modal.selectedId = focus.id;
      renderModalTable();
    }
  }

  let agentsPollBusy = false;
  let agentsTicks = 0;
  let agentsShownKey = '';
  function syncAgentModal() {
    if (state.modal && state.modal.open && state.modal.agentsModal) {
      state.modal.rows = agentRows();
      const f = agentFeedFreshness();
      state.modal.context = f && f.stale
        ? ('Stale feed. Last update: ' + (f.at ? fmtDateTimeET(f.at) + ' ET' : 'unknown'))
        : (f ? 'Last message activity' : 'Ingested agent status');
      const ctx = $('modal-context');
      if (ctx) ctx.textContent = state.modal.context;
      renderModalTable();
    }
  }
  setInterval(async () => {
    const feed = state.homelab.agents;
    if (!feed || !isActivityAgentsFeed(feed)) return;
    const f = agentFeedFreshness();
    const key = String(feed.updatedAt) + ':' + (f ? f.stale : '') + ':' + feed.available + ':' + Math.floor(Date.now() / 60000);
    if (key !== agentsShownKey) {
      agentsShownKey = key;
      if (state.view === 'agents') renderAgents();
      syncAgentModal();
    }
    agentsTicks++;
    if (agentsTicks % 4 !== 0 || agentsPollBusy || state.view !== 'agents') return;
    agentsPollBusy = true;
    try {
      const response = await fetch('/api/agents', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Agents feed unavailable');
      const data = await response.json();
      if (data && Array.isArray(data.items)) {
        const previous = JSON.stringify(Object.assign({}, state.homelab.agents, { servedAt: null, _clockOffset: null }));
        const current = JSON.stringify(Object.assign({}, data, { servedAt: null, _clockOffset: null }));
        state.homelab.agents = data;
        state.homelab.agentsReason = data.reason || '';
        if (previous !== current) {
          if (state.view === 'agents') renderAgents();
          syncAgentModal();
        }
      }
    } catch (_) {
      // Existing timestamp still makes the displayed feed expire as stale.
    } finally {
      agentsPollBusy = false;
    }
  }, 15000);

  function activityEvents() {
    const events = asArray(state.homelab.activity && (state.homelab.activity.events || state.homelab.activity));
    return events.map((e, i) => {
      const sevRaw = String(e.severity || e.sev || e.level || '').toLowerCase();
      const sev = sevRaw === 'crit' || sevRaw === 'error' || sevRaw === 'failed' ? 'crit'
        : sevRaw === 'warn' || sevRaw === 'warning' ? 'warn'
        : sevRaw === 'info' || sevRaw === 'ok' || sevRaw === 'recovery' ? 'ok'
        : sevRaw === 'idle' ? 'idle' : 'ok';
      const title = e.title || e.summary || e.name || e.kind || 'Event';
      const detail = e.detail || e.message || e.body || '';
      // Prefer explicit severity from the collector. Only fall back to keyword heuristics
      // when severity is absent — and treat recoveries as ok, not crit.
      let inferred = sev;
      if (!sevRaw) {
        const blob = String(title + ' ' + detail);
        if (/recover|restored|back online|is now online|CONNECTED|100%/i.test(blob) && !/→\s*(offline|DISCONNECT)/i.test(blob)) {
          inferred = 'ok';
        } else if (/offline|fail|error|disconnect/i.test(blob)) {
          inferred = 'crit';
        } else if (String(e.kind || '') === 'wan') {
          inferred = 'warn';
        } else {
          inferred = 'ok';
        }
      }
      return {
        id: String(e.id || ('evt-' + i)),
        ts: e.ts || e.time || e.timestamp || e.at || '',
        title: title,
        detail: detail,
        site: e.site || e.source || '',
        kind: e.kind || e.type || '',
        durationMs: numOrNull(e.durationMs ?? e.duration),
        children: asArray(e.children || e.items),
        reconcile: !!e.reconcile,
        sev: inferred
      };
    }).sort((a, b) => {
      const ta = new Date(typeof a.ts === 'number' ? a.ts * 1000 : a.ts).getTime() || 0;
      const tb = new Date(typeof b.ts === 'number' ? b.ts * 1000 : b.ts).getTime() || 0;
      return tb - ta;
    });
  }

  function activityConnectHint() {
    return 'Drop an activity.json (see docs/ingest/activity.example.json) into the collector data directory, or include an activity block in the overview snapshot. Events should include ts, title, optional detail/site/severity. Until a feed is connected, this timeline stays empty on purpose.';
  }

  function renderActivity() {
    const ol = $('activity-timeline');
    const sub = $('activity-summary-sub');
    const summary = $('activity-summary');
    if (!ol) return;
    const events = activityEvents();
    const counts = { ok: 0, warn: 0, crit: 0, idle: 0 };
    events.forEach((e) => { counts[e.sev] = (counts[e.sev] || 0) + 1; });
    if (sub) sub.textContent = events.length ? (events.length + ' events · ' + counts.crit + ' critical') : (state.homelab.activityReason || 'No activity feed');
    if (summary) {
      if (!events.length) summary.innerHTML = '';
      else {
        summary.innerHTML =
          '<div class="status-tiles">' +
            '<div class="status-tile ok"><span class="status-tile-val">' + counts.ok + '</span><span class="status-tile-lbl">Info</span></div>' +
            '<div class="status-tile warn"><span class="status-tile-val">' + counts.warn + '</span><span class="status-tile-lbl">Warn</span></div>' +
            '<div class="status-tile crit"><span class="status-tile-val">' + counts.crit + '</span><span class="status-tile-lbl">Critical</span></div>' +
            '<div class="status-tile idle"><span class="status-tile-val">' + events.length + '</span><span class="status-tile-lbl">Total</span></div>' +
          '</div>';
      }
    }
    if (!events.length) {
      ol.innerHTML =
        '<li class="panel-empty panel-empty-rich">' +
          '<strong>Connect an activity feed</strong>' +
          '<p>' + activityConnectHint() + '</p>' +
          '<p class="empty-meta">' + esc(state.homelab.activityReason || 'No activity.json or snapshot events have been received yet.') + '</p>' +
        '</li>';
      return;
    }
    ol.innerHTML = events.map((e) => {
      const kids = asArray(e.children || e.items);
      const childHtml = kids.length
        ? ('<details class="activity-children"><summary>' + kids.length + ' related changes</summary><ul>' +
            kids.map((c) => '<li>' + esc(c.title || c.summary || c.name || c.detail || 'change') +
              (c.detail ? ' — ' + esc(c.detail) : '') + '</li>').join('') +
          '</ul></details>')
        : '';
      return (
        '<li class="activity-item ' + esc(e.sev) + (e.reconcile ? ' activity-reconcile' : '') + '">' +
          '<div class="activity-time">' + esc(e.ts ? fmtDateTimeET(e.ts) : '—') +
            (e.site ? ' · ' + esc(e.site) : '') +
            (e.durationMs != null ? ' · ' + esc(fmtDurationMs(e.durationMs)) : '') +
          '</div>' +
          '<div class="activity-title">' + esc(e.title) + '</div>' +
          (e.detail ? '<div class="activity-detail">' + esc(e.detail) + '</div>' : '') +
          childHtml +
        '</li>'
      );
    }).join('');
  }

  function renderHomelab() {
    renderTopology();
    renderDeviceCards();
    // Traffic sparklines are embedded in compact site cards (renderSites).
    if (typeof renderTraffic === 'function' && $('traffic-grid')) renderTraffic();
    renderLmPanel();
    if (state.view === 'agents') renderAgents();
    if (state.view === 'activity') renderActivity();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopTopologyMotion();
    else startTopologyMotion();
    if (vuEngine) vuEngine.setTabHidden(!!document.hidden);
  });

  if (window.matchMedia) {
    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const applyRm = () => { if (vuEngine) vuEngine.setReducedMotion(!!mq.matches); };
      applyRm();
      if (mq.addEventListener) mq.addEventListener('change', applyRm);
      else if (mq.addListener) mq.addListener(applyRm);
    } catch (e) {}
  }

  if (window.UniFiHifiMusic && typeof window.UniFiHifiMusic.init === 'function') {
    window.UniFiHifiMusic.init({
      getVuEngine: () => vuEngine,
      getSkin: currentSkin,
    });
  }

  if (window.UniFiFirmwareUpdates && typeof window.UniFiFirmwareUpdates.init === 'function') {
    window.UniFiFirmwareUpdates.init({
      fetchJson: fetchJson,
      isDemoMode: isDemoMode,
      isFirmwareConfigured: () => {
        const rt = (state.raw && state.raw.runtime) || {};
        if (isDemoMode() || rt.demoMode) return true;
        if (!state.raw || !state.raw.runtime) return false;
        return rt.firmwareConfigured !== false;
      },
      esc: esc,
      cloudUrl: cloudUrl,
      cloudLinkHtml: cloudLinkHtml,
      lockBackgroundScroll: lockBackgroundScroll,
      unlockBackgroundScroll: unlockBackgroundScroll,
      getModel: () => state.model,
      rememberExpandedSite: (siteId) => {
        if (!siteId) return;
        state.expandedSiteIds = state.expandedSiteIds || {};
        state.expandedSiteIds[siteId] = true;
      },
      onActivityRefresh: () => {
        if (state.view === 'activity') renderActivity();
      },
    });
  }

  if (window.UniFiTailnetSsh && typeof window.UniFiTailnetSsh.init === 'function') {
    window.UniFiTailnetSsh.init({
      isDemoMode: isDemoMode,
      esc: esc,
    });
  }

  applyView();
  loadOverview(false);
})();
