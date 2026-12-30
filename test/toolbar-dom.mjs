/**
 * Assert every topbar control is fully inside the viewport AND no two
 * independent controls overlap, across skins × widths.
 * Focus: HiFi/UniFi 768–1100 where Home Protect & Access was clipped or covered.
 */
import { chromium } from 'playwright-core';

const BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8787';
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const SKINS = ['hifi', 'unifi', 'robbie'];
const WIDTHS = [768, 850, 1024, 1100, 1280, 1440];

let failures = 0;
function assert(cond, msg) {
  if (!cond) { failures += 1; console.error('FAIL:', msg); }
  else console.log('ok:', msg);
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    for (const skin of SKINS) {
      for (const width of WIDTHS) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await page.goto(`${BASE}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('.topbar', { timeout: 20000 });
        // Reveal HiFi transport when present so crowded toolbars are exercised
        await page.evaluate(() => {
          const t = document.getElementById('hifi-transport');
          if (t) { t.hidden = false; t.removeAttribute('aria-hidden'); }
        });
        const result = await page.evaluate((vw) => {
          const selectors = [
            '#logout-link',
            '#refresh-btn',
            '#skin-switch',
            '#skin-switch button[data-skin-choice="hifi"]',
            '#skin-switch button[data-skin-choice="unifi"]',
            '#skin-switch button[data-skin-choice="robbie"]',
            '#demo-toggle',
            '#quick-find-btn',
            '#tab-devices',
            '#tab-agents',
            '#tab-activity',
            '#scope-switch',
            '#scope-switch [data-scope="all"]',
            '#scope-switch [data-scope="sites"]',
            '#scope-switch [data-scope="protect"]',
            '#view-switch',
          ];
          const clipped = [];
          const rects = [];
          selectors.forEach((sel) => {
            const el = document.querySelector(sel);
            if (!el) {
              // quick-find may hide on very narrow; allow missing only there
              if (sel === '#quick-find-btn' && vw <= 640) return;
              clipped.push(sel + ' missing');
              return;
            }
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) {
              if (getComputedStyle(el).display === 'none' || el.hidden) return;
              clipped.push(sel + ' zero-size');
              return;
            }
            if (r.right > vw + 1 || r.left < -1) {
              clipped.push(sel + ' clipped x [' + Math.round(r.left) + ',' + Math.round(r.right) + '] vw=' + vw);
            }
            if (r.top < -1) {
              clipped.push(sel + ' clipped y top=' + Math.round(r.top));
            }
            rects.push({
              sel,
              el,
              l: r.left, r: r.right, t: r.top, b: r.bottom,
            });
          });

          const overlaps = [];
          for (let i = 0; i < rects.length; i++) {
            for (let j = i + 1; j < rects.length; j++) {
              const a = rects[i];
              const b = rects[j];
              // Skip parent/child pairs (scope-switch vs its buttons, skin-switch vs choices)
              if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
              const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l);
              const oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
              if (ox > 2 && oy > 2) {
                overlaps.push(a.sel + ' × ' + b.sel + ' (' + Math.round(ox) + '×' + Math.round(oy) + ')');
              }
            }
          }
          return { clipped, overlaps };
        }, width);
        const tag = `${skin}@${width}`;
        assert(result.clipped.length === 0, tag + ' toolbar fully in viewport' + (result.clipped.length ? (' — ' + result.clipped.join('; ')) : ''));
        assert(result.overlaps.length === 0, tag + ' no control overlaps' + (result.overlaps.length ? (' — ' + result.overlaps.join('; ')) : ''));
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  if (failures) {
    console.error('\n' + failures + ' toolbar assertion(s) failed');
    process.exit(1);
  }
  console.log('\nAll toolbar DOM assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
