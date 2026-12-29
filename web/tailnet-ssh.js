/**
 * Tailnet SSH launcher — client-only.
 * Saves usernames in localStorage by stable node id. Never stores passwords/keys.
 * Only builds ssh:// / copy text from server-reported Tailscale addresses.
 */
(function (root) {
  'use strict';

  const USER_RE = /^[A-Za-z_][A-Za-z0-9._-]{0,31}$/;
  const STORAGE_PREFIX = 'noc_ssh_user:';
  const CGNAT_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(\d{1,3})\.(\d{1,3})$/;
  const TS_V6_PREFIX = 'fd7a:115c:a1e0:';

  let hooks = {
    isDemoMode: () => false,
    esc: (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  };
  let activePopover = null;
  let lastFocus = null;

  function isValidUsername(user) {
    return USER_RE.test(String(user || ''));
  }

  function expandIpv6(raw) {
    const s = String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!s || /[^0-9a-f:]/.test(s)) return null;
    const halves = s.split('::');
    if (halves.length > 2) return null;
    let head = halves[0] ? halves[0].split(':') : [];
    let tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
    if (halves.length === 1) {
      if (head.length !== 8) return null;
      return head.map((h) => h.padStart(4, '0')).join(':');
    }
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    const mid = Array(missing).fill('0000');
    return head.concat(mid, tail).map((h) => (h || '0').padStart(4, '0')).join(':');
  }

  function isTailscaleIPv4(ip) {
    const m = CGNAT_V4.exec(String(ip || '').trim());
    if (!m) return false;
    const a = Number(m[2]);
    const b = Number(m[3]);
    return a <= 255 && b <= 255;
  }

  function isTailscaleIPv6(ip) {
    const expanded = expandIpv6(ip);
    if (!expanded) return false;
    return expanded.startsWith('fd7a:115c:a1e0:');
  }

  function isDemoDocIpv4(ip) {
    // Masked demo payloads use RFC 5737 documentation ranges instead of CGNAT.
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim());
    if (!m) return false;
    const parts = m.slice(1).map(Number);
    if (parts.some((p) => p > 255)) return false;
    const [a, b] = parts;
    return (a === 192 && b === 0 && parts[2] === 2)
      || (a === 198 && b === 51 && parts[2] === 100)
      || (a === 203 && b === 0 && parts[2] === 113);
  }

  function isAllowedAddress(ip, demo) {
    if (isTailscaleIPv4(ip)) return { ip: ip, family: 'v4' };
    if (isTailscaleIPv6(ip)) return { ip: ip.toLowerCase(), family: 'v6' };
    if (demo && isDemoDocIpv4(ip)) return { ip: ip, family: 'v4' };
    return null;
  }

  function normalizeReportedIp(raw, allowedList, opts) {
    const demo = !!(opts && opts.demo) || !!(hooks.isDemoMode && hooks.isDemoMode());
    const s = String(raw || '').trim().replace(/^\[|\]$/g, '');
    if (!s || s === '—') return null;
    const allowed = new Set((allowedList || []).map((a) => String(a).trim().replace(/^\[|\]$/g, '')));
    // Only accept an IP the server reported for this host (when a list is provided).
    if (allowed.size && !allowed.has(s) && ![...allowed].some((a) => a.toLowerCase() === s.toLowerCase())) {
      return null;
    }
    return isAllowedAddress(s, demo);
  }

  function formatHostForUrl(parsed) {
    if (!parsed) return null;
    if (parsed.family === 'v6') return '[' + encodeURIComponent(parsed.ip) + ']';
    return encodeURIComponent(parsed.ip);
  }

  function formatHostForCommand(parsed) {
    if (!parsed) return null;
    if (parsed.family === 'v6') return '[' + parsed.ip + ']';
    return parsed.ip;
  }

  function buildSshUrl(user, parsed) {
    if (!isValidUsername(user) || !parsed) return null;
    return 'ssh://' + encodeURIComponent(user) + '@' + formatHostForUrl(parsed);
  }

  function buildSshCommand(user, parsed) {
    if (!isValidUsername(user) || !parsed) return null;
    return 'ssh ' + user + '@' + formatHostForCommand(parsed);
  }

  function storageKey(nodeId) {
    return STORAGE_PREFIX + String(nodeId || '');
  }

  function loadUsername(nodeId) {
    if (!nodeId) return '';
    try {
      const v = localStorage.getItem(storageKey(nodeId));
      return isValidUsername(v) ? v : '';
    } catch (_) {
      return '';
    }
  }

  function saveUsername(nodeId, user) {
    if (!nodeId || !isValidUsername(user)) return false;
    try {
      localStorage.setItem(storageKey(nodeId), user);
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearUsername(nodeId) {
    try { localStorage.removeItem(storageKey(nodeId)); } catch (_) {}
  }

  function isMobileOs(os) {
    const s = String(os || '').toLowerCase();
    return /^(ios|iphone|ipad|android|tvos|apple.?tv)/.test(s) || /\b(ios|android|tvos)\b/.test(s);
  }

  function copyText(text) {
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  function closePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
    document.removeEventListener('keydown', onDocKey, true);
    document.removeEventListener('pointerdown', onDocPointer, true);
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (_) {}
    }
    lastFocus = null;
  }

  function onDocKey(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closePopover();
    }
  }

  function onDocPointer(ev) {
    if (!activePopover) return;
    if (activePopover.contains(ev.target)) return;
    if (ev.target.closest && ev.target.closest('[data-ssh-root]')) return;
    closePopover();
  }

  function announce(msg) {
    let live = document.getElementById('ssh-live');
    if (!live) {
      live = document.createElement('div');
      live.id = 'ssh-live';
      live.className = 'skip-link';
      live.setAttribute('aria-live', 'polite');
      document.body.appendChild(live);
    }
    live.textContent = '';
    setTimeout(() => { live.textContent = msg; }, 10);
  }

  function launchSsh(user, parsed) {
    const url = buildSshUrl(user, parsed);
    if (!url) return false;
    if (hooks.isDemoMode && hooks.isDemoMode()) {
      announce('Demo mode — SSH not launched');
      return false;
    }
    window.location.href = url;
    return true;
  }

  function openPopover(anchor, ctx) {
    closePopover();
    lastFocus = document.activeElement;
    const esc = hooks.esc;
    const parsed = ctx.parsed;
    const mobileOs = isMobileOs(ctx.os);
    const online = ctx.online !== false;
    const canOpen = !mobileOs && online;
    const saved = loadUsername(ctx.nodeId);
    const pop = document.createElement('div');
    pop.className = 'ssh-popover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'SSH to ' + (ctx.ip || 'host'));
    pop.dataset.sshPopover = '1';

    const copyFirst = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;

    let html = '';
    html += '<p class="ssh-popover-hint">Device must be on the tailnet; host must have SSH enabled.</p>';
    if (!mobileOs) {
      html += '<label class="ssh-popover-label" for="ssh-user-input">Username</label>' +
        '<input id="ssh-user-input" class="ssh-user-input" type="text" autocomplete="username" spellcheck="false" ' +
        'maxlength="32" value="' + esc(saved) + '" placeholder="user" />';
    }
    const openBtn = canOpen
      ? '<button type="button" class="btn ssh-action" data-ssh-act="open">Open SSH</button>'
      : '<button type="button" class="btn ssh-action" data-ssh-act="open" disabled title="' +
        esc(mobileOs ? 'SSH not available on this device type' : 'Host is offline') + '">Open SSH</button>';
    const copyBtn = '<button type="button" class="btn btn-ghost ssh-action" data-ssh-act="copy">Copy command</button>';
    html += '<div class="ssh-popover-actions">' + (copyFirst ? (copyBtn + openBtn) : (openBtn + copyBtn)) + '</div>';
    if (mobileOs) {
      html += '<p class="ssh-popover-hint">This host OS only supports copying the address/command.</p>';
    }
    pop.innerHTML = html;
    document.body.appendChild(pop);
    activePopover = pop;
    document.addEventListener('keydown', onDocKey, true);
    document.addEventListener('pointerdown', onDocPointer, true);

    const rect = anchor.getBoundingClientRect();
    const pw = Math.min(320, window.innerWidth - 16);
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    if (left < 8) left = 8;
    if (top + 220 > window.innerHeight && rect.top > 220) top = rect.top - 8 - 200;
    pop.style.width = pw + 'px';
    pop.style.left = left + 'px';
    pop.style.top = Math.max(8, top) + 'px';

    const input = pop.querySelector('#ssh-user-input');
    if (input) {
      input.focus();
      input.select();
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          pop.querySelector('[data-ssh-act="open"]')?.click();
        }
      });
    } else {
      pop.querySelector('[data-ssh-act="copy"]')?.focus();
    }

    pop.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-ssh-act]');
      if (!btn || btn.disabled) return;
      ev.preventDefault();
      const act = btn.getAttribute('data-ssh-act');
      const user = input ? String(input.value || '').trim() : (saved || 'user');
      if (act === 'open') {
        if (!isValidUsername(user)) {
          announce('Enter a valid username');
          if (input) input.focus();
          return;
        }
        saveUsername(ctx.nodeId, user);
        launchSsh(user, parsed);
        closePopover();
        return;
      }
      if (act === 'copy') {
        const u = isValidUsername(user) ? user : (saved || '');
        if (!isValidUsername(u)) {
          announce('Enter a valid username to copy');
          if (input) input.focus();
          return;
        }
        saveUsername(ctx.nodeId, u);
        const cmd = buildSshCommand(u, parsed);
        copyText(cmd).then((ok) => announce(ok ? 'Copied ' + cmd : 'Could not copy'));
      }
    });
  }

  function handleIpClick(ev, ctx) {
    ev.preventDefault();
    ev.stopPropagation();
    const parsed = ctx.parsed;
    if (!parsed) return;
    const mobileOs = isMobileOs(ctx.os);
    const saved = loadUsername(ctx.nodeId);
    // Saved user + SSH-capable + online → launch immediately
    if (saved && !mobileOs && ctx.online !== false) {
      launchSsh(saved, parsed);
      return;
    }
    openPopover(ev.currentTarget, ctx);
  }

  function handleMenuClick(ev, ctx) {
    ev.preventDefault();
    ev.stopPropagation();
    openPopover(ev.currentTarget, ctx);
  }

  /**
   * Render IP control HTML. Caller must call bindRoot(el) after insert.
   */
  function renderIpControl(opts) {
    opts = opts || {};
    const esc = hooks.esc;
    const nodeId = String(opts.nodeId || '');
    const addresses = asArray(opts.addresses);
    if (!addresses.length && opts.ip) addresses.push(opts.ip);
    const parsed = normalizeReportedIp(opts.ip, addresses.length ? addresses : null);
    if (!parsed) {
      return '<span class="mono ssh-ip-plain">' + esc(opts.ip || '—') + '</span>';
    }
    const mobileOs = isMobileOs(opts.os);
    const online = opts.online !== false;
    const saved = loadUsername(nodeId);
    const attrs =
      ' data-ssh-root="1"' +
      ' data-ssh-node="' + esc(nodeId) + '"' +
      ' data-ssh-ip="' + esc(parsed.ip) + '"' +
      ' data-ssh-os="' + esc(opts.os || '') + '"' +
      ' data-ssh-online="' + (online ? '1' : '0') + '"' +
      ' data-ssh-addrs="' + esc(addresses.join(',')) + '"';

    if (mobileOs) {
      // Copy-only for phone / Android / tvOS hosts
      return (
        '<span class="ssh-ip-control"' + attrs + '>' +
          '<button type="button" class="ssh-ip-btn mono" data-ssh="copy-ip" title="Copy SSH command" aria-label="Copy SSH for ' + esc(parsed.ip) + '">' +
            esc(parsed.ip) +
          '</button>' +
        '</span>'
      );
    }

    const menu = saved
      ? '<button type="button" class="ssh-ip-menu" data-ssh="menu" aria-label="SSH options for ' + esc(parsed.ip) + '" title="SSH options">▾</button>'
      : '';
    return (
      '<span class="ssh-ip-control"' + attrs + '>' +
        '<button type="button" class="ssh-ip-btn mono" data-ssh="ip" title="' +
          esc(saved ? ('SSH as ' + saved) : 'SSH options') + '" aria-label="' +
          esc(saved ? ('Open SSH to ' + parsed.ip + ' as ' + saved) : ('SSH to ' + parsed.ip)) + '">' +
          esc(parsed.ip) +
        '</button>' +
        menu +
      '</span>'
    );
  }

  function asArray(v) {
    return Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]);
  }

  function ctxFromRoot(root) {
    const addresses = String(root.getAttribute('data-ssh-addrs') || '')
      .split(',').map((s) => s.trim()).filter(Boolean);
    const ip = root.getAttribute('data-ssh-ip') || '';
    const parsed = normalizeReportedIp(ip, addresses.length ? addresses : [ip]);
    return {
      nodeId: root.getAttribute('data-ssh-node') || '',
      ip: ip,
      os: root.getAttribute('data-ssh-os') || '',
      online: root.getAttribute('data-ssh-online') !== '0',
      addresses: addresses,
      parsed: parsed,
    };
  }

  function bindRoot(scope) {
    const roots = (scope || document).querySelectorAll
      ? (scope.matches && scope.matches('[data-ssh-root]') ? [scope] : scope.querySelectorAll('[data-ssh-root]'))
      : [];
    roots.forEach((root) => {
      if (root.dataset.sshBound === '1') return;
      root.dataset.sshBound = '1';
      root.addEventListener('click', (ev) => {
        const t = ev.target.closest('[data-ssh]');
        if (!t || !root.contains(t)) return;
        const ctx = ctxFromRoot(root);
        if (!ctx.parsed) return;
        const act = t.getAttribute('data-ssh');
        if (act === 'menu') {
          handleMenuClick(ev, ctx);
          return;
        }
        if (act === 'copy-ip') {
          ev.preventDefault();
          ev.stopPropagation();
          // Prefer saved user; otherwise open popover to collect username for copy
          const saved = loadUsername(ctx.nodeId);
          if (saved) {
            const cmd = buildSshCommand(saved, ctx.parsed);
            copyText(cmd).then((ok) => announce(ok ? 'Copied ' + cmd : 'Could not copy'));
          } else {
            openPopover(t, ctx);
          }
          return;
        }
        if (act === 'ip') {
          handleIpClick(ev, ctx);
        }
      });
    });
  }

  function init(h) {
    hooks = Object.assign(hooks, h || {});
  }

  const api = {
    init: init,
    isValidUsername: isValidUsername,
    isTailscaleIPv4: isTailscaleIPv4,
    isTailscaleIPv6: isTailscaleIPv6,
    normalizeReportedIp: normalizeReportedIp,
    buildSshUrl: buildSshUrl,
    buildSshCommand: buildSshCommand,
    loadUsername: loadUsername,
    saveUsername: saveUsername,
    clearUsername: clearUsername,
    isMobileOs: isMobileOs,
    renderIpControl: renderIpControl,
    bindRoot: bindRoot,
    closePopover: closePopover,
    launchSsh: launchSsh,
    STORAGE_PREFIX: STORAGE_PREFIX,
  };

  if (root) root.UniFiTailnetSsh = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
