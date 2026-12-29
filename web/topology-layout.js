/**
 * Collision-aware topology layout helpers shared by the console UI tests.
 * Exposed on window.UniFiTopology for app.js and automated checks.
 */
(function (root) {
  'use strict';

  function measureLabel(name, kind) {
    const short = name.length > 18 ? name.slice(0, 17) + '…' : name;
    const w = Math.max(48, Math.min(148, short.length * 6.4 + 8));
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
    const wanHub = list.find((n) => n.id === 'wan-hub' || n.kind === 'wan' || n.kind === 'internet')
      || { id: 'wan-hub', name: 'Internet', kind: 'wan', online: true };
    const tnHub = list.find((n) => n.id === 'tailnet-hub' || (n.kind === 'tailnet' && /hub|tailnet/i.test(String(n.name || n.label || ''))))
      || null;
    const sites = list.filter((n) => String(n.kind).toLowerCase() === 'site');
    const peers = list.filter((n) => {
      if (tnHub && n.id === tnHub.id) return false;
      if (n.id === wanHub.id) return false;
      const k = String(n.kind).toLowerCase();
      return k === 'tailnet' || k === 'host' || k === 'peer';
    });
    const gateways = list.filter((n) => String(n.kind).toLowerCase() === 'gateway');

    const ensure = Array.isArray(opts.ensureSites) ? opts.ensureSites : [];
    ensure.forEach((s) => {
      const id = 'site:' + (s.id || s.siteId || s.hostId);
      if (!sites.some((n) => n.id === id || n.id === s.id)) {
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
      }
    });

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
    // Height must fit a left-column of site labels (~28px each) without wrapping into overlaps
    const labelRows = Math.max(siteCount, peerCount) + 2;
    const h = Math.max(520, Math.min(900, 36 + labelRows * 30));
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
    const maxR = side === 'left'
      ? Math.min(cx - 90, h * 0.44)
      : Math.min(w - cx - 90, h * 0.44);
    const rings = nodes.length > 24 ? 4 : nodes.length > 14 ? 3 : nodes.length > 7 ? 2 : 1;
    const perRing = Math.ceil(nodes.length / rings);
    nodes.forEach((n, i) => {
      const ring = Math.floor(i / perRing);
      const idx = i % perRing;
      const count = Math.min(perRing, nodes.length - ring * perRing);
      const radius = maxR * (0.38 + ring * (0.55 / Math.max(rings, 1)));
      const t = count === 1 ? 0.5 : idx / (count - 1);
      let px;
      let py;
      if (side === 'left') {
        const ang = Math.PI / 2 + t * Math.PI;
        px = cx + Math.cos(ang) * radius;
        py = cy + Math.sin(ang) * radius * 0.95;
      } else {
        const ang = -Math.PI / 2 + t * Math.PI;
        px = cx + Math.cos(ang) * radius;
        py = cy + Math.sin(ang) * radius * 0.95;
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
      px = Math.max(48, Math.min(w - 48, px));
      py = Math.max(40, Math.min(h - 40, py));
      placed[n.id] = { x: px, y: py, node: n, labelSide: side === 'left' ? 'left' : 'right' };
      boxes.push(circleBox(px, py, 11));
    });
  }

  function placeLabels(placed, obstacleBoxes, w, h) {
    // Deterministic non-overlapping labels:
    // 1) measure every label
    // 2) split left/right/hub
    // 3) pack each group top-to-bottom with a hard vertical stride
    // 4) grow virtual height if needed (caller already sized generously)
    const labels = [];
    const entries = Object.keys(placed).map((id) => {
      const p = placed[id];
      const n = p.node;
      const m = measureLabel(n.name || n.label || id, n.kind);
      return { id, p, m, side: p.labelSide || 'right' };
    });

    function packGroup(group, side) {
      if (!group.length) return;
      group.sort((a, b) => a.p.y - b.p.y || a.p.x - b.p.x);
      const gap = 3;
      const total = group.reduce((acc, e) => acc + e.m.h + gap, 0) - gap;
      // Start so the column is vertically centered when it fits
      let yCursor = total < h - 8 ? Math.max(4, (h - total) / 2) : 4;
      group.forEach((e) => {
        const m = e.m;
        let x;
        if (side === 'left') {
          x = Math.max(4, Math.min(e.p.x - m.w - 12, w * 0.22 - m.w));
        } else if (side === 'right') {
          x = Math.min(w - m.w - 4, Math.max(e.p.x + 12, w * 0.78));
        } else if (side === 'top') {
          x = Math.max(4, Math.min(w - m.w - 4, e.p.x - m.w / 2));
        } else {
          x = Math.max(4, Math.min(w - m.w - 4, e.p.x - m.w / 2));
        }
        let y = yCursor;
        if (side === 'top') y = Math.max(4, Math.min(y, e.p.y - m.h - 8));
        if (side === 'bottom') y = Math.min(h - m.h - 4, Math.max(y, e.p.y + 14));

        const box = { x: x, y: Math.max(4, Math.min(h - m.h - 4, y)), w: m.w, h: m.h, id: e.id, type: 'label', text: m.text };

        // Horizontal nudge off node disks only (vertical packing already unique within group)
        let guard = 0;
        while (guard < 16 && obstacleBoxes.some((o) => boxesOverlap(box, o, 2))) {
          if (side === 'left') box.x = Math.max(4, box.x - 6);
          else if (side === 'right') box.x = Math.min(w - m.w - 4, box.x + 6);
          else box.y = Math.max(4, box.y - 4);
          guard++;
        }

        // Against previously placed labels (other groups): push down within canvas
        guard = 0;
        while (guard < 40 && labels.some((o) => boxesOverlap(box, o, 2))) {
          box.y = box.y + m.h + gap;
          if (box.y + m.h > h - 4) {
            box.y = 4;
            box.x = Math.min(w - m.w - 4, box.x + m.w + 8);
          }
          guard++;
        }

        e.p.labelBox = box;
        labels.push(box);
        yCursor = box.y + m.h + gap;
      });
    }

    packGroup(entries.filter((e) => e.side === 'left'), 'left');
    packGroup(entries.filter((e) => e.side === 'right'), 'right');
    packGroup(entries.filter((e) => e.side === 'top'), 'top');
    packGroup(entries.filter((e) => e.side === 'bottom'), 'bottom');
    packGroup(entries.filter((e) => !['left', 'right', 'top', 'bottom'].includes(e.side)), 'right');
    return labels;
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
