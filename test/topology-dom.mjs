/**
 * Browser DOM checks for fleet topology across skins + widths.
 * Asserts: unique node ids, site count matches fleet, labels near nodes,
 * label rects do not intersect each other or other node disks.
 *
 * Usage: UNIFI_A11Y_BASE=http://127.0.0.1:8790 node test/topology-dom.mjs
 * Optional: UNIFI_TOPO_FIXTURE_BASE for a non-demo fixture server.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8790';
const FIXTURE_BASE = process.env.UNIFI_TOPO_FIXTURE_BASE || '';
const SKINS = ['hifi', 'unifi', 'robbie'];
const WIDTHS = [1440, 1024, 850, 390];
const LINK_CHECK_WIDTHS = new Set([1440, 1024]);
const OUT = path.join(__dirname, '..', 'docs', 'acceptance');

function chromePath() {
  return process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
}

async function measureTopology(page) {
  return page.evaluate(() => {
    const host = document.getElementById('topology-map');
    const sub = document.getElementById('topology-summary-sub');
    const siteCards = document.querySelectorAll('.site-card, .site-card-compact').length;
    if (!host) return { error: 'no topology-map' };
    const svg = host.querySelector('svg.topology-svg, .topology-svg');
    const list = host.querySelector('ul.topology-list, .topology-list');
    if (!svg && !list) {
      return {
        error: 'no svg or list',
        htmlLen: host.innerHTML.length,
        sub: sub && sub.textContent,
        siteCards,
      };
    }
    const isHtmlList = !!list && (!svg || getComputedStyle(svg).display === 'none' || host.classList.contains('topo-mobile'));
    const nodes = [...host.querySelectorAll('.topology-node')];
    const disks = [...host.querySelectorAll('.topology-node-disk')];
    const ids = nodes.map((n) => n.getAttribute('data-node-id') || '');
    const uniqueIds = new Set(ids);
    const siteNodes = nodes.filter((n) => {
      const kind = (n.querySelector('.topology-node-kind') || {}).textContent || '';
      const id = n.getAttribute('data-node-id') || '';
      return kind === 'site' || id.indexOf('site:') === 0;
    });
    const hubs = nodes.filter((n) => n.classList.contains('topology-hub'));
    const hubLabels = hubs.map((n) => {
      const t = n.querySelector('.topology-node-label');
      return t ? t.textContent.trim() : '';
    });

    function rectOf(el) {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height, cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
    }
    function overlap(a, b, pad) {
      const p = pad == null ? 1 : pad;
      return !(a.x + a.w + p <= b.x || b.x + b.w + p <= a.x || a.y + a.h + p <= b.y || b.y + b.h + p <= a.y);
    }

    const labelRects = [];
    const diskRects = [];
    const farLabels = [];
    const panelBox = host.getBoundingClientRect();
    let labelsOutsidePanel = 0;
    const labelsOutsideBad = [];
    let minLabelFont = Infinity;
    let unlabeled = 0;
    let unlabeledFocusable = 0;
    nodes.forEach((g) => {
      const disk = g.querySelector('.topology-node-disk');
      const label = g.querySelector('.topology-node-label');
      const id = g.getAttribute('data-node-id') || '';
      if (disk) {
        const dr = rectOf(disk);
        diskRects.push({ ...dr, id });
        const focusable = disk.getAttribute('tabindex') === '0' || disk.getAttribute('role') === 'button';
        if (!label) {
          unlabeled += 1;
          if (focusable && disk.getAttribute('aria-label')) unlabeledFocusable += 1;
        }
      }
      if (!disk || !label) return;
      const dr = rectOf(disk);
      const lr = rectOf(label);
      labelRects.push({ ...lr, id, ownDisk: dr });
      const cs = window.getComputedStyle(label);
      const fs = parseFloat(cs.fontSize) || 0;
      // Rendered size: prefer getBoundingClientRect height (real px); fall back to
      // font-size × SVG scale so we catch scaled-down SVG text.
      const lrBox = label.getBoundingClientRect();
      // Label box must stay inside the map panel (CSS px) at desktop widths
      const clipPad = 1;
      if (lrBox.left < panelBox.left - clipPad || lrBox.right > panelBox.right + clipPad ||
          lrBox.top < panelBox.top - clipPad || lrBox.bottom > panelBox.bottom + clipPad) {
        labelsOutsidePanel += 1;
        if (labelsOutsideBad.length < 8) {
          labelsOutsideBad.push({
            id,
            right: Math.round(lrBox.right),
            panelRight: Math.round(panelBox.right),
            overBy: Math.round(lrBox.right - panelBox.right),
          });
        }
      }
      let rendered = lrBox.height || 0;
      const ownerSvg = label.ownerSVGElement;
      if (ownerSvg) {
        const svgBox = ownerSvg.getBoundingClientRect();
        const vb = ownerSvg.viewBox && ownerSvg.viewBox.baseVal;
        const scale = (svgBox && vb && vb.width) ? (svgBox.width / vb.width) : 1;
        rendered = Math.max(rendered, fs * scale);
      } else if (fs > 0) {
        rendered = Math.max(rendered, fs);
      }
      if (rendered > 0) minLabelFont = Math.min(minLabelFont, rendered);
      // HTML list lays labels beside disks in a column — skip "far from node" (SVG only)
      if (!isHtmlList) {
        const dx = lr.cx - dr.cx;
        const dy = lr.cy - dr.cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > 180) farLabels.push({ id, dist: Math.round(dist) });
      }
    });

    function meaningfulOverlap(a, b) {
      const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      // Ignore anti-alias / scaled SVG hairline slivers
      return x >= 1.5 && y >= 1.5;
    }
    let labelLabelHits = 0;
    for (let i = 0; i < labelRects.length; i++) {
      for (let j = i + 1; j < labelRects.length; j++) {
        if (meaningfulOverlap(labelRects[i], labelRects[j])) labelLabelHits++;
      }
    }
    let labelDiskHits = 0;
    labelRects.forEach((lr) => {
      diskRects.forEach((dr) => {
        if (dr.id === lr.id) return;
        if (meaningfulOverlap(lr, dr)) labelDiskHits++;
      });
    });

    // Own-disk clearance: label vs its circle, including any kind caption under the name
    let ownDiskHits = 0;
    const ownDiskBad = [];
    nodes.forEach((g) => {
      const disk = g.querySelector('.topology-node-disk');
      const label = g.querySelector('.topology-node-label');
      const kind = g.querySelector('.topology-node-kind');
      if (!disk || !label) return;
      const dr = rectOf(disk);
      const lr = rectOf(label);
      let labelBox = { x: lr.x, y: lr.y, w: lr.w, h: lr.h };
      if (kind) {
        const kr = rectOf(kind);
        const x1 = Math.min(labelBox.x, kr.x);
        const y1 = Math.min(labelBox.y, kr.y);
        const x2 = Math.max(labelBox.x + labelBox.w, kr.x + kr.w);
        const y2 = Math.max(labelBox.y + labelBox.h, kr.y + kr.h);
        labelBox = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      }
      // Inflate disk by 6px required clearance
      const pad = 6;
      const diskPad = { x: dr.x - pad, y: dr.y - pad, w: dr.w + pad * 2, h: dr.h + pad * 2 };
      if (meaningfulOverlap(labelBox, diskPad)) {
        ownDiskHits += 1;
        ownDiskBad.push(g.getAttribute('data-node-id') || '?');
      }
    });

    const subText = (sub && sub.textContent) || '';
    const subSiteMatch = /(\d+)\s*sites/.exec(subText);
    const reportedSites = subSiteMatch ? Number(subSiteMatch[1]) : null;
    const showAllBtn = !!document.getElementById('topology-show-all-labels');

    // Problem sites (crit/warn stroke) must be named
    let problemUnnamed = 0;
    nodes.forEach((g) => {
      const id = g.getAttribute('data-node-id') || '';
      if (id.indexOf('site:') !== 0) return;
      const isProblem = g.classList.contains('crit') || g.classList.contains('warn') || g.classList.contains('offline');
      if (!isProblem) return;
      if (!g.querySelector('.topology-node-label')) problemUnnamed += 1;
    });

    // Sample points along every SVG link path; fail if a sample falls in a label box
    let linkLabelHits = 0;
    const linkLabelBad = [];
    if (svg && !isHtmlList) {
      const paths = [...svg.querySelectorAll('path.topology-link')];
      const labels = [...host.querySelectorAll('.topology-node-label')].map((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left, y: b.top, w: b.width, h: b.height, id: (el.closest('.topology-node') || {}).getAttribute?.('data-node-id') || '' };
      }).filter((r) => r.w > 0 && r.h > 0);
      function ptIn(px, py, box, pad) {
        const p = pad == null ? 1.5 : pad;
        return px >= box.x - p && px <= box.x + box.w + p && py >= box.y - p && py <= box.y + box.h + p;
      }
      paths.forEach((path) => {
        const len = typeof path.getTotalLength === 'function' ? path.getTotalLength() : 0;
        if (!(len > 0)) return;
        const samples = 28;
        for (let i = 0; i <= samples; i++) {
          const pt = path.getPointAtLength((i / samples) * len);
          // SVG user → screen via CTM
          const ctm = path.getScreenCTM && path.getScreenCTM();
          let sx = pt.x;
          let sy = pt.y;
          if (ctm) {
            sx = ctm.a * pt.x + ctm.c * pt.y + ctm.e;
            sy = ctm.b * pt.x + ctm.d * pt.y + ctm.f;
          }
          for (let li = 0; li < labels.length; li++) {
            if (ptIn(sx, sy, labels[li], 1.5)) {
              linkLabelHits += 1;
              if (linkLabelBad.length < 8) {
                linkLabelBad.push({
                  src: path.getAttribute('data-link-src'),
                  dst: path.getAttribute('data-link-dst'),
                  label: labels[li].id,
                });
              }
              return; // one hit per path is enough
            }
          }
        }
      });
    }

    // Hub labels must not overlap any disk (including their own with clearance)
    let hubLabelHits = 0;
    hubs.forEach((g) => {
      const label = g.querySelector('.topology-node-label');
      const disk = g.querySelector('.topology-node-disk');
      if (!label || !disk) return;
      const lr = rectOf(label);
      const dr = rectOf(disk);
      const pad = 4;
      const diskPad = { x: dr.x - pad, y: dr.y - pad, w: dr.w + pad * 2, h: dr.h + pad * 2 };
      if (meaningfulOverlap(lr, diskPad)) hubLabelHits += 1;
      // Also vs other disks
      diskRects.forEach((odr) => {
        if (odr.id === (g.getAttribute('data-node-id') || '')) return;
        if (meaningfulOverlap(lr, odr)) hubLabelHits += 1;
      });
    });

    return {
      siteCards,
      nodeCount: nodes.length,
      diskCount: disks.length,
      siteNodeCount: siteNodes.length,
      uniqueIds: uniqueIds.size,
      idCount: ids.length,
      hubLabels,
      reportedSites,
      labelLabelHits,
      labelDiskHits,
      ownDiskHits,
      ownDiskBad: ownDiskBad.slice(0, 8),
      problemUnnamed,
      farLabels: farLabels.slice(0, 8),
      farCount: farLabels.length,
      minLabelFont: minLabelFont === Infinity ? null : minLabelFont,
      unlabeled,
      unlabeledFocusable,
      showAllBtn,
      isHtmlList,
      linkLabelHits,
      linkLabelBad,
      hubLabelHits,
      labelsOutsidePanel,
      labelsOutsideBad,
      subText,
    };
  });
}

async function runSuite(browser, base, label, opts = {}) {
  const failures = [];
  const demoParam = opts.demo === false ? '' : '&demo=1';
  for (const skin of SKINS) {
    for (const width of WIDTHS) {
      const height = width <= 390 ? 844 : 900;
      const page = await browser.newPage({ viewport: { width, height } });
      const url = `${base}/?skin=${skin}${demoParam}`;
      try {
        await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#topology-map', { state: 'attached', timeout: 20000 });
        await page.waitForFunction(() => {
          const host = document.getElementById('topology-map');
          return !!(host && (
            host.querySelector('.topology-svg') ||
            host.querySelector('.topology-list') ||
            host.querySelector('.panel-empty') ||
            host.innerHTML.length > 20
          ));
        }, { timeout: 20000 });
        // Expand mobile topology if collapsed so labels/nodes are measurable
        const toggle = page.locator('#topology-summary-toggle');
        if (await toggle.count() && await toggle.isVisible().catch(() => false)) {
          const expanded = await toggle.getAttribute('aria-expanded');
          if (expanded !== 'true') {
            await toggle.click();
            await page.waitForFunction(() => {
              const host = document.getElementById('topology-map');
              return host && !host.classList.contains('topo-collapsed-mobile');
            }, { timeout: 5000 });
          }
        }
        await page.waitForTimeout(400);
        const m = await measureTopology(page);
        const tag = `${label}/${skin}@${width}`;
        if (m.error) {
          failures.push(`${tag}: ${m.error}`);
          await page.close();
          continue;
        }
        if (m.uniqueIds !== m.idCount) failures.push(`${tag}: duplicate ids (${m.idCount} nodes, ${m.uniqueIds} unique)`);
        if (m.siteCards > 0 && m.siteNodeCount !== m.siteCards) {
          failures.push(`${tag}: site nodes ${m.siteNodeCount} != site cards ${m.siteCards}`);
        }
        if (m.reportedSites != null && m.siteCards > 0 && m.reportedSites !== m.siteCards) {
          failures.push(`${tag}: summary says ${m.reportedSites} sites but fleet has ${m.siteCards}`);
        }
        if (m.labelLabelHits > 0) failures.push(`${tag}: ${m.labelLabelHits} label↔label overlaps`);
        if (m.labelDiskHits > 0) failures.push(`${tag}: ${m.labelDiskHits} label↔other-disk overlaps`);
        if (m.ownDiskHits > 0) failures.push(`${tag}: ${m.ownDiskHits} label↔own-disk (<6px) e.g. ${JSON.stringify(m.ownDiskBad)}`);
        if (m.problemUnnamed > 0) failures.push(`${tag}: ${m.problemUnnamed} problem sites unnamed`);
        if (m.farCount > 0) failures.push(`${tag}: ${m.farCount} labels far from nodes e.g. ${JSON.stringify(m.farLabels)}`);
        if (LINK_CHECK_WIDTHS.has(width) && !m.isHtmlList && m.labelsOutsidePanel > 0) {
          failures.push(`${tag}: ${m.labelsOutsidePanel} labels outside map panel e.g. ${JSON.stringify(m.labelsOutsideBad)}`);
        }
        if (LINK_CHECK_WIDTHS.has(width) && !m.isHtmlList) {
          if (m.linkLabelHits > 0) {
            failures.push(`${tag}: ${m.linkLabelHits} link path samples inside labels e.g. ${JSON.stringify(m.linkLabelBad)}`);
          }
          if (m.hubLabelHits > 0) failures.push(`${tag}: ${m.hubLabelHits} hub label touches a link/node`);
        }
        // Measure rendered px (getBoundingClientRect / font×SVG scale) — require ≥11px
        // on every width, including phone HTML list.
        if (m.minLabelFont != null && m.minLabelFont < 10.95) {
          failures.push(`${tag}: label font ~${m.minLabelFont.toFixed(1)}px < 11px`);
        }
        // Phone must not use a scaled SVG map
        if (width <= 390) {
          const usesList = await page.evaluate(() => {
            const host = document.getElementById('topology-map');
            const list = host && host.querySelector('.topology-list');
            const svg = host && host.querySelector('.topology-svg');
            const svgHidden = !svg || getComputedStyle(svg).display === 'none';
            return !!(list && svgHidden);
          });
          if (!usesList) failures.push(`${tag}: phone topology should be an HTML list, not a scaled SVG`);
        }
        if (m.unlabeled > 0 && m.unlabeledFocusable !== m.unlabeled) {
          failures.push(`${tag}: unlabeled nodes not keyboard-reachable (${m.unlabeledFocusable}/${m.unlabeled})`);
        }
        if (m.unlabeled > 0 && !m.showAllBtn && width >= 850) {
          failures.push(`${tag}: missing Show all labels control for ${m.unlabeled} unlabeled`);
        }
        // Show-all must not create label/node overlaps (column layout / HTML list)
        if (m.showAllBtn && !m.error) {
          const btn = page.locator('#topology-show-all-labels');
          if (await btn.count()) {
            const pressed = await btn.getAttribute('aria-pressed');
            if (pressed !== 'true') {
              await btn.click();
              await page.waitForTimeout(350);
            }
            const all = await measureTopology(page);
            const allTag = tag + '/show-all';
            if (all.error) failures.push(`${allTag}: ${all.error}`);
            else {
              if (all.labelLabelHits > 0) failures.push(`${allTag}: ${all.labelLabelHits} label↔label overlaps`);
              if (all.labelDiskHits > 0) failures.push(`${allTag}: ${all.labelDiskHits} label↔other-disk overlaps`);
              if (all.ownDiskHits > 0) failures.push(`${allTag}: ${all.ownDiskHits} label↔own-disk e.g. ${JSON.stringify(all.ownDiskBad)}`);
              if (all.minLabelFont != null && all.minLabelFont < 10.95) {
                failures.push(`${allTag}: label font ~${all.minLabelFont.toFixed(1)}px < 11px`);
              }
              console.log(`ok: ${allTag} labeled=${all.nodeCount - all.unlabeled} minFont=${all.minLabelFont == null ? 'n/a' : all.minLabelFont.toFixed(1)}`);
            }
          }
        }
        const hasInternet = m.hubLabels.some((h) => /^Internet(\s*\/\s*WAN)?$/i.test(String(h).trim()));
        const hasTailnet = m.hubLabels.some((h) => /^Tailnet$/i.test(String(h).trim()));
        if (!hasInternet) failures.push(`${tag}: missing Internet hub label (got ${JSON.stringify(m.hubLabels)})`);
        if (!hasTailnet) failures.push(`${tag}: missing Tailnet hub label (got ${JSON.stringify(m.hubLabels)})`);
        if (m.hubLabels.some((h) => /Clinic|Bistro|Loft|Pharmacy/i.test(h))) {
          failures.push(`${tag}: hub label looks like a site name: ${JSON.stringify(m.hubLabels)}`);
        }
        console.log(`ok: ${tag} sites=${m.siteNodeCount} nodes=${m.nodeCount} hubs=${m.hubLabels.join('/')} unlabeled=${m.unlabeled} minFont=${m.minLabelFont == null ? 'n/a' : m.minLabelFont.toFixed(1)}`);
      } catch (e) {
        failures.push(`${label}/${skin}@${width}: ${e.message}`);
      }
      await page.close();
    }
  }
  return failures;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const failures = [];
  try {
    failures.push(...await runSuite(browser, DEMO_BASE, 'demo', { demo: true }));
    if (FIXTURE_BASE) {
      // Non-demo fixture: unmasked snapshot with matching ids / fixed hub labels.
      failures.push(...await runSuite(browser, FIXTURE_BASE, 'fixture', { demo: false }));
    } else {
      console.log('skip: non-demo fixture suite (set UNIFI_TOPO_FIXTURE_BASE to enable)');
    }
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error('\nTopology DOM failures:');
    failures.forEach((f) => console.error(' -', f));
    process.exit(1);
  }
  console.log('\nAll topology DOM assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
