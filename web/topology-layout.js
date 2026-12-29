/**
 * Collision-aware topology layout helpers shared by the console UI tests.
 * Desktop: column grid of site cells (node + beside label) left of Internet,
 * Tailnet hosts in columns right of Tailnet. Mobile: stacked list.
 */
(function (root) {
  'use strict';

  var DISK_R = 10;
  var HUB_R = 14;
  var LABEL_GAP = 10; // ≥6px between label edge and own disk (DOM glyph bounds need headroom)
  var ROW_GAP = 4;
  var COL_GAP = 10;
  var PAD = 14;

  function measureLabel(name, kind) {
    // Short names; width tracks ~12px rendered type when viewBox ≈ panel width.
    var short = String(name || '').length > 16 ? String(name).slice(0, 15) + '…' : String(name || '');
    var w = Math.max(44, Math.min(132, short.length * 6.8 + 10));
    var hub = kind === 'wan' || kind === 'internet' || kind === 'tailnet';
    var h = hub ? 16 : 16;
    return { text: short, w: w, h: h };
  }

  function boxesOverlap(a, b, pad) {
    var p = pad == null ? 3 : pad;
    return !(a.x + a.w + p <= b.x || b.x + b.w + p <= a.x || a.y + a.h + p <= b.y || b.y + b.h + p <= a.y);
  }

  function circleBox(cx, cy, r) {
    return { x: cx - r, y: cy - r, w: r * 2, h: r * 2 };
  }

  function isProblem(n) {
    if (!n) return false;
    if (n.online === false) return true;
    var sev = String(n.sev || '').toLowerCase();
    if (sev === 'crit' || sev === 'warn') return true;
    var st = String(n.status || '').toLowerCase();
    return st === 'offline' || st === 'down' || st === 'disconnected';
  }

  function sortProblemsFirst(nodes) {
    return nodes.slice().sort(function (a, b) {
      var pa = isProblem(a) ? 0 : 1;
      var pb = isProblem(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      var sa = String(a.name || a.id);
      var sb = String(b.name || b.id);
      return sa.localeCompare(sb);
    });
  }

  function cellSize(labelW) {
    // disk + gap + label on the left (or right for peers)
    var w = DISK_R * 2 + LABEL_GAP + labelW + 4;
    var h = Math.max(DISK_R * 2, 18) + ROW_GAP;
    return { w: w, h: h };
  }

  /**
   * Place nodes with WAN hub left-center and Tailnet hub right-center (desktop),
   * or a readable stacked list on narrow screens.
   */
  function layoutTopology(nodes, opts) {
    opts = opts || {};
    var mobile = !!opts.mobile;
    var list = Array.isArray(nodes) ? nodes.slice() : [];
    var wanHubRaw = list.find(function (n) {
      return n.id === 'wan-hub' || n.kind === 'wan' || n.kind === 'internet';
    }) || { id: 'wan-hub', name: 'Internet', kind: 'wan', online: true };
    var wanHub = Object.assign({}, wanHubRaw, { name: 'Internet', label: 'Internet' });
    var tnHubRaw = list.find(function (n) {
      return n.id === 'tailnet-hub' || (n.kind === 'tailnet' && /hub|tailnet/i.test(String(n.name || n.label || '')));
    }) || null;
    var tnHub = tnHubRaw ? Object.assign({}, tnHubRaw, { name: 'Tailnet', label: 'Tailnet' }) : null;
    var sites = list.filter(function (n) { return String(n.kind).toLowerCase() === 'site'; });
    var peers = list.filter(function (n) {
      if (tnHub && n.id === tnHub.id) return false;
      if (n.id === wanHub.id) return false;
      var k = String(n.kind).toLowerCase();
      return k === 'tailnet' || k === 'host' || k === 'peer';
    });
    var gateways = list.filter(function (n) { return String(n.kind).toLowerCase() === 'gateway'; });

    var ensure = Array.isArray(opts.ensureSites) ? opts.ensureSites : [];
    if (!(sites.length >= ensure.length && ensure.length > 0)) {
      ensure.forEach(function (s) {
        var id = 'site:' + (s.id || s.siteId || s.hostId);
        var bare = String(s.id || s.siteId || '');
        var hostId = String(s.hostId || '');
        var already = sites.some(function (n) {
          return n.id === id ||
            n.id === bare ||
            (bare && n.id === 'site:' + bare) ||
            (hostId && String(n.hostId || '') === hostId);
        });
        if (already) return;
        var node = {
          id: id,
          name: s.name || s.label || id,
          kind: 'site',
          online: s.sev !== 'crit',
          status: s.sev === 'crit' ? 'offline' : 'online',
          hostId: s.hostId || '',
          site: s.name,
          sev: s.sev || 'ok',
          raw: s
        };
        sites.push(node);
        list.push(node);
      });
    }

    if (mobile) {
      return layoutMobile(wanHub, tnHub, sites, peers, gateways, opts);
    }
    return layoutDesktop(wanHub, tnHub, sites, peers, gateways, opts);
  }

  function layoutMobile(wanHub, tnHub, sites, peers, gateways, opts) {
    void opts;
    void gateways;
    var w = 390;
    var rowH = 34;
    var rows = [];
    rows.push({ node: Object.assign({}, wanHub, { name: wanHub.name || 'Internet' }), label: 'Internet / WAN' });
    sortProblemsFirst(sites).forEach(function (n) { rows.push({ node: n }); });
    if (tnHub) rows.push({ node: Object.assign({}, tnHub, { name: tnHub.name || 'Tailnet' }) });
    peers.forEach(function (n) { rows.push({ node: n }); });

    var seen = new Set();
    var uniq = [];
    rows.forEach(function (r) {
      if (!r.node || !r.node.id || seen.has(r.node.id)) return;
      seen.add(r.node.id);
      uniq.push(r);
    });

    var h = Math.max(320, 16 + uniq.length * rowH + 16);
    var placed = {};
    var boxes = [];
    var labeledIds = [];
    uniq.forEach(function (r, i) {
      var y = 24 + i * rowH;
      var x = 22;
      var hub = r.node.kind === 'wan' || r.node.kind === 'internet' || r.node.id === 'tailnet-hub' ||
        r.node.kind === 'tailnet' && /hub|tailnet/i.test(String(r.node.name || ''));
      // Match renderTopology disk radii (hubs 14, sites/peers 10) so clearance holds in the DOM
      var radius = hub ? HUB_R : DISK_R;
      placed[r.node.id] = { x: x, y: y, node: r.node, labelSide: 'right', mobile: true };
      boxes.push(circleBox(x, y, radius));
      var m = measureLabel(r.label || r.node.name || r.node.id, r.node.kind);
      // Label starts ≥6px past the disk edge
      var labelBox = {
        x: x + radius + LABEL_GAP,
        y: y - 7,
        w: Math.min(m.w, w - x - radius - LABEL_GAP - 12),
        h: m.h,
        id: r.node.id,
        type: 'label',
        text: m.text
      };
      boxes.push(labelBox);
      placed[r.node.id].labelBox = labelBox;
      labeledIds.push(r.node.id);
    });
    return {
      placed: placed,
      width: w,
      height: h,
      mode: 'mobile',
      boxes: boxes,
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id,
      labeledIds: labeledIds,
      unlabeledIds: [],
      visibleCount: uniq.length,
      totalCount: uniq.length,
      panelAspect: w / h
    };
  }

  function layoutDesktop(wanHub, tnHub, sites, peers, gateways, opts) {
    opts = opts || {};
    var showAll = !!opts.showAllLabels;
    var panelW = Math.max(720, Math.min(1400, Number(opts.panelWidth) || 1100));

    var sortedSites = sortProblemsFirst(sites);
    var sortedPeers = peers.slice().sort(function (a, b) {
      return String(a.name || a.id).localeCompare(String(b.name || b.id));
    });

    // Measure widest site / peer label to size columns
    var maxSiteLabelW = 64;
    sortedSites.forEach(function (n) {
      maxSiteLabelW = Math.max(maxSiteLabelW, measureLabel(n.name || n.id, 'site').w);
    });
    var maxPeerLabelW = 56;
    sortedPeers.forEach(function (n) {
      maxPeerLabelW = Math.max(maxPeerLabelW, measureLabel(n.name || n.id, 'tailnet').w);
    });

    var siteCell = cellSize(maxSiteLabelW);
    var peerCell = cellSize(maxPeerLabelW);

    // Hubs sit center-left / center-right of the full panel width
    var wanX = panelW * 0.42;
    var tnX = panelW * 0.70;
    var siteRight = wanX - HUB_R - 20;
    var siteLeft = PAD;
    var siteSpan = Math.max(siteCell.w, siteRight - siteLeft);
    var minPitch = siteCell.w + COL_GAP;
    var leftBudget = siteSpan;
    var rightBudget = panelW - tnX - HUB_R - PAD - 12;

    // Columns that fit without cell overlap (pitch ≥ cell width + gap)
    var maxSiteCols = Math.max(1, Math.min(5, Math.floor((leftBudget + COL_GAP) / minPitch)));
    var siteCols = maxSiteCols;
    if (sortedSites.length <= 8) siteCols = 1;
    else if (sortedSites.length <= 14) siteCols = Math.min(2, maxSiteCols);
    else if (sortedSites.length <= 28) siteCols = Math.min(Math.max(2, Math.ceil(sortedSites.length / 12)), maxSiteCols);
    else siteCols = maxSiteCols;
    while (siteCols < maxSiteCols && Math.ceil(sortedSites.length / siteCols) > 14) {
      siteCols += 1;
    }
    var siteRows = Math.max(1, Math.ceil(Math.max(sortedSites.length, 1) / siteCols));
    var siteColPitch = siteCols <= 1 ? 0 : Math.max(minPitch, (siteSpan - siteCell.w) / (siteCols - 1));

    var peerCols = sortedPeers.length > 8 ? 2 : 1;
    peerCols = Math.min(peerCols, Math.max(1, Math.floor((rightBudget + COL_GAP) / (peerCell.w + COL_GAP))));
    if (rightBudget < peerCell.w * 1.5) peerCols = 1;
    var peerRows = Math.max(1, Math.ceil(Math.max(sortedPeers.length, 1) / peerCols));

    var contentRows = Math.max(siteRows, peerRows, 4);
    var h = PAD * 2 + contentRows * siteCell.h + 36;
    h = Math.max(360, Math.min(1200, h));
    var w = panelW;

    var placed = {};
    var boxes = [];
    var labeledIds = [];
    var unlabeledIds = [];
    var cy = h * 0.50;

    placed[wanHub.id] = { x: wanX, y: cy, node: wanHub, labelSide: 'top' };
    boxes.push(circleBox(wanX, cy, HUB_R));
    var wanLabel = measureLabel('Internet', 'wan');
    var wanLb = {
      x: wanX - wanLabel.w / 2,
      y: cy - HUB_R - LABEL_GAP - wanLabel.h,
      w: wanLabel.w,
      h: wanLabel.h,
      id: wanHub.id,
      type: 'label',
      text: 'Internet'
    };
    placed[wanHub.id].labelBox = wanLb;
    boxes.push(wanLb);
    labeledIds.push(wanHub.id);

    if (tnHub) {
      placed[tnHub.id] = { x: tnX, y: cy, node: tnHub, labelSide: 'top' };
      boxes.push(circleBox(tnX, cy, HUB_R));
      var tnLabel = measureLabel('Tailnet', 'tailnet');
      var tnLb = {
        x: tnX - tnLabel.w / 2,
        y: cy - HUB_R - LABEL_GAP - tnLabel.h,
        w: tnLabel.w,
        h: tnLabel.h,
        id: tnHub.id,
        type: 'label',
        text: 'Tailnet'
      };
      placed[tnHub.id].labelBox = tnLb;
      boxes.push(tnLb);
      labeledIds.push(tnHub.id);
    }

    var siteTop = PAD + 28;
    var siteBlockH = siteRows * siteCell.h;
    if (siteBlockH < h - PAD * 2 - 40) {
      siteTop = Math.max(PAD + 28, (h - siteBlockH) / 2);
    }

    // Label budget: always name problems + hubs + all peers.
    // Name all healthy when ≤22, or when showAll, or when columns leave room (≤51 at wide panels).
    // Name all healthy when room: always ≤22, at ≥1024-class widths for ≤51,
    // or when the column grid already leaves a short enough block.
    var canNameAllHealthy = showAll ||
      sortedSites.length <= 22 ||
      (sortedSites.length <= 51 && w >= 820) ||
      (siteRows * siteCell.h <= h - 40);

    sortedSites.forEach(function (n, i) {
      // Fill column-by-column, top-to-bottom, left-to-right (problems already first)
      var col = Math.floor(i / siteRows);
      var row = i % siteRows;
      if (col >= siteCols) {
        col = siteCols - 1;
        row = siteRows - 1;
      }
      var cellX = siteLeft + col * siteColPitch;
      var cellY = siteTop + row * siteCell.h;
      // Disk on the right edge of the cell; label to its left
      var diskX = cellX + siteCell.w - DISK_R - 2;
      var diskY = cellY + siteCell.h / 2 - ROW_GAP / 2;
      placed[n.id] = { x: diskX, y: diskY, node: n, labelSide: 'left' };
      boxes.push(circleBox(diskX, diskY, DISK_R));

      var mustLabel = isProblem(n) || showAll || canNameAllHealthy;
      if (mustLabel) {
        var m = measureLabel(n.name || n.id, 'site');
        var lb = {
          x: diskX - DISK_R - LABEL_GAP - m.w,
          y: diskY - m.h / 2,
          w: m.w,
          h: m.h,
          id: n.id,
          type: 'label',
          text: m.text
        };
        // Keep label inside its cell so it cannot collide with the disk
        if (lb.x < cellX) {
          lb.w = Math.max(36, diskX - DISK_R - LABEL_GAP - cellX);
          lb.x = diskX - DISK_R - LABEL_GAP - lb.w;
        }
        placed[n.id].labelBox = lb;
        boxes.push(lb);
        labeledIds.push(n.id);
      } else {
        placed[n.id].labelBox = null;
        unlabeledIds.push(n.id);
      }
    });

    // Peer columns to the right of Tailnet — all named, evenly spaced in the right budget
    var peerLeft = tnX + HUB_R + 20;
    var peerRight = w - PAD;
    var peerSpan = Math.max(peerCell.w, peerRight - peerLeft);
    var peerColPitch = peerCols <= 1 ? 0 : (peerSpan - peerCell.w) / (peerCols - 1);
    var peerTop = PAD + 28;
    var peerBlockH = peerRows * peerCell.h;
    if (peerBlockH < h - PAD * 2 - 40) {
      peerTop = Math.max(PAD + 28, (h - peerBlockH) / 2);
    }

    sortedPeers.forEach(function (n, i) {
      var col = Math.floor(i / peerRows);
      if (col >= peerCols) col = peerCols - 1;
      var row = i % peerRows;
      var cellX = peerLeft + col * peerColPitch;
      var cellY = peerTop + row * peerCell.h;
      var diskX = cellX + DISK_R + 2;
      var diskY = cellY + peerCell.h / 2 - ROW_GAP / 2;
      placed[n.id] = { x: diskX, y: diskY, node: n, labelSide: 'right' };
      boxes.push(circleBox(diskX, diskY, DISK_R));
      var m = measureLabel(n.name || n.id, 'tailnet');
      var lb = {
        x: diskX + DISK_R + LABEL_GAP,
        y: diskY - m.h / 2,
        w: m.w,
        h: m.h,
        id: n.id,
        type: 'label',
        text: m.text
      };
      placed[n.id].labelBox = lb;
      boxes.push(lb);
      labeledIds.push(n.id);
    });

    // Leftover gateways — tuck near WAN without labels if needed
    gateways.forEach(function (g, i) {
      if (placed[g.id]) return;
      var px = wanX + 40 + (i % 3) * 18;
      var py = cy + 40 + Math.floor(i / 3) * 18;
      placed[g.id] = { x: px, y: py, node: g, labelSide: 'bottom', labelBox: null };
      boxes.push(circleBox(px, py, 6));
      unlabeledIds.push(g.id);
    });

    return {
      placed: placed,
      width: w,
      height: h,
      mode: 'desktop',
      boxes: boxes,
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id,
      labeledIds: labeledIds,
      unlabeledIds: unlabeledIds,
      visibleCount: Object.keys(placed).length,
      totalCount: Object.keys(placed).length,
      panelAspect: w / h,
      siteCols: siteCols,
      peerCols: peerCols
    };
  }

  function labelBoxesIntersect(boxes) {
    var labels = (boxes || []).filter(function (b) { return b.type === 'label'; });
    for (var i = 0; i < labels.length; i++) {
      for (var j = i + 1; j < labels.length; j++) {
        if (boxesOverlap(labels[i], labels[j], 1)) {
          return { a: labels[i], b: labels[j] };
        }
      }
    }
    return null;
  }

  /** Clearance between a label box and its own disk (≥6px required). */
  function ownDiskClearance(placedId, placed, boxes) {
    var p = placed[placedId];
    if (!p || !p.labelBox) return Infinity;
    var r = (p.node && (p.node.kind === 'wan' || p.node.kind === 'internet' || p.node.id === 'tailnet-hub')) ? HUB_R : DISK_R;
    var disk = circleBox(p.x, p.y, r);
    var lb = p.labelBox;
    // Horizontal gap for left/right labels
    if (p.labelSide === 'left') {
      return p.x - r - (lb.x + lb.w);
    }
    if (p.labelSide === 'right') {
      return lb.x - (p.x + r);
    }
    // Top/bottom: vertical gap
    if (p.labelSide === 'top') {
      return p.y - r - (lb.y + lb.h);
    }
    return lb.y - (p.y + r);
  }

  root.UniFiTopology = {
    layoutTopology: layoutTopology,
    boxesOverlap: boxesOverlap,
    labelBoxesIntersect: labelBoxesIntersect,
    measureLabel: measureLabel,
    isProblem: isProblem,
    ownDiskClearance: ownDiskClearance,
    LABEL_GAP: LABEL_GAP,
    DISK_R: DISK_R
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.UniFiTopology;
  }
})(typeof window !== 'undefined' ? window : global);
