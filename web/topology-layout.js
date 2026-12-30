/**
 * Collision-aware topology layout helpers shared by the console UI tests.
 * Desktop: column grid of site cells (node + beside label) left of Internet,
 * Tailnet hosts in columns right of Tailnet. Links route via gutters/buses
 * so they never cross labels. Mobile: stacked list.
 */
(function (root) {
  'use strict';

  var DISK_R = 10;
  var HUB_R = 14;
  var LABEL_GAP = 10; // ≥6px between label edge and own disk
  var ROW_GAP = 6;
  var COL_GAP = 14;
  var PAD = 14;
  var BUS_GUTTER = 28; // vertical bus clearance from hubs / columns / hub labels
  var LABEL_CHARS = 28; // show up to ~28 characters before ellipsis

  function measureLabel(name, kind) {
    var raw = String(name || '');
    var short = raw.length > LABEL_CHARS ? raw.slice(0, LABEL_CHARS - 1) + '…' : raw;
    // ~7.1px per glyph at 12px type when viewBox ≈ panel width
    var w = Math.max(48, Math.min(210, short.length * 7.1 + 8));
    var hub = kind === 'wan' || kind === 'internet' || kind === 'tailnet';
    var h = hub ? 16 : 16;
    return { text: short, fullText: raw, w: w, h: h };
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
    var w = DISK_R * 2 + LABEL_GAP + labelW + 4;
    var h = Math.max(DISK_R * 2, 18) + ROW_GAP;
    return { w: w, h: h };
  }

  function pointInBox(px, py, box, pad) {
    var p = pad == null ? 1 : pad;
    return px >= box.x - p && px <= box.x + box.w + p &&
      py >= box.y - p && py <= box.y + box.h + p;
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
      var radius = hub ? HUB_R : DISK_R;
      placed[r.node.id] = { x: x, y: y, node: r.node, labelSide: 'right', mobile: true };
      boxes.push(circleBox(x, y, radius));
      // Full name on phone — no ellipsis truncation
      var full = r.label || r.node.name || r.node.id;
      var labelBox = {
        x: x + radius + LABEL_GAP,
        y: y - 7,
        w: Math.min(320, w - x - radius - LABEL_GAP - 12),
        h: 18,
        id: r.node.id,
        type: 'label',
        text: full,
        fullText: full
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
      panelAspect: w / h,
      buses: null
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

    // Measure widest site / peer label (~28 chars) to size columns
    var maxSiteLabelW = 96;
    sortedSites.forEach(function (n) {
      maxSiteLabelW = Math.max(maxSiteLabelW, measureLabel(n.name || n.id, 'site').w);
    });
    var maxPeerLabelW = 72;
    sortedPeers.forEach(function (n) {
      maxPeerLabelW = Math.max(maxPeerLabelW, measureLabel(n.name || n.id, 'tailnet').w);
    });

    var siteCell = cellSize(maxSiteLabelW);
    var peerCell = cellSize(maxPeerLabelW);
    // Reserve longest host label + 16px padding so labels never run off the right edge
    var PEER_LABEL_PAD = 16;
    var peerLabelReserve = maxPeerLabelW + PEER_LABEL_PAD;

    // Push hubs right so site columns claim the former empty mid-panel strip.
    // Tight hub corridor (~10% of width); sites own most of the left/center.
    // Peer disks must sit far enough left that disk + gap + label + pad ≤ panel.
    var wanX = panelW * 0.70;
    var tnX = panelW * 0.80;
    var siteLeft = PAD;

    function peerGeometry(wan, tn) {
      var pBus = tn + HUB_R + BUS_GUTTER;
      var pLeft = pBus + BUS_GUTTER;
      // Rightmost allowed peer disk center so its label (+ pad) stays in-panel
      var maxDiskX = panelW - PEER_LABEL_PAD - maxPeerLabelW - LABEL_GAP - DISK_R;
      // If the first peer column would place disks past maxDiskX, shift hubs left
      var diskAtLeft = pLeft + DISK_R + 2;
      return {
        peerBusX: pBus,
        peerLeft: pLeft,
        maxDiskX: maxDiskX,
        overflow: diskAtLeft - maxDiskX
      };
    }

    var geom = peerGeometry(wanX, tnX);
    if (geom.overflow > 0) {
      // Steal from spare between the first site column and its bus (common at 1024)
      var shift = Math.ceil(geom.overflow + 2);
      var siteBusX0 = wanX - HUB_R - BUS_GUTTER;
      var siteRight0 = siteBusX0 - BUS_GUTTER;
      var spare = Math.max(0, siteRight0 - siteLeft - siteCell.w - 8);
      var take = Math.min(shift, spare + Math.max(0, panelW * 0.12));
      wanX -= take;
      tnX -= take;
      // Keep a usable hub corridor and left site column
      wanX = Math.max(siteLeft + siteCell.w + BUS_GUTTER * 2 + HUB_R + 40, wanX);
      tnX = Math.max(wanX + HUB_R * 2 + 36, tnX);
      geom = peerGeometry(wanX, tnX);
      // If still overflowing (very long labels / narrow panel), pin peerLeft to fit
      if (geom.overflow > 0) {
        var pinnedLeft = Math.max(geom.peerBusX + 8, geom.maxDiskX - DISK_R - 2);
        geom.peerLeft = Math.min(geom.peerLeft, pinnedLeft);
        geom.overflow = 0;
      }
    }

    // Bus gutter between rightmost site disks and the Internet hub
    var siteBusX = wanX - HUB_R - BUS_GUTTER;
    var siteRight = siteBusX - BUS_GUTTER; // columns end left of the bus
    var siteSpan = Math.max(siteCell.w, siteRight - siteLeft);
    var minPitch = siteCell.w + COL_GAP;
    var leftBudget = siteSpan;

    var peerBusX = geom.peerBusX;
    var peerLeft = geom.peerLeft;
    var peerRight = panelW - PEER_LABEL_PAD;
    var rightBudget = Math.max(peerCell.w, Math.min(peerCell.w, geom.maxDiskX + DISK_R - peerLeft + peerLabelReserve));
    rightBudget = Math.max(peerCell.w * 0.85, peerRight - peerLeft);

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
    // Extra bottom/top margin for trunk buses clear of labels
    var trunkMargin = 28;
    var h = PAD * 2 + contentRows * siteCell.h + trunkMargin * 2 + 24;
    h = Math.max(380, Math.min(1400, h));
    var w = panelW;

    var placed = {};
    var boxes = [];
    var labeledIds = [];
    var unlabeledIds = [];
    var cy = h * 0.50;

    // Hub labels ABOVE the disks, nudged away from site/peer buses so vertical
    // risers never skim the text. Trunks stay at top/bottom margins.
    var hubLabelClearance = LABEL_GAP + 14;
    placed[wanHub.id] = { x: wanX, y: cy, node: wanHub, labelSide: 'top' };
    boxes.push(circleBox(wanX, cy, HUB_R));
    var wanLabel = measureLabel('Internet', 'wan');
    // Keep Internet label fully to the right of the site bus
    var wanLbX = Math.max(siteBusX + 6, wanX - wanLabel.w / 2);
    if (wanLbX + wanLabel.w > wanX + HUB_R + 40) wanLbX = wanX - wanLabel.w / 2;
    var wanLb = {
      x: wanLbX,
      y: cy - HUB_R - hubLabelClearance - wanLabel.h,
      w: wanLabel.w,
      h: wanLabel.h,
      id: wanHub.id,
      type: 'label',
      text: 'Internet',
      fullText: 'Internet'
    };
    placed[wanHub.id].labelBox = wanLb;
    boxes.push(wanLb);
    labeledIds.push(wanHub.id);

    if (tnHub) {
      placed[tnHub.id] = { x: tnX, y: cy, node: tnHub, labelSide: 'top' };
      boxes.push(circleBox(tnX, cy, HUB_R));
      var tnLabel = measureLabel('Tailnet', 'tailnet');
      // Keep Tailnet label fully to the left of the peer bus
      var tnLbX = Math.min(peerBusX - tnLabel.w - 6, tnX - tnLabel.w / 2);
      if (tnLbX < tnX - HUB_R - 40) tnLbX = tnX - tnLabel.w / 2;
      var tnLb = {
        x: tnLbX,
        y: cy - HUB_R - hubLabelClearance - tnLabel.h,
        w: tnLabel.w,
        h: tnLabel.h,
        id: tnHub.id,
        type: 'label',
        text: 'Tailnet',
        fullText: 'Tailnet'
      };
      placed[tnHub.id].labelBox = tnLb;
      boxes.push(tnLb);
      labeledIds.push(tnHub.id);
    }

    var siteTop = PAD + trunkMargin + 8;
    var siteBlockH = siteRows * siteCell.h;
    var usableH = h - PAD * 2 - trunkMargin * 2;
    if (siteBlockH < usableH - 20) {
      siteTop = PAD + trunkMargin + Math.max(0, (usableH - siteBlockH) / 2);
    }

    var canNameAllHealthy = showAll ||
      sortedSites.length <= 22 ||
      (sortedSites.length <= 51 && w >= 820) ||
      (siteRows * siteCell.h <= usableH);

    sortedSites.forEach(function (n, i) {
      var col = Math.floor(i / siteRows);
      var row = i % siteRows;
      if (col >= siteCols) {
        col = siteCols - 1;
        row = siteRows - 1;
      }
      var cellX = siteLeft + col * siteColPitch;
      var cellY = siteTop + row * siteCell.h;
      var diskX = cellX + siteCell.w - DISK_R - 2;
      var diskY = cellY + siteCell.h / 2 - ROW_GAP / 2;
      placed[n.id] = { x: diskX, y: diskY, node: n, labelSide: 'left', col: col, row: row };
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
          text: m.text,
          fullText: m.fullText
        };
        if (lb.x < cellX) {
          lb.w = Math.max(48, diskX - DISK_R - LABEL_GAP - cellX);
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

    var peerColPitch = peerCols <= 1 ? 0 : Math.max(peerCell.w + COL_GAP, (rightBudget - peerCell.w) / (peerCols - 1));
    var peerTop = PAD + trunkMargin + 8;
    var peerBlockH = peerRows * peerCell.h;
    if (peerBlockH < usableH - 20) {
      peerTop = PAD + trunkMargin + Math.max(0, (usableH - peerBlockH) / 2);
    }

    sortedPeers.forEach(function (n, i) {
      var col = Math.floor(i / peerRows);
      if (col >= peerCols) col = peerCols - 1;
      var row = i % peerRows;
      var cellX = peerLeft + col * peerColPitch;
      var cellY = peerTop + row * peerCell.h;
      var diskX = cellX + DISK_R + 2;
      // Keep host labels inside the panel: disk + gap + label + pad ≤ panelW
      var m = measureLabel(n.name || n.id, 'tailnet');
      var maxDisk = panelW - PEER_LABEL_PAD - m.w - LABEL_GAP - DISK_R;
      if (diskX > maxDisk) diskX = maxDisk;
      var diskY = cellY + peerCell.h / 2 - ROW_GAP / 2;
      placed[n.id] = { x: diskX, y: diskY, node: n, labelSide: 'right', col: col, row: row };
      boxes.push(circleBox(diskX, diskY, DISK_R));
      var lb = {
        x: diskX + DISK_R + LABEL_GAP,
        y: diskY - m.h / 2,
        w: m.w,
        h: m.h,
        id: n.id,
        type: 'label',
        text: m.text,
        fullText: m.fullText
      };
      // Final clamp — label right edge must stay in-panel with padding
      if (lb.x + lb.w > panelW - PEER_LABEL_PAD) {
        lb.w = Math.max(40, panelW - PEER_LABEL_PAD - lb.x);
      }
      placed[n.id].labelBox = lb;
      boxes.push(lb);
      labeledIds.push(n.id);
    });

    gateways.forEach(function (g, i) {
      if (placed[g.id]) return;
      var px = wanX + 36 + (i % 3) * 16;
      var py = cy + 48 + Math.floor(i / 3) * 16;
      placed[g.id] = { x: px, y: py, node: g, labelSide: 'bottom', labelBox: null };
      boxes.push(circleBox(px, py, 6));
      unlabeledIds.push(g.id);
    });

    // Trunks sit in the margin bands — clear of every label and hub label
    var trunkYBottom = h - PAD - 10;
    var trunkYTop = PAD + 10;
    // Keep trunks clear of hub labels (above hubs)
    if (wanLb && trunkYTop < wanLb.y + wanLb.h + 6) {
      // top trunk is fine — hub labels are mid-panel; top is PAD+10
    }
    if (wanLb && Math.abs(trunkYBottom - (wanLb.y + wanLb.h)) < 4) {
      trunkYBottom = h - PAD - 8;
    }

    var buses = {
      siteBusX: siteBusX,
      peerBusX: peerBusX,
      trunkYBottom: trunkYBottom,
      trunkYTop: trunkYTop,
      wanX: wanX,
      tnX: tnX,
      wanY: cy,
      tnY: cy,
      siteLeft: siteLeft,
      siteColPitch: siteColPitch,
      siteCellW: siteCell.w,
      siteCols: siteCols,
      peerLeft: peerLeft,
      peerColPitch: peerColPitch,
      peerCellW: peerCell.w,
      peerCols: peerCols
    };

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
      peerCols: peerCols,
      buses: buses
    };
  }

  /**
   * Orthogonal bus route: stub → vertical bus → trunk → hub approach.
   * Returns { points: [{x,y},...], d: SVG path string }.
   */
  function routeLink(srcId, dstId, layout) {
    var placed = layout.placed || {};
    var a = placed[srcId];
    var b = placed[dstId];
    if (!a || !b) return null;
    var buses = layout.buses;
    if (!buses || layout.mode === 'mobile') {
      // Straight fallback (mobile / no buses)
      return {
        points: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }],
        d: 'M ' + a.x.toFixed(1) + ' ' + a.y.toFixed(1) + ' L ' + b.x.toFixed(1) + ' ' + b.y.toFixed(1)
      };
    }

    var wanId = layout.wanHubId;
    var tnId = layout.tnHubId;
    var points;

    function isHub(id) {
      return id === wanId || id === tnId;
    }

    // Per-column gutter: sit in the COL_GAP between cells so the stub/riser
    // never crosses the next column's labels.
    function siteGutterX(leaf) {
      var col = leaf.col != null ? leaf.col : 0;
      var cols = buses.siteCols || 1;
      if (col >= cols - 1) return buses.siteBusX;
      var pitch = buses.siteColPitch || 0;
      var cellW = buses.siteCellW || 0;
      var left = buses.siteLeft || 0;
      return left + col * pitch + cellW + Math.max(4, (pitch - cellW) / 2);
    }
    function peerGutterX(leaf) {
      var col = leaf.col != null ? leaf.col : 0;
      var cols = buses.peerCols || 1;
      if (col <= 0) return buses.peerBusX;
      var pitch = buses.peerColPitch || 0;
      var cellW = buses.peerCellW || 0;
      var left = buses.peerLeft || 0;
      // Gutter on the left side of this peer column (toward the hub)
      return left + col * pitch - Math.max(4, (pitch - cellW) / 2);
    }

    // Site (or gw) → Internet: stub to column gutter → down to bottom trunk →
    // across via site bus → up into hub from below (clears hub label).
    if ((srcId === wanId || dstId === wanId) && !(srcId === tnId || dstId === tnId)) {
      var leaf = srcId === wanId ? b : a;
      var hub = srcId === wanId ? a : b;
      var gutterX = siteGutterX(leaf);
      var busX = buses.siteBusX;
      var trunkY = buses.trunkYBottom;
      points = [
        { x: leaf.x, y: leaf.y },
        { x: gutterX, y: leaf.y },
        { x: gutterX, y: trunkY },
        { x: busX, y: trunkY },
        { x: hub.x, y: trunkY },
        { x: hub.x, y: hub.y + HUB_R + 2 }
      ];
    } else if ((srcId === tnId || dstId === tnId) && !(srcId === wanId || dstId === wanId)) {
      // Peer → Tailnet: same bus pattern as sites — column gutter → bottom trunk →
      // into hub from below (never through the Tailnet label above the hub).
      leaf = srcId === tnId ? b : a;
      hub = srcId === tnId ? a : b;
      gutterX = peerGutterX(leaf);
      busX = buses.peerBusX;
      trunkY = buses.trunkYBottom;
      points = [
        { x: leaf.x, y: leaf.y },
        { x: gutterX, y: leaf.y },
        { x: gutterX, y: trunkY },
        { x: busX, y: trunkY },
        { x: hub.x, y: trunkY },
        { x: hub.x, y: hub.y + HUB_R + 2 }
      ];
    } else if (isHub(srcId) && isHub(dstId)) {
      // Hub↔hub along bottom trunk, clear of both hub labels
      trunkY = buses.trunkYBottom;
      points = [
        { x: a.x, y: a.y + HUB_R + 2 },
        { x: a.x, y: trunkY },
        { x: b.x, y: trunkY },
        { x: b.x, y: b.y + HUB_R + 2 }
      ];
    } else {
      // Leaf↔leaf: via the nearer hub bus corridor
      var midY = buses.trunkYBottom;
      var midX = (a.x + b.x) / 2;
      points = [
        { x: a.x, y: a.y },
        { x: a.x, y: midY },
        { x: b.x, y: midY },
        { x: b.x, y: b.y }
      ];
      void midX;
    }

    var d = 'M ' + points[0].x.toFixed(1) + ' ' + points[0].y.toFixed(1);
    for (var i = 1; i < points.length; i++) {
      d += ' L ' + points[i].x.toFixed(1) + ' ' + points[i].y.toFixed(1);
    }
    return { points: points, d: d };
  }

  /** Sample points along a polyline (inclusive ends). */
  function samplePolyline(points, n) {
    if (!points || points.length < 2) return [];
    var segs = [];
    var total = 0;
    for (var i = 0; i < points.length - 1; i++) {
      var dx = points[i + 1].x - points[i].x;
      var dy = points[i + 1].y - points[i].y;
      var len = Math.sqrt(dx * dx + dy * dy);
      segs.push({ len: len, i: i });
      total += len;
    }
    if (total < 1e-6) return [{ x: points[0].x, y: points[0].y }];
    var count = Math.max(2, n || 24);
    var out = [];
    for (var s = 0; s < count; s++) {
      var t = (s / (count - 1)) * total;
      var acc = 0;
      for (var j = 0; j < segs.length; j++) {
        if (acc + segs[j].len >= t || j === segs.length - 1) {
          var local = segs[j].len < 1e-6 ? 0 : (t - acc) / segs[j].len;
          local = Math.max(0, Math.min(1, local));
          var p0 = points[segs[j].i];
          var p1 = points[segs[j].i + 1];
          out.push({
            x: p0.x + (p1.x - p0.x) * local,
            y: p0.y + (p1.y - p0.y) * local
          });
          break;
        }
        acc += segs[j].len;
      }
    }
    return out;
  }

  /**
   * True when any sampled point of the link falls inside a label box
   * (excluding the endpoints' own node labels is NOT done — links must miss all labels).
   */
  function linkCrossesLabels(points, boxes, pad) {
    var labels = (boxes || []).filter(function (b) { return b.type === 'label'; });
    var samples = samplePolyline(points, 32);
    var hits = [];
    samples.forEach(function (pt) {
      labels.forEach(function (lb) {
        if (pointInBox(pt.x, pt.y, lb, pad == null ? 1.5 : pad)) {
          hits.push({ labelId: lb.id, x: pt.x, y: pt.y });
        }
      });
    });
    return hits.length ? hits : null;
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
    var lb = p.labelBox;
    if (p.labelSide === 'left') {
      return p.x - r - (lb.x + lb.w);
    }
    if (p.labelSide === 'right') {
      return lb.x - (p.x + r);
    }
    if (p.labelSide === 'top') {
      return p.y - r - (lb.y + lb.h);
    }
    return lb.y - (p.y + r);
  }

  /** Point along polyline at fraction t∈[0,1] of total length. */
  function pointAlongPolyline(points, t) {
    if (!points || !points.length) return { x: 0, y: 0 };
    if (points.length === 1) return { x: points[0].x, y: points[0].y };
    var segs = [];
    var total = 0;
    for (var i = 0; i < points.length - 1; i++) {
      var dx = points[i + 1].x - points[i].x;
      var dy = points[i + 1].y - points[i].y;
      var len = Math.sqrt(dx * dx + dy * dy);
      segs.push({ len: len, i: i });
      total += len;
    }
    if (total < 1e-6) return { x: points[0].x, y: points[0].y };
    var dist = Math.max(0, Math.min(1, t)) * total;
    var acc = 0;
    for (var j = 0; j < segs.length; j++) {
      if (acc + segs[j].len >= dist || j === segs.length - 1) {
        var local = segs[j].len < 1e-6 ? 0 : (dist - acc) / segs[j].len;
        local = Math.max(0, Math.min(1, local));
        var p0 = points[segs[j].i];
        var p1 = points[segs[j].i + 1];
        return { x: p0.x + (p1.x - p0.x) * local, y: p0.y + (p1.y - p0.y) * local };
      }
      acc += segs[j].len;
    }
    return { x: points[points.length - 1].x, y: points[points.length - 1].y };
  }

  root.UniFiTopology = {
    layoutTopology: layoutTopology,
    boxesOverlap: boxesOverlap,
    labelBoxesIntersect: labelBoxesIntersect,
    measureLabel: measureLabel,
    isProblem: isProblem,
    ownDiskClearance: ownDiskClearance,
    routeLink: routeLink,
    samplePolyline: samplePolyline,
    linkCrossesLabels: linkCrossesLabels,
    pointAlongPolyline: pointAlongPolyline,
    pointInBox: pointInBox,
    LABEL_GAP: LABEL_GAP,
    DISK_R: DISK_R,
    HUB_R: HUB_R,
    LABEL_CHARS: LABEL_CHARS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.UniFiTopology;
  }
})(typeof window !== 'undefined' ? window : global);
