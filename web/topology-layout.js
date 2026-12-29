/**
 * Collision-aware topology layout helpers shared by the console UI tests.
 * Exposed on window.UniFiTopology for app.js and automated checks.
 */
(function (root) {
  'use strict';

  function measureLabel(name, kind) {
    // Keep labels short so they fit in the arc gaps without crossing inner-ring disks.
    const short = name.length > 14 ? name.slice(0, 13) + '…' : name;
    const w = Math.max(40, Math.min(112, short.length * 6.2 + 8));
    const h = kind && kind !== 'wan' && kind !== 'internet' && kind !== 'tailnet' ? 28 : 16;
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
      return layoutMobile(wanHub, tnHub, sites, peers, gateways);
    }
    return layoutDesktop(wanHub, tnHub, sites, peers, gateways);
  }

  function layoutMobile(wanHub, tnHub, sites, peers, gateways) {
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
    return {
      placed,
      width: w,
      height: h,
      mode: 'mobile',
      boxes,
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id,
      visibleCount: uniq.length,
      totalCount: uniq.length
    };
  }

  function layoutDesktop(wanHub, tnHub, sites, peers, gateways) {
    const siteCount = Math.max(sites.length, 1);
    const peerCount = Math.max(peers.length, 0);
    // Fill the panel: grow with node count up through ~40 sites
    const w = Math.max(1100, Math.min(1500, 900 + siteCount * 12 + peerCount * 8));
    // Prefer a readable on-screen height; grow only when the fleet is very dense.
    // CSS max-height on .topology-map scales the SVG down for the Devices page.
    const labelRows = Math.max(siteCount, peerCount) + 2;
    const h = siteCount > 28
      ? Math.max(800, Math.min(1400, 64 + labelRows * 32))
      : Math.max(560, Math.min(760, 40 + labelRows * 28));
    const placed = {};
    const boxes = [];

    const wanX = w * 0.30;
    const tnX = w * 0.70;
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

    const labelBoxes = placeLabels(placed, boxes, w, h);

    return {
      placed,
      width: w,
      height: h,
      mode: 'desktop',
      boxes: boxes.concat(labelBoxes),
      wanHubId: wanHub.id,
      tnHubId: tnHub && tnHub.id,
      visibleCount: Object.keys(placed).length,
      totalCount: Object.keys(placed).length
    };
  }

  function placeOnArcs(nodes, cx, cy, w, h, side, placed, boxes) {
    if (!nodes.length) return;
    // Leave room for beside-node labels (~120–148px). Use a tall ellipse so
    // sites span most of the canvas height — labels can then stay near disks.
    const maxRx = side === 'left'
      ? Math.min(cx - 150, w * 0.22)
      : Math.min(w - cx - 150, w * 0.22);
    const maxRy = Math.min(h * 0.42, Math.max(160, nodes.length * 14));
    const rings = nodes.length > 24 ? 4 : nodes.length > 14 ? 3 : nodes.length > 7 ? 2 : 1;
    const perRing = Math.ceil(nodes.length / rings);
    nodes.forEach((n, i) => {
      const ring = Math.floor(i / perRing);
      const idx = i % perRing;
      const count = Math.min(perRing, nodes.length - ring * perRing);
      const rx = maxRx * (0.42 + ring * (0.5 / Math.max(rings, 1)));
      const ry = maxRy * (0.55 + ring * (0.4 / Math.max(rings, 1)));
      const t = count === 1 ? 0.5 : idx / (count - 1);
      let px;
      let py;
      // Inset the arc ends so nodes never sit on the hub x (leaves room for beside-node labels).
      if (side === 'left') {
        const ang = Math.PI / 2 + 0.18 + t * (Math.PI - 0.36);
        px = cx + Math.cos(ang) * rx;
        py = cy + Math.sin(ang) * ry;
      } else {
        const ang = -Math.PI / 2 + 0.18 + t * (Math.PI - 0.36);
        px = cx + Math.cos(ang) * rx;
        py = cy + Math.sin(ang) * ry;
      }
      // Nudge to avoid landing on another node disk
      let tries = 0;
      while (tries < 12) {
        const disk = circleBox(px, py, 12);
        const hit = boxes.some((o) => o.type !== 'label' && boxesOverlap(disk, o, 6));
        if (!hit) break;
        py += (tries % 2 === 0 ? 1 : -1) * (10 + tries * 4);
        px += side === 'left' ? -4 : 4;
        tries++;
      }
      px = Math.max(56, Math.min(w - 56, px));
      py = Math.max(48, Math.min(h - 48, py));
      placed[n.id] = { x: px, y: py, node: n, labelSide: side === 'left' ? 'left' : 'right' };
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

  function placeLabels(placed, obstacleBoxes, w, h) {
    // Place every label beside its node, then iteratively separate real overlaps
    // while pulling back toward the preferred (node-relative) origin.
    const gap = 1;
    const items = Object.keys(placed).map((id) => {
      const p = placed[id];
      const n = p.node;
      const m = measureLabel(n.name || n.label || id, n.kind);
      const e = { id, p, m, side: p.labelSide || 'right' };
      const prefer = preferredLabelOrigin(e, w, h);
      const box = {
        x: prefer.x,
        y: prefer.y,
        w: m.w,
        h: m.h,
        id: id,
        type: 'label',
        text: m.text
      };
      return { e: e, box: box, preferX: prefer.x, preferY: prefer.y };
    });

    function hitsDisk(it) {
      for (let i = 0; i < obstacleBoxes.length; i++) {
        const o = obstacleBoxes[i];
        if (o.type === 'label') continue;
        if (isOwnDisk(o, it.e.p)) continue;
        // Generous pad — SVG text / scaled disks need slack beyond the layout box
        if (boxesOverlap(it.box, o, 8)) return true;
      }
      return false;
    }

    function clearDisks(it) {
      let guard = 0;
      while (guard < 36 && hitsDisk(it)) {
        // Prefer a small vertical slip first so labels stay beside their node.
        const dy = (guard % 2 === 0 ? 1 : -1) * (6 + Math.floor(guard / 2) * 4);
        const tryY = Math.max(2, Math.min(h - it.box.h - 2, it.preferY + dy));
        const prevY = it.box.y;
        const prevX = it.box.x;
        it.box.y = tryY;
        if (!hitsDisk(it)) { guard++; continue; }
        it.box.y = prevY;
        if (it.e.side === 'left') it.box.x = Math.max(2, it.box.x - 4);
        else if (it.e.side === 'right') it.box.x = Math.min(w - it.box.w - 2, it.box.x + 4);
        else if (it.e.side === 'top') it.box.y = Math.max(2, it.box.y - 5);
        else it.box.y = Math.min(h - it.box.h - 2, it.box.y + 5);
        if (hitsDisk(it) && guard > 12) {
          // Last resort outward slide — still keep preferX as the node-relative origin.
          it.box.x = prevX;
          if (it.e.side === 'left') it.box.x = Math.max(2, it.preferX - (guard - 12) * 5);
          else if (it.e.side === 'right') it.box.x = Math.min(w - it.box.w - 2, it.preferX + (guard - 12) * 5);
        }
        guard++;
      }
    }

    // Clear node disks — do NOT overwrite preferX (must stay node-relative for pull-back).
    items.forEach((it) => clearDisks(it));

    // Separate overlapping label pairs; bias motion toward free vertical space.
    for (let iter = 0; iter < 100; iter++) {
      let moved = false;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          if (!boxesOverlap(a.box, b.box, gap)) continue;
          // Push apart vertically (labels stay on their side of the node in x)
          if (a.box.y <= b.box.y) {
            const mid = (a.box.y + a.box.h + b.box.y) / 2;
            a.box.y = Math.max(2, mid - a.box.h - gap / 2);
            b.box.y = Math.min(h - b.box.h - 2, mid + gap / 2);
          } else {
            const mid = (b.box.y + b.box.h + a.box.y) / 2;
            b.box.y = Math.max(2, mid - b.box.h - gap / 2);
            a.box.y = Math.min(h - a.box.h - 2, mid + gap / 2);
          }
          // If still overlapping (identical y band + x), nudge the one farther from its node outward
          if (boxesOverlap(a.box, b.box, gap)) {
            const da = Math.abs(a.box.y + a.box.h / 2 - a.e.p.y);
            const db = Math.abs(b.box.y + b.box.h / 2 - b.e.p.y);
            const loser = da >= db ? a : b;
            if (loser.e.side === 'left') loser.box.x = Math.max(2, loser.box.x - 8);
            else if (loser.e.side === 'right') loser.box.x = Math.min(w - loser.box.w - 2, loser.box.x + 8);
            else loser.box.y = Math.min(h - loser.box.h - 2, loser.box.y + loser.box.h + gap);
          }
          moved = true;
        }
      }
      if (!moved) break;
    }

    // Pull each label toward its preferred y/x without reintroducing overlaps or disk hits
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      items.forEach((it) => {
        const others = items.filter((o) => o !== it).map((o) => o.box);
        const tryY = it.box.y < it.preferY
          ? Math.min(it.preferY, it.box.y + 3)
          : Math.max(it.preferY, it.box.y - 3);
        if (tryY !== it.box.y) {
          const prev = it.box.y;
          it.box.y = Math.max(2, Math.min(h - it.box.h - 2, tryY));
          if (hitsDisk(it) || others.some((o) => boxesOverlap(it.box, o, gap))) it.box.y = prev;
          else if (it.box.y !== prev) moved = true;
        }
        const tryX = it.box.x < it.preferX
          ? Math.min(it.preferX, it.box.x + 2)
          : Math.max(it.preferX, it.box.x - 2);
        if (tryX !== it.box.x) {
          const prev = it.box.x;
          it.box.x = Math.max(2, Math.min(w - it.box.w - 2, tryX));
          if (hitsDisk(it) || others.some((o) => boxesOverlap(it.box, o, gap))) it.box.x = prev;
          else if (it.box.x !== prev) moved = true;
        }
      });
      if (!moved) break;
    }

    // Final hard guarantee — resolve one overlapping pair at a time until clear.
    let safety = 0;
    while (safety < 600) {
      let pair = null;
      for (let i = 0; i < items.length && !pair; i++) {
        for (let j = i + 1; j < items.length; j++) {
          if (boxesOverlap(items[i].box, items[j].box, gap)) {
            pair = items[i].box.y <= items[j].box.y ? [items[i], items[j]] : [items[j], items[i]];
            break;
          }
        }
      }
      if (!pair) break;
      const upper = pair[0];
      const lower = pair[1];
      const below = upper.box.y + upper.box.h + gap;
      if (below + lower.box.h <= h - 2) {
        lower.box.y = below;
      } else {
        // No vertical room: slide the label farther from the hub on its side.
        if (lower.e.side === 'left') lower.box.x = Math.max(2, lower.box.x - 10);
        else if (lower.e.side === 'right') lower.box.x = Math.min(w - lower.box.w - 2, lower.box.x + 10);
        else lower.box.x = Math.max(2, Math.min(w - lower.box.w - 2, lower.box.x + (safety % 2 === 0 ? 10 : -10)));
        // If still glued at the edge, shorten the box so x-ranges can separate.
        if (boxesOverlap(upper.box, lower.box, gap) && (lower.box.x <= 2.5 || lower.box.x + lower.box.w >= w - 2.5)) {
          lower.box.w = Math.max(36, lower.box.w - 10);
          if (lower.e.side === 'left') lower.box.x = Math.max(2, lower.e.p.x - lower.box.w - 12);
          else if (lower.e.side === 'right') lower.box.x = Math.min(w - lower.box.w - 2, lower.e.p.x + 12);
        }
        // Last ditch: park just above the upper label if they still collide
        if (boxesOverlap(upper.box, lower.box, gap)) {
          lower.box.y = Math.max(2, upper.box.y - lower.box.h - gap);
        }
      }
      safety++;
    }

    // Disk clearance again after label-label resolution may have slid boxes back onto disks
    items.forEach((it) => clearDisks(it));
    // One more label-label pass in case disk clearance caused overlaps
    safety = 0;
    while (safety < 400) {
      let pair = null;
      for (let i = 0; i < items.length && !pair; i++) {
        for (let j = i + 1; j < items.length; j++) {
          if (boxesOverlap(items[i].box, items[j].box, gap)) {
            pair = items[i].box.y <= items[j].box.y ? [items[i], items[j]] : [items[j], items[i]];
            break;
          }
        }
      }
      if (!pair) break;
      const upper = pair[0];
      const lower = pair[1];
      const below = upper.box.y + upper.box.h + gap;
      if (below + lower.box.h <= h - 2) {
        lower.box.y = below;
      } else if (lower.e.side === 'left') {
        lower.box.x = Math.max(2, lower.box.x - 10);
      } else if (lower.e.side === 'right') {
        lower.box.x = Math.min(w - lower.box.w - 2, lower.box.x + 10);
      } else {
        lower.box.x = Math.max(2, Math.min(w - lower.box.w - 2, lower.box.x + (safety % 2 === 0 ? 10 : -10)));
      }
      // Stuck at the canvas edge with shared y — shorten until x-ranges separate.
      if (boxesOverlap(upper.box, lower.box, gap) && (lower.box.x <= 2.5 || lower.box.x + lower.box.w >= w - 2.5)) {
        lower.box.w = Math.max(32, lower.box.w - 14);
        if (lower.e.side === 'left') lower.box.x = Math.max(2, lower.e.p.x - lower.box.w - 12);
        else if (lower.e.side === 'right') lower.box.x = Math.min(w - lower.box.w - 2, lower.e.p.x + 12);
        if (lower.box.text && lower.box.text.length > 6) {
          lower.box.text = lower.box.text.slice(0, Math.max(5, lower.box.text.length - 2)) + '…';
        }
      }
      if (hitsDisk(lower)) clearDisks(lower);
      safety++;
    }

    // Absolute last resort: separate any remaining pair by x (shrink if needed)
    safety = 0;
    while (safety < 200) {
      let pair = null;
      for (let i = 0; i < items.length && !pair; i++) {
        for (let j = i + 1; j < items.length; j++) {
          if (boxesOverlap(items[i].box, items[j].box, gap)) {
            pair = [items[i], items[j]];
            break;
          }
        }
      }
      if (!pair) break;
      const a = pair[0];
      const b = pair[1];
      const left = a.box.x <= b.box.x ? a : b;
      const right = left === a ? b : a;
      right.box.x = left.box.x + left.box.w + gap + 1;
      if (right.box.x + right.box.w > w - 2) {
        const overflow = right.box.x + right.box.w - (w - 2);
        right.box.w = Math.max(32, right.box.w - overflow);
        right.box.x = Math.min(w - right.box.w - 2, left.box.x + left.box.w + gap + 1);
        if (boxesOverlap(left.box, right.box, gap)) {
          left.box.w = Math.max(32, left.box.w - 16);
          right.box.x = left.box.x + left.box.w + gap + 1;
          right.box.w = Math.max(32, Math.min(right.box.w, w - 2 - right.box.x));
        }
      }
      safety++;
    }

    // Final pull toward the node-relative origin when free (fixes detached left column look)
    for (let pass = 0; pass < 50; pass++) {
      let moved = false;
      items.forEach((it) => {
        const others = items.filter((o) => o !== it).map((o) => o.box);
        if (it.box.x === it.preferX && it.box.y === it.preferY) return;
        const stepX = it.box.x < it.preferX ? Math.min(3, it.preferX - it.box.x) : -Math.min(3, it.box.x - it.preferX);
        const stepY = it.box.y < it.preferY ? Math.min(3, it.preferY - it.box.y) : -Math.min(3, it.box.y - it.preferY);
        if (stepX) {
          const prev = it.box.x;
          it.box.x = Math.max(2, Math.min(w - it.box.w - 2, it.box.x + stepX));
          if (hitsDisk(it) || others.some((o) => boxesOverlap(it.box, o, gap))) it.box.x = prev;
          else if (it.box.x !== prev) moved = true;
        }
        if (stepY) {
          const prev = it.box.y;
          it.box.y = Math.max(2, Math.min(h - it.box.h - 2, it.box.y + stepY));
          if (hitsDisk(it) || others.some((o) => boxesOverlap(it.box, o, gap))) it.box.y = prev;
          else if (it.box.y !== prev) moved = true;
        }
      });
      if (!moved) break;
    }

    // Disk clearance one last time after pull-back, then re-separate any label pairs
    items.forEach((it) => clearDisks(it));
    safety = 0;
    while (safety < 300) {
      let pair = null;
      for (let i = 0; i < items.length && !pair; i++) {
        for (let j = i + 1; j < items.length; j++) {
          if (boxesOverlap(items[i].box, items[j].box, gap)) {
            pair = items[i].box.y <= items[j].box.y ? [items[i], items[j]] : [items[j], items[i]];
            break;
          }
        }
      }
      if (!pair) break;
      const upper = pair[0];
      const lower = pair[1];
      const below = upper.box.y + upper.box.h + gap;
      if (below + lower.box.h <= h - 2) {
        lower.box.y = below;
      } else {
        // Prefer vertical park above; else nudge the farther label outward
        const above = upper.box.y - lower.box.h - gap;
        if (above >= 2) lower.box.y = above;
        else if (lower.e.side === 'left') lower.box.x = Math.max(2, lower.box.x - 8);
        else if (lower.e.side === 'right') lower.box.x = Math.min(w - lower.box.w - 2, lower.box.x + 8);
      }
      if (hitsDisk(lower)) {
        const prev = lower.box.y;
        clearDisks(lower);
        // If disk clearance re-collided with upper, push below when possible
        if (boxesOverlap(upper.box, lower.box, gap) && below + lower.box.h <= h - 2) {
          lower.box.y = below;
          if (hitsDisk(lower)) lower.box.y = prev;
        }
      }
      safety++;
    }

    return items.map((it) => {
      it.e.p.labelBox = it.box;
      return it.box;
    });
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
