'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const topo = require('../web/topology-layout.js');

function siteNodes(n) {
  const nodes = [
    { id: 'wan-hub', name: 'Internet', kind: 'wan', online: true },
    { id: 'tailnet-hub', name: 'Tailnet', kind: 'tailnet', online: true }
  ];
  for (let i = 0; i < n; i++) {
    nodes.push({
      id: 'site:s' + i,
      name: 'Site ' + String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(i) : '') + ' Campus Lab',
      kind: 'site',
      online: i % 7 !== 0,
      sev: i % 7 === 0 ? 'crit' : 'ok'
    });
  }
  for (let i = 0; i < 6; i++) {
    nodes.push({
      id: 'peer:p' + i,
      name: 'Host Peer ' + i,
      kind: 'tailnet',
      online: i !== 2
    });
  }
  return nodes;
}

describe('topology layout', () => {
  it('places every ensured site (22) without dropping', () => {
    const ensure = Array.from({ length: 22 }, (_, i) => ({
      id: 'ensure-' + i,
      name: 'Ensure Site ' + i,
      sev: 'ok'
    }));
    const layout = topo.layoutTopology(
      [{ id: 'wan-hub', name: 'Internet', kind: 'wan', online: true }],
      { ensureSites: ensure, mobile: false }
    );
    const placedSites = Object.keys(layout.placed).filter((id) => id.startsWith('site:'));
    assert.equal(placedSites.length, 22);
  });

  it('label boxes do not intersect at 22 sites + 6 hosts', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: false });
    const hit = topo.labelBoxesIntersect(layout.boxes);
    assert.equal(hit, null, hit ? ('overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
  });

  it('keeps each label beside its own node (not a detached column)', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: false });
    const far = [];
    Object.keys(layout.placed).forEach((id) => {
      const p = layout.placed[id];
      const lb = p.labelBox;
      if (!lb) return;
      const cx = lb.x + lb.w / 2;
      const cy = lb.y + lb.h / 2;
      const dist = Math.hypot(cx - p.x, cy - p.y);
      // Beside-node: label right edge (left side) or left edge (right side) near the disk
      const side = p.labelSide || 'right';
      let edgeGap;
      if (side === 'left') edgeGap = p.x - (lb.x + lb.w);
      else if (side === 'right') edgeGap = lb.x - p.x;
      else edgeGap = dist - 20;
      const yDrift = Math.abs(cy - p.y);
      if (edgeGap > 90 || dist > lb.w * 0.55 + 120 || yDrift > 56) {
        far.push({ id, dist: Math.round(dist), edgeGap: Math.round(edgeGap), yDrift: Math.round(yDrift), side });
      }
    });
    assert.equal(far.length, 0, 'labels far from nodes: ' + JSON.stringify(far.slice(0, 6)));
  });

  it('spreads site nodes across the left panel (not a thin crescent)', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: false, panelWidth: 1100 });
    const sites = Object.values(layout.placed).filter((p) => p.node && p.node.kind === 'site');
    const xs = sites.map((p) => p.x);
    const ys = sites.map((p) => p.y);
    const xSpan = Math.max(...xs) - Math.min(...xs);
    const ySpan = Math.max(...ys) - Math.min(...ys);
    const wan = layout.placed['wan-hub'];
    // Sites stay left of Internet and use a meaningful share of that half
    assert.ok(Math.max(...xs) < wan.x, 'sites should sit left of Internet hub');
    assert.ok(xSpan > layout.width * 0.12 || sites.length <= 8, 'xSpan ' + Math.round(xSpan) + ' of w=' + layout.width);
    assert.ok(ySpan > layout.height * 0.45, 'ySpan ' + Math.round(ySpan) + ' of h=' + layout.height);
  });

  it('label boxes do not intersect at 40 sites', () => {
    const layout = topo.layoutTopology(siteNodes(40), { mobile: false });
    const hit = topo.labelBoxesIntersect(layout.boxes);
    assert.equal(hit, null, hit ? ('overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
    const placedSites = Object.keys(layout.placed).filter((id) => id.startsWith('site:'));
    assert.equal(placedSites.length, 40);
  });

  function fleetNodes(siteCount, peerCount) {
    const nodes = [
      { id: 'wan-hub', name: 'Internet', kind: 'wan', online: true },
      { id: 'tailnet-hub', name: 'Tailnet', kind: 'tailnet', online: true }
    ];
    for (let i = 0; i < siteCount; i++) {
      nodes.push({
        id: 'site:s' + i,
        name: 'Invented Site ' + (i + 1),
        kind: 'site',
        online: i % 11 !== 0,
        sev: i % 11 === 0 ? 'crit' : (i % 17 === 0 ? 'warn' : 'ok')
      });
    }
    for (let i = 0; i < peerCount; i++) {
      nodes.push({
        id: 'peer:p' + i,
        name: 'Invented Host ' + (i + 1),
        kind: 'tailnet',
        online: i !== 3
      });
    }
    return nodes;
  }

  it('51 sites + 13 hosts at 1440-width: every problem labeled, aim to name all, no overlaps', () => {
    const layout = topo.layoutTopology(fleetNodes(51, 13), { mobile: false, panelWidth: 1100 });
    assert.ok(layout.labeledIds.includes('wan-hub'));
    assert.ok(layout.labeledIds.includes('tailnet-hub'));
    const hit = topo.labelBoxesIntersect(layout.boxes);
    assert.equal(hit, null, hit ? ('overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
    assert.equal(Object.keys(layout.placed).filter((id) => id.startsWith('site:')).length, 51);
    // Problem sites always labeled; at 1440-class width healthy should be too
    let problemLabeled = 0;
    let healthyLabeled = 0;
    Object.values(layout.placed).forEach((p) => {
      if (!p.node || p.node.kind !== 'site') return;
      const problem = p.node.sev === 'crit' || p.node.sev === 'warn' || p.node.online === false;
      if (problem) {
        assert.ok(p.labelBox, 'problem site should keep a label: ' + p.node.id);
        problemLabeled += 1;
      } else if (p.labelBox) {
        healthyLabeled += 1;
      }
      if (p.labelBox) {
        const gap = topo.ownDiskClearance(p.node.id, layout.placed, layout.boxes);
        assert.ok(gap >= 6, 'own-disk clearance ' + gap + ' for ' + p.node.id);
      }
    });
    assert.ok(problemLabeled > 0);
    assert.ok(healthyLabeled >= 40, 'expected most/all healthy labeled at 1100px, got ' + healthyLabeled);
    // Hubs sit right so site columns claim the former empty mid strip
    const wan = layout.placed['wan-hub'];
    const tn = layout.placed['tailnet-hub'];
    assert.ok(wan.x > layout.width * 0.55 && wan.x < layout.width * 0.80, 'Internet hub x=' + wan.x);
    assert.ok(tn.x > layout.width * 0.70 && tn.x < layout.width * 0.92, 'Tailnet hub x=' + tn.x);
    assert.ok((tn.x - wan.x) < layout.width * 0.18, 'hub corridor should be tight, gap=' + Math.round(tn.x - wan.x));
    // ~28-char names fit without ellipsis for typical invented names
    const sample = Object.values(layout.placed).find((p) => p.node && p.node.kind === 'site' && p.labelBox);
    assert.ok(sample && sample.labelBox.text.indexOf('…') === -1, 'short site names should not ellipsis');
  });

  it('every host label box stays inside the panel at 1440 & 1024 (names ≤26 chars)', () => {
    const widths = [1100, 980]; // ≈1440 / 1024 content widths
    for (const panelWidth of widths) {
      const nodes = [
        { id: 'wan-hub', name: 'Internet', kind: 'wan', online: true },
        { id: 'tailnet-hub', name: 'Tailnet', kind: 'tailnet', online: true }
      ];
      for (let i = 0; i < 22; i++) {
        nodes.push({
          id: 'site:s' + i,
          name: 'Site ' + i + ' Campus Lab Building',
          kind: 'site',
          online: true,
          sev: 'ok'
        });
      }
      for (let i = 0; i < 5; i++) {
        // Exactly 26 characters — longest host names the UI must fit
        const name = ('tailscale-peer-host-' + i + 'xxxxxx').slice(0, 26);
        assert.equal(name.length, 26);
        nodes.push({ id: 'peer:p' + i, name: name, kind: 'tailnet', online: true });
      }
      const layout = topo.layoutTopology(nodes, { mobile: false, panelWidth, showAllLabels: true });
      const bad = [];
      Object.values(layout.placed).forEach((p) => {
        const lb = p.labelBox;
        if (!lb) return;
        if (lb.x < -0.5 || lb.y < -0.5 || lb.x + lb.w > layout.width + 0.5 || lb.y + lb.h > layout.height + 0.5) {
          bad.push({
            id: p.node && p.node.id,
            right: +(lb.x + lb.w).toFixed(1),
            panelW: layout.width,
            bottom: +(lb.y + lb.h).toFixed(1),
            panelH: layout.height
          });
        }
      });
      assert.equal(bad.length, 0, 'labels outside panel @' + panelWidth + ': ' + JSON.stringify(bad.slice(0, 6)));
    }
  });

  it('bus-routed links never sample inside label boxes (22/51/60 @ 1440 & 1024)', () => {
    const widths = [1100, 980]; // ≈1440/1024 panel content widths
    for (const siteCount of [22, 51, 60]) {
      for (const panelWidth of widths) {
        const nodes = fleetNodes(siteCount, 13);
        const layout = topo.layoutTopology(nodes, { mobile: false, panelWidth, showAllLabels: true });
        assert.ok(layout.buses, 'desktop layout exposes buses');
        const hits = [];
        nodes.forEach((n) => {
          if (n.kind === 'site') {
            const route = topo.routeLink(n.id, 'wan-hub', layout);
            assert.ok(route && route.points.length >= 3, 'site route');
            const cross = topo.linkCrossesLabels(route.points, layout.boxes, 1.5);
            if (cross) hits.push({ site: n.id, w: panelWidth, n: siteCount, cross: cross.slice(0, 2) });
          }
          if (n.kind === 'tailnet' && n.id !== 'tailnet-hub') {
            const route = topo.routeLink(n.id, 'tailnet-hub', layout);
            const cross = topo.linkCrossesLabels(route.points, layout.boxes, 1.5);
            if (cross) hits.push({ peer: n.id, w: panelWidth, n: siteCount, cross: cross.slice(0, 2) });
          }
        });
        // Hub labels must not touch hubs' own approach stubs beyond the disk
        const wanLb = layout.placed['wan-hub'].labelBox;
        const wan = layout.placed['wan-hub'];
        assert.ok(wanLb.y + wanLb.h + 6 <= wan.y - topo.HUB_R, 'Internet label clears hub disk');
        assert.equal(hits.length, 0, 'link↔label hits: ' + JSON.stringify(hits.slice(0, 4)));
      }
    }
  });

  it('60 sites: narrow panel may leave healthy unlabeled; showAll labels all without overlaps', () => {
    const auto = topo.layoutTopology(fleetNodes(60, 13), { mobile: false, panelWidth: 720, showAllLabels: false });
    assert.equal(Object.keys(auto.placed).filter((id) => id.startsWith('site:')).length, 60);
    Object.values(auto.placed).forEach((p) => {
      if (!p.node || p.node.kind !== 'site') return;
      if (p.node.sev === 'crit' || p.node.sev === 'warn' || p.node.online === false) {
        assert.ok(p.labelBox, 'problem always labeled: ' + p.node.id);
      }
    });
    const all = topo.layoutTopology(fleetNodes(60, 13), { mobile: false, panelWidth: 720, showAllLabels: true });
    assert.ok(all.labeledIds.length >= auto.labeledIds.length, 'show-all should keep at least as many labels');
    assert.equal(Object.keys(all.placed).filter((id) => id.startsWith('site:')).length, 60);
    const hit = topo.labelBoxesIntersect(all.boxes);
    assert.equal(hit, null, hit ? ('show-all overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
  });

  it('each label clears its own disk by ≥6px (22-site fixture shape)', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: false, panelWidth: 1100 });
    const bad = [];
    Object.keys(layout.placed).forEach((id) => {
      const p = layout.placed[id];
      if (!p.labelBox) return;
      const gap = topo.ownDiskClearance(id, layout.placed, layout.boxes);
      if (!(gap >= 6)) bad.push({ id, gap });
    });
    assert.equal(bad.length, 0, 'own-disk collisions: ' + JSON.stringify(bad));
  });

  it('mobile layout stacks every site with readable height', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: true });
    assert.equal(layout.mode, 'mobile');
    assert.equal(layout.width, 390);
    const placedSites = Object.keys(layout.placed).filter((id) => id.startsWith('site:'));
    assert.equal(placedSites.length, 22);
    assert.ok(layout.height >= 22 * 30);
    const hit = topo.labelBoxesIntersect(layout.boxes);
    assert.equal(hit, null);
  });

  it('fixture topology (if present) keeps all site nodes placeable', () => {
    const fixturePath = path.join(__dirname, '..', 'fixtures', 'demo-full.json');
    if (!fs.existsSync(fixturePath)) return;
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const sites = (fixture.sites && fixture.sites.data) || [];
    const topoPayload = fixture.topology || { nodes: [], links: [] };
    const nodes = Array.isArray(topoPayload.nodes) ? topoPayload.nodes.map((n) => ({
      id: n.id,
      name: n.label || n.name || n.id,
      kind: n.kind,
      online: n.status !== 'offline',
      status: n.status
    })) : [];
    if (!nodes.some((n) => n.id === 'wan-hub' || n.kind === 'wan')) {
      nodes.unshift({ id: 'wan-hub', name: 'Internet', kind: 'wan', online: true });
    }
    const layout = topo.layoutTopology(nodes, {
      mobile: false,
      ensureSites: sites.map((s) => ({
        id: s.siteId || s.hostId,
        name: (s.meta && s.meta.desc) || s.hostId,
        sev: 'ok',
        hostId: s.hostId
      }))
    });
    const placedSites = Object.keys(layout.placed).filter((id) => id.startsWith('site:'));
    assert.ok(placedSites.length >= sites.length, 'expected all fixture sites placed, got ' + placedSites.length + ' of ' + sites.length);
    const hit = topo.labelBoxesIntersect(layout.boxes);
    assert.equal(hit, null, hit ? ('overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
  });
});
