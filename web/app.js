// UniFi Command Console — Precision Instrument Telemetry UI (Read-Only)
(() => {
  'use strict';

  const ARC_R = 46;
  const ARC_C = 2 * Math.PI * ARC_R; // 289.0265
  const ARC_VISIBLE = ARC_C * (240 / 360); // 192.684

  const state = {
    raw: null,
    scope: 'all',
    siteView: 'cards',
    siteFilter: '',
    siteTableSort: { key: 'name', dir: 'asc' },
    siteColWidths: {},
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
    },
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

  function gaugeSvg(pct, colorVar, primaryText, secondaryText) {
    const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
    const fillLen = (clamped / 100) * ARC_VISIBLE;
    return (
      '<div class="gauge-svg-wrap">' +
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
      vuMeterSvg(clamped, 'g') +
      '<div class="vu-readout">' +
        (function () {
          // Percentage reads on the left; ratio / sub-stat on the right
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

  function vuMeterSvg(pct, uid) {
    const id = 'vu' + uid + '-' + (++vuSeq);
    const parts = [];
    parts.push('<div class="vu-wrap" aria-hidden="true">');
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
    // Recessed dial frame + ice-blue backlit vellum
    parts.push('<rect x="2" y="2" width="176" height="82" rx="4" fill="url(#' + id + 'g)" stroke="#05090C" stroke-width="2.5" />');
    parts.push('<g clip-path="url(#' + id + 'c)">');
    parts.push('<rect x="3.5" y="3.5" width="173" height="14" fill="url(#' + id + 's)" />');
    // Danger / caution band under the ticks: 0-70% red, 70-85% amber (left = trouble, right = sweet spot)
    parts.push('<path d="' + vuArcPath(62.5, -48, vuAngle(70)) + '" fill="none" stroke="#B91C1C" stroke-width="3" />');
    parts.push('<path d="' + vuArcPath(62.5, vuAngle(70), vuAngle(85)) + '" fill="none" stroke="#92400E" stroke-width="3" />');
    // Curved scale arc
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
    // Pivoting needle: starts at rest (-48deg) and swings to the value (damped analog spring)
    const deg = vuAngle(pct);
    parts.push('<g class="vu-needle" data-deg="' + deg.toFixed(2) + '" style="transform: rotate(-48deg)">' +
      '<line x1="91" y1="97" x2="91" y2="23" stroke="#042433" stroke-width="2.2" stroke-linecap="round" opacity="0.45" />' +
      '<line x1="90" y1="96" x2="90" y2="22" stroke="#080D11" stroke-width="2.2" stroke-linecap="round" />' +
      '<line x1="90" y1="30" x2="90" y2="22" stroke="#D92D20" stroke-width="2.4" stroke-linecap="round" />' +
    '</g>');
    parts.push('</g>');
    // Pivot cap at bottom center
    parts.push('<circle cx="90" cy="86" r="7" fill="#182026" stroke="#6E7B85" stroke-width="1.5" />');
    parts.push('<circle cx="90" cy="86" r="2.2" fill="#6E7B85" />');
    parts.push('</svg></div>');
    return parts.join('');
  }

  function swingNeedles(root) {
    const needles = (root || document).querySelectorAll('.vu-needle');
    if (!needles.length) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        needles.forEach((n) => { n.style.transform = 'rotate(' + n.getAttribute('data-deg') + 'deg)'; });
      });
    });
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

  function isDemoMode() {
    const rt = (state.raw && state.raw.runtime) || {};
    return rt.demoMode === true;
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
    const titleEl = document.querySelector('.brand span:last-child');
    if (titleEl && rt.consoleTitle) titleEl.textContent = rt.consoleTitle;

    const pillText = $('runtime-pill-text');
    if (pillText) {
      pillText.textContent = 'BLOOD v' + (rt.version || '0.0.25') + ' · ' + fmtBytes(rt.binaryBytes) + ' · ' + (rt.pollMs || 0) + ' ms';
    }
    const demoTag = $('demo-tag');
    if (demoTag) demoTag.hidden = !rt.demoMode;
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
        color: accAndSens.length === 0 ? 'var(--status-idle)' : accOnline === accAndSens.length ? 'var(--status-ok)' : 'var(--status-warn)',
        primary: fmtPct(accPct),
        secondary: accOnline + '/' + accAndSens.length,
        sub: m.accessHardware.length + ' hubs/readers · ' + m.protectSecurity.filter((x) => x.kind === 'Sensor').length + ' sensor',
        onClick: () => openProtectModal('Access Hubs, Readers & Sensors', 'Fleet Access + Protect Sensors', accAndSens)
      }
    ];

    const grid = $('gauge-grid');
    grid.innerHTML = gauges.map((g) => (
      '<button type="button" class="gauge-tile" data-gauge="' + g.id + '" aria-label="Inspect ' + esc(g.title) + ': ' + esc(g.primary) + '">' +
        '<div class="gauge-head">' +
          '<span class="gauge-title">' + esc(g.title) + '</span>' +
          '<span class="gauge-head-right">' +
            '<span class="vu-jewel tone-' + vuTone(g.color) + '" aria-hidden="true"></span>' +
            '<span class="inspect-arrow" aria-hidden="true">↗</span>' +
          '</span>' +
        '</div>' +
        gaugeSvg(g.pct, g.color, g.primary, g.secondary) +
        '<span class="gauge-sub">' + esc(g.sub) + '</span>' +
      '</button>'
    )).join('');

    for (const g of gauges) {
      const btn = grid.querySelector('[data-gauge="' + g.id + '"]');
      if (btn) btn.addEventListener('click', g.onClick);
    }
    swingNeedles(grid);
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

  function renderSites() {
    const list = filteredSites();
    const totalClients = state.model.sites.reduce((a, s) => a + s.clients, 0);
    const sub = $('sites-summary-sub');
    if (sub) {
      sub.textContent = state.model.sites.length + ' sites · ' + state.model.devices.length + ' devices · ' + totalClients + ' active clients';
    }

    const container = $('sites-container');
    if (list.length === 0) {
      container.innerHTML = '<div class="table-shell"><div class="empty-state">No sites match "' + esc(state.siteFilter) + '".</div></div>';
      return;
    }

    if (state.siteView === 'cards') {
      container.innerHTML = '<div class="site-grid">' + list.map((s) => {
        const wanText = s.wanUptime !== null ? fmtPct(s.wanUptime) : 'No WAN';
        return (
          '<article class="site-card" data-site-id="' + esc(s.id) + '">' +
            '<div class="site-card-head">' +
              '<button type="button" class="site-name-btn" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                '<span class="site-name">' + esc(s.name) + '</span>' +
                '<span class="site-hw">' + esc(s.hardware) + '</span>' +
              '</button>' +
              statusMeta(s.sev, s.status) +
            '</div>' +

            '<div class="kpi-strip">' +
              '<button type="button" class="kpi-cell" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                '<span class="kpi-cell-lbl">Devices</span>' +
                '<span class="kpi-cell-val">' + s.onlineDevice + '/' + s.totalDevice + '</span>' +
              '</button>' +
              '<button type="button" class="kpi-cell" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                '<span class="kpi-cell-lbl">Clients</span>' +
                '<span class="kpi-cell-val">' + s.clients + '</span>' +
              '</button>' +
              '<button type="button" class="kpi-cell" data-action="site-updates" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                '<span class="kpi-cell-lbl">Updates</span>' +
                '<span class="kpi-cell-val" style="color:' + (s.pendingUpdates > 0 ? 'var(--status-warn)' : 'var(--text-primary)') + '">' + s.pendingUpdates + '</span>' +
              '</button>' +
              '<button type="button" class="kpi-cell" data-action="site-wan" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' +
                '<span class="kpi-cell-lbl">WAN Up</span>' +
                '<span class="kpi-cell-val">' + esc(wanText) + '</span>' +
              '</button>' +
            '</div>' +

            '<div class="wan-block">' +
              '<div class="wan-head">' +
                '<span>WAN UPTIME (REPORTED)</span>' +
                '<span class="mono">' + esc(wanText) + (s.wanCount > 1 ? ' · Dual WAN' : '') + '</span>' +
              '</div>' +
              '<button type="button" class="wan-bar-btn" data-action="site-wan" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '" ' +
                'data-wan-tip="' + esc(s.name + ' · ' + s.isp + ' · Reported WAN uptime ' + wanText) + '" ' +
                'aria-label="Inspect WAN and devices for ' + esc(s.name) + '">' +
                wanSegmentsHtml(s) +
              '</button>' +
            '</div>' +

            '<div class="site-footer">' +
              '<span class="site-isp" title="' + esc(s.isp + ' · ' + s.wanIp) + '">' + esc(s.isp) + ' · ' + esc(s.wanIp) + '</span>' +
              '<div class="site-links">' +
                (s.protectCount > 0 ? '<button type="button" class="link-chip" data-action="site-protect" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' + s.protectCount + ' Protect</button>' : '') +
                (s.accessCount > 0 ? '<button type="button" class="link-chip" data-action="site-access" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">' + s.accessCount + ' Access</button>' : '') +
                ((s.protectCount > 0 || s.accessCount > 0) ? '<span class="site-link-sep" aria-hidden="true">·</span>' : '') +
                '<button type="button" class="link-chip" data-action="site-devices" data-host="' + esc(s.hostId) + '" data-name="' + esc(s.name) + '">Inspect ↗</button>' +
              '</div>' +
            '</div>' +
          '</article>'
        );
      }).join('') + '</div>';

      container.querySelectorAll('[data-action]').forEach((el) => {
        el.addEventListener('click', () => {
          const action = el.getAttribute('data-action');
          const hostId = el.getAttribute('data-host');
          const name = el.getAttribute('data-name') || 'Site';
          const devs = state.model.devices.filter((d) => d.hostId === hostId);
          if (action === 'site-updates') {
            openDevicesModal(name + ' — Firmware & Devices', 'Site Manager · ' + name, devs, 'warn');
          } else if (action === 'site-protect') {
            openDevicesModal(name + ' — Protect Devices', 'Site Manager · ' + name, devs.filter((d) => d.productLine === 'protect'));
          } else if (action === 'site-access') {
            openDevicesModal(name + ' — Access Devices', 'Site Manager · ' + name, devs.filter((d) => d.productLine === 'access'));
          } else if (action === 'site-wan') {
            openSitesModal(name + ' — WAN & Site Telemetry', 'Site Manager · ' + name, hostId);
          } else {
            openDevicesModal(name + ' — Managed Devices', 'Site Manager · ' + name, devs);
          }
        });
      });

      // WAN hover popover
      container.querySelectorAll('[data-wan-tip]').forEach((el) => {
        el.addEventListener('mouseenter', (ev) => showPopover(ev, el.getAttribute('data-wan-tip') + ' · Click to inspect'));
        el.addEventListener('mousemove', movePopover);
        el.addEventListener('mouseleave', hidePopover);
      });
    } else {
      // Shared table view for sites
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
        density: 'comfy',
        onSort: (key) => {
          state.siteTableSort = toggleSort(state.siteTableSort, key);
          renderSites();
        },
        onResize: (key, w) => { state.siteColWidths[key] = w; },
        onRowClick: (row) => {
          const devs = state.model.devices.filter((d) => d.hostId === row.hostId);
          openDevicesModal(row.name + ' — Managed Devices', 'Site Manager · ' + row.name, devs);
        }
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
          gaugeSvg(camPct, camOnline === m.protectCameras.length ? 'var(--status-ok)' : 'var(--status-warn)', camOnline + '/' + m.protectCameras.length, fmtPct(camPct)) +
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
          ? '<div class="honest-note">' + esc(m.accessMeta.note || 'Live door lock states require direct LAN/Tailscale access to controller port 12445.') + '</div>'
          : '') +
        '<button type="button" class="pa-foot-btn" data-pa="access"><span>Inspect all Access hubs &amp; readers (' + m.accessHardware.length + ')</span><span aria-hidden="true">↗</span></button>' +
      '</article>';

    swingNeedles(paGrid);
    // Protect Cameras VU meter / radial gauge opens the same cameras drill-down
    paGrid.querySelectorAll('.pa-body-split > .gauge-svg-wrap, .pa-body-split > .vu-wrap, .pa-body-split > .vu-readout').forEach((el) => {
      el.classList.add('pa-gauge-click');
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', 'Inspect Protect cameras');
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
    const tableCls = cfg.density === 'compact' ? 'data-table compact' : 'data-table';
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
        const cls = [c.num ? 'num' : '', c.mono ? 'mono' : ''].filter(Boolean).join(' ');
        const rawText = r[c.key] !== undefined && r[c.key] !== null ? String(r[c.key]) : '';
        return '<td class="' + cls + '" data-full="' + esc(rawText) + '">' + html + '</td>';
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
      tr.addEventListener('click', () => cfg.onRowClick && cfg.onRowClick(cfg.rows[idx]));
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
  function openModal(opts) {
    state.modal.open = true;
    state.modal.title = opts.title;
    state.modal.context = opts.context || 'All Sites';
    state.modal.columns = opts.columns;
    state.modal.rows = opts.rows;
    state.modal.search = '';
    state.modal.status = opts.initialStatus || 'all';
    state.modal.site = 'all';
    state.modal.sort = opts.initialSort || { key: opts.columns[0].key, dir: 'asc' };
    state.modal.colWidths = {};
    const initSorted = sortRows(opts.rows, state.modal.sort);
    state.modal.selectedId = initSorted.length ? initSorted[0].id : null;

    $('modal-search').value = '';
    buildModalSiteCombo();
    syncModalControls();
    renderModalTable();
    $('drilldown-modal').hidden = false;
    $('modal-search').focus();
  }

  function closeModal() {
    state.modal.open = false;
    $('drilldown-modal').hidden = true;
    closeModalSiteCombo(false);
    hidePopover();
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

    renderDataTable($('modal-table-wrap'), {
      columns: state.modal.columns,
      rows: sorted,
      sort: state.modal.sort,
      colWidths: state.modal.colWidths,
      density: state.modal.density,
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
    const skip = new Set(['id', 'hostId', 'sev', 'isOnline', 'hasUpdate', 'apps']);
    const entries = Object.entries(row).filter(([k, v]) => !skip.has(k) && v !== '' && v !== null && v !== undefined);
    el.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid var(--border-subtle);padding-bottom:8px">' +
        '<strong style="font-size:14px">' + esc(row.name || 'Details') + '</strong>' +
        statusMeta(row.sev || 'idle', row.status || '—') +
      '</div>' +
      '<div class="detail-kv">' +
        entries.map(([k, v]) => (
          '<span class="detail-k">' + esc(detailLabel(k)) + '</span>' +
          '<span class="detail-v">' + esc(String((k === 'startupTime' || k === 'adoptionTime') ? fmtDateTimeET(v) : humanizeValue(v))) + '</span>'
        )).join('') +
      '</div>' +
      cloudLinksForRowHtml(row);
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
        { key: 'name', label: 'Device', width: 165 },
        { key: 'status', label: 'Status', width: 135, render: (r) => statusMeta(r.sev, r.status) },
        { key: 'site', label: 'Site', width: 145 },
        { key: 'model', label: 'Model', width: 120, mono: true },
        { key: 'ip', label: 'IP Address', width: 140, minWidth: 132, mono: true },
        { key: 'version', label: 'Firmware', width: 115, mono: true }
      ]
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
      const resp = await fetch('/api/overview' + (force ? '?refresh=1' : ''));
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      state.raw = await resp.json();
      normalizeData(state.raw);
      renderHeader();
      renderGauges();
      renderSites();
      renderProtectAndAccess();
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

  // ---- Skin switcher: UniFi | HiFi (persisted in localStorage 'unifi_console_skin') ----
  function currentSkin() {
    return document.documentElement.getAttribute('data-skin') === 'hifi' ? 'hifi' : 'unifi';
  }

  function syncSkinSwitch() {
    const skin = currentSkin();
    const sw = $('skin-switch');
    if (!sw) return;
    sw.querySelectorAll('[data-skin-choice]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-skin-choice') === skin));
    });
  }

  function setSkin(skin, persist) {
    const next = skin === 'hifi' ? 'hifi' : 'unifi';
    document.documentElement.setAttribute('data-skin', next);
    if (persist) {
      try { localStorage.setItem('unifi_console_skin', next); } catch (e) {}
      // Drop a ?skin= override from the URL so the saved choice wins on reload
      try {
        const url = new URL(location.href);
        if (url.searchParams.has('skin')) {
          url.searchParams.delete('skin');
          history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
        }
      } catch (e) {}
    }
    syncSkinSwitch();
    if (next === 'hifi') swingNeedles(document);
  }

  const skinSwitch = $('skin-switch');
  if (skinSwitch) {
    skinSwitch.querySelectorAll('[data-skin-choice]').forEach((b) => {
      b.addEventListener('click', () => setSkin(b.getAttribute('data-skin-choice'), true));
    });
  }
  syncSkinSwitch();

  loadOverview(false);
})();
