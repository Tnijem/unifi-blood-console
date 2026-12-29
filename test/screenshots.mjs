/**
 * Capture acceptance screenshots for all three skins at 1440 / 1024 / 850 / 390,
 * plus open modals at 390x664. Writes under docs/acceptance/.
 * Also records page scroll heights into docs/acceptance/heights.json.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'acceptance');
const BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8787';
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

const WIDTHS = [1440, 1024, 850, 390];
const VIEWS = [
  { name: 'devices', click: '#tab-devices', wait: '#topology-map' },
  { name: 'agents', click: '#tab-agents', wait: '#agents-list' },
  { name: 'activity', click: '#tab-activity', wait: '#activity-timeline' },
];

async function settle(page, ms = 800) {
  await page.waitForTimeout(ms);
}

async function shot(page, name, opts) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot(Object.assign({ path: file, fullPage: true }, opts || {}));
  console.log('wrote', path.relative(ROOT, file));
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    for (const skin of ['hifi', 'unifi', 'robbie']) {
      for (const width of WIDTHS) {
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({
          viewport: { width, height },
          deviceScaleFactor: 1,
        });
        await page.goto(`${BASE}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#gauge-grid', { timeout: 30000 });
        await settle(page, 1200);

        const heights = {};
        for (const view of VIEWS) {
          await page.click(view.click);
          await page.waitForSelector(view.wait, { timeout: 15000 }).catch(() => {});
          await settle(page, 900);
          heights[view.name] = await page.evaluate(() => document.documentElement.scrollHeight);
          const overflowX = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
          heights[view.name + '_overflowX'] = overflowX;
          await shot(page, `${skin}-${view.name}-${width}`);
        }
        fs.writeFileSync(
          path.join(OUT, `${skin}-heights-${width}.json`),
          JSON.stringify({ skin, width, heights, capturedAt: new Date().toISOString() }, null, 2)
        );

        // Empty / unavailable-ish: Agents table empty filter via search if present —
        // capture Protect scope (existing page) as "scope" state.
        await page.click('#tab-devices');
        await settle(page, 400);
        const protectBtn = await page.$('#scope-switch [data-scope="protect"]');
        if (protectBtn && await protectBtn.isVisible()) {
          await protectBtn.click();
          await settle(page, 700);
          await shot(page, `${skin}-scope-protect-${width}`);
          const allBtn = await page.$('#scope-switch [data-scope="all"]');
          if (allBtn && await allBtn.isVisible()) await allBtn.click();
          await settle(page, 400);
        }

        await page.close();
      }

      // Modal at 390x664
      const modalPage = await browser.newPage({ viewport: { width: 390, height: 664 } });
      await modalPage.goto(`${BASE}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
      await modalPage.waitForSelector('#gauge-grid', { timeout: 30000 });
      await settle(modalPage, 1000);
      const clickable = await modalPage.$('#gauge-grid .gauge-card, #gauge-grid [role="button"], #gauge-grid button, .gauge-tile, .vu-wrap');
      if (clickable) {
        await clickable.click();
        await modalPage.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 8000 });
        await settle(modalPage, 700);
        await shot(modalPage, `${skin}-modal-390x664`, { fullPage: false });
      } else {
        console.warn('no gauge click target for modal shot', skin);
      }

      // Device card modal if available
      await modalPage.keyboard.press('Escape');
      await settle(modalPage, 300);
      const card = await modalPage.$('.device-card');
      if (card) {
        await card.click();
        await modalPage.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 5000 }).catch(() => {});
        await settle(modalPage, 600);
        await shot(modalPage, `${skin}-device-modal-390x664`, { fullPage: false });
      }
      await modalPage.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
