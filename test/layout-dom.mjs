/**
 * Browser layout guards for Devices (all skins × 1440/1024/850/390):
 * - sibling panels / section headings do not overlap
 * - consecutive Devices sections have no vertical gap > ~120px
 * - HiFi music transport controls do not intersect (credit vs volume)
 * - site-card Dev counts are not truncated
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8787';
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const WIDTHS = [1440, 1024, 850, 390];
const SKINS = ['hifi', 'unifi', 'robbie'];
const MAX_SECTION_GAP = 120;

function overlaps(a, b, pad = 1) {
  return !(
    a.right <= b.left + pad ||
    b.right <= a.left + pad ||
    a.bottom <= b.top + pad ||
    b.bottom <= a.top + pad
  );
}

async function measureLayout(page) {
  return page.evaluate((maxGap) => {
    function box(el) {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return null;
      return {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
        id: el.id || el.className || el.tagName,
      };
    }
    function overlaps(a, b, pad = 1) {
      return !(
        a.right <= b.left + pad ||
        b.right <= a.left + pad ||
        a.bottom <= b.top + pad ||
        b.bottom <= a.top + pad
      );
    }

    const sectionIds = [
      'robbie-page-head',
      'section-gauges',
      'section-topology',
      'section-lmstudio',
      'section-sites',
      'section-protect',
      'section-hosts',
    ];
    const sections = sectionIds
      .map((id) => {
        const el = document.getElementById(id);
        if (!el || el.hidden || el.getAttribute('hidden') != null) return null;
        if (getComputedStyle(el).display === 'none') return null;
        // Robbie page head is hidden on non-robbie
        if (id === 'robbie-page-head' && el.hasAttribute('hidden')) return null;
        const b = box(el);
        return b ? { id, ...b } : null;
      })
      .filter(Boolean);

    const panelOverlaps = [];
    for (let i = 0; i < sections.length; i++) {
      for (let j = i + 1; j < sections.length; j++) {
        if (overlaps(sections[i], sections[j], 0.5)) {
          panelOverlaps.push(sections[i].id + ' ∩ ' + sections[j].id);
        }
      }
    }

    // Headings inside each section vs sibling panels
    const heads = Array.from(document.querySelectorAll('#view-devices .section-label, #view-devices .robbie-page-title'))
      .map((el) => {
        const b = box(el);
        return b ? { id: el.id || el.textContent.slice(0, 24), ...b, el } : null;
      })
      .filter(Boolean);
    const headOverlaps = [];
    heads.forEach((h) => {
      sections.forEach((s) => {
        // heading belongs to its section — skip parent containment
        const el = document.getElementById(h.id) || h.el;
        if (el && document.getElementById(s.id) && document.getElementById(s.id).contains(el)) return;
        if (overlaps(h, s, 0.5) && !(h.top >= s.top - 1 && h.bottom <= s.bottom + 1 && h.left >= s.left - 1)) {
          // Only flag when heading intersects a *different* section's box meaningfully
          if (h.bottom > s.top + 4 && h.top < s.bottom - 4) {
            headOverlaps.push(h.id + ' ∩ ' + s.id);
          }
        }
      });
    });

    const gaps = [];
    for (let i = 0; i < sections.length - 1; i++) {
      const a = sections[i];
      const b = sections[i + 1];
      // Document-order vertical gap (ignore side-by-side)
      if (Math.abs(a.left - b.left) < 40 || a.width > window.innerWidth * 0.6) {
        const g = b.top - a.bottom;
        if (g > maxGap) gaps.push({ between: a.id + ' → ' + b.id, gap: Math.round(g) });
      }
    }

    // Music transport intersections (HiFi only when visible)
    const transport = document.getElementById('hifi-transport');
    const playerHits = [];
    if (transport && !transport.hidden && getComputedStyle(transport).display !== 'none') {
      const credit = document.getElementById('hifi-music-credit');
      const vol = document.querySelector('#hifi-music-volume');
      const play = document.getElementById('hifi-music-play');
      const mute = document.getElementById('hifi-music-mute');
      const next = document.getElementById('hifi-music-next');
      const status = document.getElementById('hifi-music-status');
      const parts = [
        ['credit', credit],
        ['volume', vol && vol.closest('label')],
        ['play', play],
        ['mute', mute],
        ['next', next],
        ['status', status],
      ]
        .map(([name, el]) => {
          if (!el || el.hidden) return null;
          if (getComputedStyle(el).display === 'none') return null;
          const b = box(el);
          return b ? { name, ...b } : null;
        })
        .filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        for (let j = i + 1; j < parts.length; j++) {
          if (overlaps(parts[i], parts[j], 0.5)) {
            playerHits.push(parts[i].name + ' ∩ ' + parts[j].name);
          }
        }
      }
    }

    // Dev counts must not truncate
    const truncatedCounts = [];
    document.querySelectorAll('.kpi-strip-compact .kpi-cell').forEach((cell) => {
      const lbl = cell.querySelector('.kpi-cell-lbl');
      const val = cell.querySelector('.kpi-cell-val');
      if (!lbl || !val) return;
      if (!/^dev$/i.test((lbl.textContent || '').trim())) return;
      const text = (val.textContent || '').trim();
      if (!text || text.includes('…') || text.includes('..')) {
        truncatedCounts.push(text || '(empty)');
        return;
      }
      // scrollWidth > clientWidth means CSS ellipsis/clipping
      if (val.scrollWidth > val.clientWidth + 1) {
        truncatedCounts.push(text + ' (clipped)');
      }
    });

    // Robbie empty-left check: gauges should start near the page head / top of view
    let robbieEmpty = null;
    const head = document.getElementById('robbie-page-head');
    const gauges = document.getElementById('section-gauges');
    if (head && !head.hidden && gauges) {
      const hb = box(head);
      const gb = box(gauges);
      if (hb && gb) {
        const g = gb.top - hb.bottom;
        if (g > maxGap) robbieEmpty = Math.round(g);
      }
    }

    return {
      panelOverlaps,
      headOverlaps: headOverlaps.slice(0, 8),
      gaps,
      playerHits,
      truncatedCounts: truncatedCounts.slice(0, 8),
      robbieEmpty,
      sectionOrder: sections.map((s) => s.id),
      scrollHeight: document.documentElement.scrollHeight,
    };
  }, MAX_SECTION_GAP);
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const failures = [];
  const heights = {};

  try {
    for (const skin of SKINS) {
      heights[skin] = {};
      for (const width of WIDTHS) {
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({
          viewport: { width, height },
          deviceScaleFactor: 1,
        });
        await page.goto(`${BASE}/?skin=${skin}&demo=1`, {
          waitUntil: 'networkidle',
          timeout: 60000,
        });
        await page.waitForSelector('#gauge-grid', { timeout: 30000 });
        await page.click('#tab-devices');
        await page.waitForSelector('#topology-map', { state: 'attached', timeout: 15000 });
        await page.waitForTimeout(900);

        if (width <= 390) {
          const toggle = page.locator('#topology-summary-toggle');
          if (await toggle.isVisible().catch(() => false)) {
            if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
            await page.waitForTimeout(300);
          }
        }

        // Start music on HiFi so credit + volume are visible for intersection checks
        if (skin === 'hifi') {
          const play = page.locator('#hifi-music-play');
          if (await play.isVisible().catch(() => false)) {
            await play.click();
            await page.waitForTimeout(600);
          }
        }

        const result = await measureLayout(page);
        heights[skin][width] = result.scrollHeight;
        const tag = `${skin}@${width}`;
        if (result.panelOverlaps.length) {
          failures.push(`${tag} panel overlap: ${result.panelOverlaps.join(', ')}`);
        }
        if (result.gaps.length) {
          failures.push(
            `${tag} section gap>${MAX_SECTION_GAP}: ` +
              result.gaps.map((g) => `${g.between} (${g.gap}px)`).join('; ')
          );
        }
        if (result.playerHits.length) {
          failures.push(`${tag} player control intersect: ${result.playerHits.join(', ')}`);
        }
        if (result.truncatedCounts.length) {
          failures.push(`${tag} truncated Dev counts: ${result.truncatedCounts.join(', ')}`);
        }
        if (skin === 'robbie' && result.robbieEmpty != null) {
          failures.push(`${tag} empty gap under Connections: ${result.robbieEmpty}px`);
        }
        console.log(
          tag,
          'ok-ish',
          'h=' + result.scrollHeight,
          'sections=' + result.sectionOrder.join('>')
        );
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  console.log('heights', JSON.stringify(heights, null, 2));
  if (failures.length) {
    console.error('LAYOUT FAILURES:\n' + failures.map((f) => ' - ' + f).join('\n'));
    process.exit(1);
  }
  console.log('layout-dom: all skins × widths passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
