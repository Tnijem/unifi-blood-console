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

  it('spreads site nodes across panel width (not a thin crescent)', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: false });
    const sites = Object.values(layout.placed).filter((p) => p.node && p.node.kind === 'site');
    const xs = sites.map((p) => p.x);
    const ys = sites.map((p) => p.y);
    const xSpan = Math.max(...xs) - Math.min(...xs);
    const ySpan = Math.max(...ys) - Math.min(...ys);
    assert.ok(xSpan > layout.width * 0.18, 'xSpan ' + Math.round(xSpan) + ' of w=' + layout.width);
    assert.ok(ySpan > layout.height * 0.55, 'ySpan ' + Math.round(ySpan) + ' of h=' + layout.height);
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

  it('51 sites + 13 hosts: hubs labeled, healthy may be unlabeled, no overlaps', () => {
    const layout = topo.layoutTopology(fleetNodes(51, 13), { mobile: false });
    assert.ok(layout.unlabeledIds && layout.unlabeledIds.length > 0, 'expected some unlabeled on dense fleet');
    assert.ok(layout.labeledIds.includes('wan-hub'));
    assert.ok(layout.labeledIds.includes('tailnet-hub'));
    const hit = topo.labelBoxesIntersect(layout.boxes);
    assert.equal(hit, null, hit ? ('overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
    assert.equal(Object.keys(layout.placed).filter((id) => id.startsWith('site:')).length, 51);
    // Problem sites stay labeled
    Object.values(layout.placed).forEach((p) => {
      if (!p.node || p.node.kind !== 'site') return;
      if (p.node.sev === 'crit' || p.node.online === false) {
        assert.ok(p.labelBox, 'problem site should keep a label: ' + p.node.id);
      }
    });
  });

  it('60 sites: showAllLabels labels more than auto mode without overlaps', () => {
    const auto = topo.layoutTopology(fleetNodes(60, 13), { mobile: false, showAllLabels: false });
    assert.ok(auto.unlabeledIds.length > 0);
    const all = topo.layoutTopology(fleetNodes(60, 13), { mobile: false, showAllLabels: true });
    assert.ok(all.labeledIds.length > auto.labeledIds.length, 'show-all should keep more labels');
    assert.equal(Object.keys(all.placed).filter((id) => id.startsWith('site:')).length, 60);
    const hit = topo.labelBoxesIntersect(all.boxes);
    assert.equal(hit, null, hit ? ('show-all overlap ' + hit.a.id + ' vs ' + hit.b.id) : '');
  });

  it('mobile layout stacks every site with readable height', () => {
    const layout = topo.layoutTopology(siteNodes(22), { mobile: true });
    assert.equal(layout.mode, 'mobile');
    assert.equal(layout.width, 390);
    const placedSites = Object.keys(layout.placed).filter((id) => id.startsWith('site:'));
    assert.equal(placedSites.length, 22);
    assert.ok(layout.height >= 22 * 40);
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
