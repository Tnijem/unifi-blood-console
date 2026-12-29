/**
 * Assert every topbar control is fully inside the viewport across skins × widths.
 * Focus: HiFi 768–1100 (incl. 1024) where Log out / Refresh / skin switch were clipped.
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
        const clipped = await page.evaluate((vw) => {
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
          ];
          const bad = [];
          selectors.forEach((sel) => {
            const el = document.querySelector(sel);
            if (!el) {
              bad.push(sel + ' missing');
              return;
            }
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) {
              bad.push(sel + ' zero-size');
              return;
            }
            if (r.right > vw + 1 || r.left < -1) {
              bad.push(sel + ' clipped x [' + Math.round(r.left) + ',' + Math.round(r.right) + '] vw=' + vw);
            }
            if (r.top < -1) {
              bad.push(sel + ' clipped y top=' + Math.round(r.top));
            }
          });
          return bad;
        }, width);
        const tag = `${skin}@${width}`;
        assert(clipped.length === 0, tag + ' toolbar fully in viewport' + (clipped.length ? (' — ' + clipped.join('; ')) : ''));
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
