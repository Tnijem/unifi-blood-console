/**
 * Collision-aware topology layout helpers shared by the console UI tests.
 * Exposed on window.UniFiTopology for app.js and automated checks.
 */
(function (root) {
  'use strict';

  function measureLabel(name, kind) {
    // Keep labels short so they fit beside disks without crossing neighbors.
    // Width tracks the ~17px CSS font so collision packing matches rendered glyphs.
    const short = name.length > 16 ? name.slice(0, 15) + '…' : name;
    const w = Math.max(52, Math.min(148, short.length * 8.2 + 14));
    const h = kind && kind !== 'wan' && kind !== 'internet' && kind !== 'tailnet' ? 28 : 18;
    return { text: short, w, h };
  }

  function boxesOverlap(a, b, pad) {
    const p = pad == null ? 3 : pad;
    return !(a.x + a.w + p <= b.x || b.x + b.w + p <= a.x || a.y + a.h + p <= b.y || b.y + b.h + p <= a.y);
  }

  function circleBox(cx, cy, r) {
    return { x: cx - r, y: cy - r, w: r * 2, h: r * 2 };
  }

  /**
   * Place nodes with WAN hub left-center and Tailnet hub right-center (desktop),
   * or a readable stacked list on narrow screens. Returns { placed, width, height, mode, boxes }.
   */
  function layoutTopology(nodes, opts) {
    opts = opts || {};
    const mobile = !!opts.mobile;
    const list = Array.isArray(nodes) ? nodes.slice() : [];
    const wanHubRaw = list.find((n) => n.id === 'wan-hub' || n.kind === 'wan' || n.kind === 'internet')
      || { id: 'wan-hub', name: 'Internet', kind: 'wan', online: true };
    const wanHub = Object.assign({}, wanHubRaw, { name: 'Internet', label: 'Internet' });
    const tnHubRaw = list.find((n) => n.id === 'tailnet-hub' || (n.kind === 'tailnet' && /hub|tailnet/i.test(String(n.name || n.label || ''))))
      || null;
    const tnHub = tnHubRaw ? Object.assign({}, tnHubRaw, { name: 'Tailnet', label: 'Tailnet' }) : null;
    const sites = list.filter((n) => String(n.kind).toLowerCase() === 'site');
    const peers = list.filter((n) => {
      if (tnHub && n.id === tnHub.id) return false;
      if (n.id === wanHub.id) return false;
      const k = String(n.kind).toLowerCase();
      return k === 'tailnet' || k === 'host' || k === 'peer';
    });
    const gateways = list.filter((n) => String(n.kind).toLowerCase() === 'gateway');

    const ensure = Array.isArray(opts.ensureSites) ? opts.ensureSites : [];
    // If the graph already has one site node per Site Manager site, do not add more —
    // id-scheme drift after demo masking previously doubled every site (22 → 44).
    if (!(sites.length >= ensure.length && ensure.length > 0)) {
      ensure.forEach((s) => {
        const id = 'site:' + (s.id || s.siteId || s.hostId);
        const bare = String(s.id || s.siteId || '');
        const hostId = String(s.hostId || '');
        const already = sites.some((n) =>
          n.id === id ||
          n.id === bare ||
          (bare && n.id === 'site:' + bare) ||
          (hostId && String(n.hostId || '') === hostId)
        );
        if (already) return;
        const node = {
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
    const w = 390;
    const rowH = 48;
    const rows = [];
    rows.push({ node: Object.assign({}, wanHub, { name: wanHub.name || 'Internet' }), label: 'Internet / WAN' });
    sites.forEach((n) => rows.push({ node: n }));
    if (tnHub) rows.push({ node: Object.assign({}, tnHub, { name: tnHub.name || 'Tailnet' }) });
    peers.forEach((n) => rows.push({ node: n }));
    // Skip raw gateway hops on phone — sites already represent them
    void gateways;

    const seen = new Set();
    const uniq = [];
    rows.forEach((r) => {
      if (!r.node || !r.node.id || seen.has(r.node.id)) return;
      seen.add(r.node.id);
      uniq.push(r);
    });

    // If extremely long, keep all rows but note overflow count in height (never drop)
    const h = Math.max(360, 20 + uniq.length * rowH + 20);
    const placed = {};
    const boxes = [];
    uniq.forEach((r, i) => {
      const y = 28 + i * rowH;
      const x = 24;
      const radius = (r.node.kind === 'wan' || r.node.kind === 'internet' || r.node.id === 'tailnet-hub') ? 11 : 8;
      placed[r.node.id] = { x, y, node: r.node, labelSide: 'right', mobile: true };
      boxes.push(circleBox(x, y, radius));
      const m = measureLabel(r.label || r.node.name || r.node.id, r.node.kind);
      const labelBox = { x: x + 18, y: y - 8, w: Math.min(m.w, w - x - 28), h: m.h, id: r.node.id, type: 'label', text: m.text };
      boxes.push(labelBox);
      placed[r.node.id].labelBox = labelBox;
    });
    const labeledIds = Object.keys(placed);
    return {
      placed,
      width: w,
      height: h,
      mode: 'mobile',
      boxes,
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id,
      labeledIds: labeledIds,
      unlabeledIds: [],
      visibleCount: uniq.length,
      totalCount: uniq.length
    };
  }

  function layoutDesktop(wanHub, tnHub, sites, peers, gateways, opts) {
    opts = opts || {};
    const siteCount = Math.max(sites.length, 1);
    const peerCount = Math.max(peers.length, 0);
    // Keep the canvas near typical panel widths so CSS ~17px labels still
    // render ≥10px after SVG scaling at 850–1440 viewports (avoid a 1600-wide
    // viewBox that shrinks type below the readability floor). Small fleets get
    // a bit more width so every label can sit beside its disk.
    const w = siteCount <= 24
      ? Math.max(1040, Math.min(1240, 1000 + siteCount * 8 + peerCount * 6))
      : Math.max(980, Math.min(1180, 920 + Math.min(siteCount, 28) * 6 + Math.min(peerCount, 14) * 4));
    // Tall enough that each site can keep a beside-node label without a thin arc.
    const labelRows = Math.max(siteCount, peerCount) + 2;
    const h = siteCount > 28
      ? Math.max(880, Math.min(1500, 96 + labelRows * 34))
      : Math.max(680, Math.min(920, 72 + labelRows * 30));
    const placed = {};
    const boxes = [];

    // Hubs farther apart so each cluster can fill its half of the panel.
    const wanX = w * 0.42;
    const tnX = w * 0.72;
    const cy = h * 0.50;
    placed[wanHub.id] = { x: wanX, y: cy, node: wanHub, labelSide: 'top' };
    boxes.push(circleBox(wanX, cy, 16));
    if (tnHub) {
      placed[tnHub.id] = { x: tnX, y: cy, node: tnHub, labelSide: 'top' };
      boxes.push(circleBox(tnX, cy, 16));
    }

    placeOnArcs(sites, wanX, cy, w, h, 'left', placed, boxes);
    if (tnHub) placeOnArcs(peers, tnX, cy, w, h, 'right', placed, boxes);
    else placeOnArcs(peers, w * 0.72, cy, w, h, 'right', placed, boxes);

    // Gateways are usually collapsed into sites; only place leftovers away from labels
    gateways.forEach((g, i) => {
      if (placed[g.id]) return;
      const t = gateways.length <= 1 ? 0.5 : i / (gateways.length - 1);
      const ang = Math.PI * 0.25 + t * Math.PI * 0.5;
      const px = wanX + Math.cos(ang) * 55;
      const py = cy + Math.sin(ang) * 55;
      placed[g.id] = { x: px, y: py, node: g, labelSide: 'bottom' };
      boxes.push(circleBox(px, py, 6));
    });

    const showAll = !!opts.showAllLabels;
    const labelResult = placeLabels(placed, boxes, w, h, {
      showAllLabels: showAll,
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id
    });

    return {
      placed,
      width: w,
      height: h,
      mode: 'desktop',
      boxes: boxes.concat(labelResult.boxes || []),
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id,
      labeledIds: labelResult.labeledIds || [],
      unlabeledIds: labelResult.unlabeledIds || [],
      visibleCount: Object.keys(placed).length,
      totalCount: Object.keys(placed).length
    };
  }

  function placeOnArcs(nodes, cx, cy, w, h, side, placed, boxes) {
    if (!nodes.length) return;

    // Left (sites): multi-column grid filling the half — not a thin crescent in empty space.
    if (side === 'left') {
      const cols = nodes.length > 28 ? 4 : nodes.length > 18 ? 3 : nodes.length > 8 ? 2 : 1;
      const perCol = Math.ceil(nodes.length / cols);
      const xRight = cx - 48;
      const xLeft = Math.max(120, xRight - Math.max(220, w * 0.34));
      const yTop = 56;
      const yBot = h - 56;
      nodes.forEach((n, i) => {
        const col = Math.floor(i / perCol);
        const row = i % perCol;
        const colCount = Math.min(perCol, nodes.length - col * perCol);
        const x = cols === 1
          ? (xLeft + xRight) / 2
          : xLeft + (col / (cols - 1)) * (xRight - xLeft);
        let y = colCount === 1
          ? cy
          : yTop + (row / (colCount - 1)) * (yBot - yTop);
        // Stagger alternate columns slightly so disks don't form a rigid lattice.
        if (col % 2 === 1) y += Math.min(14, (yBot - yTop) / (colCount * 4));
        let px = x;
        let py = y;
        let tries = 0;
        while (tries < 14) {
          const disk = circleBox(px, py, 12);
          const hit = boxes.some((o) => o.type !== 'label' && boxesOverlap(disk, o, 8));
          if (!hit) break;
          py += (tries % 2 === 0 ? 1 : -1) * (10 + tries * 4);
          tries++;
        }
        px = Math.max(72, Math.min(cx - 36, px));
        py = Math.max(56, Math.min(h - 56, py));
        placed[n.id] = { x: px, y: py, node: n, labelSide: 'left' };
        boxes.push(circleBox(px, py, 11));
      });
      return;
    }

    // Right (peers): open arc toward the right edge.
    const maxRx = Math.max(160, Math.min(w - cx - 120, w * 0.30));
    const maxRy = Math.min(h * 0.48, Math.max(200, nodes.length * 22));
    const rings = nodes.length > 14 ? 3 : nodes.length > 7 ? 2 : 1;
    const perRing = Math.ceil(nodes.length / rings);
    nodes.forEach((n, i) => {
      const ring = Math.floor(i / perRing);
      const idx = i % perRing;
      const count = Math.min(perRing, nodes.length - ring * perRing);
      const ringT = rings <= 1 ? 1 : ring / (rings - 1);
      const rx = maxRx * (0.42 + ringT * 0.58);
      const ry = maxRy * (0.58 + ringT * 0.42);
      const t = count === 1 ? 0.5 : idx / (count - 1);
      const ang = -Math.PI / 2 + 0.28 + t * (Math.PI - 0.56);
      let px = cx + Math.cos(ang) * rx;
      let py = cy + Math.sin(ang) * ry;
      let tries = 0;
      while (tries < 14) {
        const disk = circleBox(px, py, 12);
        const hit = boxes.some((o) => o.type !== 'label' && boxesOverlap(disk, o, 8));
        if (!hit) break;
        py += (tries % 2 === 0 ? 1 : -1) * (12 + tries * 5);
        px += 6;
        tries++;
      }
      px = Math.max(cx + 36, Math.min(w - 72, px));
      py = Math.max(56, Math.min(h - 56, py));
      placed[n.id] = { x: px, y: py, node: n, labelSide: 'right' };
      boxes.push(circleBox(px, py, 11));
    });
  }

  function isOwnDisk(o, p) {
    const own = circleBox(p.x, p.y, 14);
    return Math.abs(o.x - own.x) < 0.5 && Math.abs(o.y - own.y) < 0.5;
  }

  function labelCollides(box, obstacleBoxes, labels, p, gap) {
    for (let i = 0; i < obstacleBoxes.length; i++) {
      const o = obstacleBoxes[i];
      if (o.type === 'label') continue;
      if (isOwnDisk(o, p)) continue;
      if (boxesOverlap(box, o, 2)) return true;
    }
    for (let i = 0; i < labels.length; i++) {
      if (boxesOverlap(box, labels[i], gap)) return true;
    }
    return false;
  }

  function preferredLabelOrigin(e, w, h) {
    const m = e.m;
    const side = e.side;
    let x;
    let y = e.p.y - m.h / 2;
    if (side === 'left') {
      x = Math.max(4, e.p.x - m.w - 12);
    } else if (side === 'right') {
      x = Math.min(w - m.w - 4, e.p.x + 12);
    } else if (side === 'top') {
      x = Math.max(4, Math.min(w - m.w - 4, e.p.x - m.w / 2));
      y = Math.max(4, e.p.y - m.h - 10);
    } else {
      x = Math.max(4, Math.min(w - m.w - 4, e.p.x - m.w / 2));
      y = Math.min(h - m.h - 4, e.p.y + 12);
    }
    y = Math.max(4, Math.min(h - m.h - 4, y));
    return { x: x, y: y };
  }

  function nodePriority(n, wanHubId, tnHubId) {
    if (!n) return 0;
    if (n.id === wanHubId || n.id === tnHubId || n.kind === 'wan' || n.kind === 'internet') return 100;
    if (n.online === false || n.sev === 'crit' || n.status === 'offline') return 80;
    if (n.sev === 'warn') return 60;
    if (n.kind === 'site') return 40;
    if (n.kind === 'tailnet' || n.kind === 'peer' || n.kind === 'host') return 30;
    return 10;
  }

  function placeLabels(placed, obstacleBoxes, w, h, opts) {
    // Pack labels into per-side vertical slots so each stays beside its node.
    // Avoids the thin-arc failure mode where collision resolve slides labels away.
    opts = opts || {};
    const showAll = !!opts.showAllLabels;
    const gap = 2;
    const allItems = Object.keys(placed).map((id) => {
      const p = placed[id];
      const n = p.node;
      const m = measureLabel(n.name || n.label || id, n.kind);
      return {
        id: id,
        p: p,
        m: m,
        side: p.labelSide || 'right',
        priority: nodePriority(n, opts.wanHubId, opts.tnHubId),
        hub: id === opts.wanHubId || id === opts.tnHubId || (n && (n.kind === 'wan' || n.kind === 'internet'))
      };
    });

    // Density budget: keep hubs + problem nodes labeled; leave healthy unlabeled
    // when the fleet is too large for ~10px readable labels without overlap.
    const siteLike = allItems.filter((e) => e.p.node && String(e.p.node.kind).toLowerCase() === 'site');
    const peerLike = allItems.filter((e) => {
      const k = e.p.node && String(e.p.node.kind).toLowerCase();
      return k === 'tailnet' || k === 'peer' || k === 'host';
    });
    const dense = siteLike.length >= 28 || (siteLike.length + peerLike.length) >= 40;
    let items = allItems;
    const unlabeledIds = [];
    const labeledIds = [];
    if (!showAll && dense) {
      items = allItems.filter((e) => {
        if (e.hub || e.priority >= 60) {
          labeledIds.push(e.id);
          return true;
        }
        unlabeledIds.push(e.id);
        e.p.labelBox = null;
        return false;
      });
    } else {
      allItems.forEach((e) => labeledIds.push(e.id));
    }

    function hitsForeignDisk(box, p) {
      for (let i = 0; i < obstacleBoxes.length; i++) {
        const o = obstacleBoxes[i];
        if (o.type === 'label') continue;
        if (isOwnDisk(o, p)) continue;
        if (boxesOverlap(box, o, 6)) return true;
      }
      return false;
    }

    function packSide(sideItems, side) {
      if (!sideItems.length) return [];
      // Start at each node's preferred y, then separate overlaps with minimal drift.
      const boxes = sideItems.map((e) => {
        const x = side === 'left'
          ? Math.max(4, e.p.x - e.m.w - 12)
          : Math.min(w - e.m.w - 4, e.p.x + 12);
        const y = Math.max(4, Math.min(h - e.m.h - 4, e.p.y - e.m.h / 2));
        return {
          e: e,
          box: { x: x, y: y, w: e.m.w, h: e.m.h, id: e.id, type: 'label', text: e.m.text },
          idealY: y
        };
      });
      boxes.sort((a, b) => a.idealY - b.idealY || a.e.p.y - b.e.p.y);

      for (let iter = 0; iter < 80; iter++) {
        let moved = false;
        boxes.sort((a, b) => a.box.y - b.box.y);
        for (let i = 0; i < boxes.length - 1; i++) {
          const a = boxes[i];
          const b = boxes[i + 1];
          const need = a.box.y + a.box.h + gap;
          if (b.box.y >= need) continue;
          const overlap = need - b.box.y;
          // Split the push so both stay nearer their nodes
          const pushA = Math.min(overlap / 2, Math.max(0, a.box.y - 4));
          a.box.y -= pushA;
          b.box.y = a.box.y + a.box.h + gap;
          if (b.box.y + b.box.h > h - 4) {
            b.box.y = h - 4 - b.box.h;
            a.box.y = Math.max(4, b.box.y - gap - a.box.h);
          }
          moved = true;
        }
        // Pull each box toward its idealY when free
        for (let i = 0; i < boxes.length; i++) {
          const it = boxes[i];
          const prev = it.box.y;
          const step = it.box.y < it.idealY ? Math.min(4, it.idealY - it.box.y) : -Math.min(4, it.box.y - it.idealY);
          if (!step) continue;
          it.box.y = Math.max(4, Math.min(h - it.box.h - 4, it.box.y + step));
          const hitPrev = i > 0 && it.box.y < boxes[i - 1].box.y + boxes[i - 1].box.h + gap;
          const hitNext = i < boxes.length - 1 && it.box.y + it.box.h + gap > boxes[i + 1].box.y;
          if (hitPrev || hitNext) it.box.y = prev;
          else if (it.box.y !== prev) moved = true;
        }
        if (!moved) break;
      }

      boxes.forEach((it) => {
        // Keep x beside the node (max 34px gap)
        if (side === 'left') {
          const eg = it.e.p.x - (it.box.x + it.box.w);
          if (eg > 34 || eg < 6) it.box.x = Math.max(2, it.e.p.x - 12 - it.box.w);
        } else {
          const eg = it.box.x - it.e.p.x;
          if (eg > 34 || eg < 6) it.box.x = Math.min(w - it.box.w - 2, it.e.p.x + 12);
        }
        let guard = 0;
        while (guard < 16 && hitsForeignDisk(it.box, it.e.p)) {
          if (side === 'left') it.box.x = Math.max(2, it.box.x - 3);
          else it.box.x = Math.min(w - it.box.w - 2, it.box.x + 3);
          const eg = side === 'left' ? (it.e.p.x - (it.box.x + it.box.w)) : (it.box.x - it.e.p.x);
          if (eg > 34) {
            it.box.w = Math.max(36, it.box.w - 8);
            it.box.x = side === 'left' ? Math.max(2, it.e.p.x - 12 - it.box.w) : Math.min(w - it.box.w - 2, it.e.p.x + 12);
            if (it.box.text && it.box.text.length > 7) {
              it.box.text = it.box.text.replace(/…$/, '').slice(0, Math.max(5, it.box.text.length - 2)) + '…';
            }
          }
          guard++;
        }
        it.e.p.labelBox = it.box;
      });
      return boxes.map((it) => it.box);
    }

    const left = items.filter((e) => e.side === 'left');
    const right = items.filter((e) => e.side === 'right');
    const other = items.filter((e) => e.side !== 'left' && e.side !== 'right');
    let boxes = [].concat(packSide(left, 'left') || [], packSide(right, 'right') || []);

    other.forEach((e) => {
      const prefer = preferredLabelOrigin(e, w, h);
      let box = {
        x: prefer.x,
        y: prefer.y,
        w: e.m.w,
        h: e.m.h,
        id: e.id,
        type: 'label',
        text: e.m.text
      };
      let guard = 0;
      while (guard < 24 && (hitsForeignDisk(box, e.p) || boxes.some((o) => boxesOverlap(box, o, gap)))) {
        box.y = Math.max(2, Math.min(h - box.h - 2, box.y + (guard % 2 === 0 ? 1 : -1) * (6 + guard)));
        guard++;
      }
      e.p.labelBox = box;
      boxes.push(box);
    });

    // If packed labels still collide, drop lowest-priority first. showAll still
    // resolves hard overlaps so the map stays readable; it just starts with a
    // fuller label set before culling.
    let guard = 0;
    while (guard < 80) {
      const hit = labelBoxesIntersect(boxes);
      if (!hit) break;
      const drop = [hit.a, hit.b].sort((a, b) => {
        const pa = allItems.find((e) => e.id === a.id);
        const pb = allItems.find((e) => e.id === b.id);
        return (pa ? pa.priority : 0) - (pb ? pb.priority : 0);
      })[0];
      if (!drop || !drop.id) break;
      const victim = allItems.find((e) => e.id === drop.id);
      if (victim && victim.hub) {
        // Never drop a hub — drop the other if possible
        const other = drop.id === hit.a.id ? hit.b : hit.a;
        const otherVictim = allItems.find((e) => e.id === other.id);
        if (!otherVictim || otherVictim.hub) break;
        boxes = boxes.filter((b) => b.id !== other.id);
        otherVictim.p.labelBox = null;
        unlabeledIds.push(other.id);
        const ix = labeledIds.indexOf(other.id);
        if (ix >= 0) labeledIds.splice(ix, 1);
      } else {
        boxes = boxes.filter((b) => b.id !== drop.id);
        if (victim) {
          victim.p.labelBox = null;
          unlabeledIds.push(drop.id);
          const ix = labeledIds.indexOf(drop.id);
          if (ix >= 0) labeledIds.splice(ix, 1);
        }
      }
      guard++;
    }

    return { boxes: boxes, labeledIds: labeledIds, unlabeledIds: unlabeledIds };
  }

  function labelBoxesIntersect(boxes) {
    const labels = (boxes || []).filter((b) => b.type === 'label');
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        if (boxesOverlap(labels[i], labels[j], 1)) {
          return { a: labels[i], b: labels[j] };
        }
      }
    }
    return null;
  }

  root.UniFiTopology = {
    layoutTopology,
    boxesOverlap,
    labelBoxesIntersect,
    measureLabel
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.UniFiTopology;
  }
})(typeof window !== 'undefined' ? window : global);
