/**
 * Capture acceptance screenshots for all three skins at 1440 / 1024 / 850 / 390,
 * viewport (not only full-page) shots for Robbie tabs, open modals at 390x664,
 * and HiFi music transport (playing + muted) when HIFI_MUSIC_PATH is set.
 * Writes under docs/acceptance/.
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

  const allHeights = {};

  try {
    for (const skin of ['hifi', 'unifi', 'robbie']) {
      allHeights[skin] = {};
      for (const width of WIDTHS) {
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({
          viewport: { width, height },
          deviceScaleFactor: 1,
        });
        await page.goto(`${BASE}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#gauge-grid', { timeout: 30000 });
        await settle(page, 1200);

        // Expand mobile topology for readable devices shots
        if (width <= 390) {
          const toggle = page.locator('#topology-summary-toggle');
          if (await toggle.isVisible().catch(() => false)) {
            if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
            await settle(page, 300);
          }
        }

        const heights = {};
        for (const view of VIEWS) {
          await page.click(view.click);
          await page.waitForSelector(view.wait, { state: 'attached', timeout: 15000 }).catch(() => {});
          await settle(page, 900);
          heights[view.name] = await page.evaluate(() => document.documentElement.scrollHeight);
          const overflowX = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
          heights[view.name + '_overflowX'] = overflowX;
          await shot(page, `${skin}-${view.name}-${width}`);

          // Viewport (not full-page) shots for Robbie at 1440 and 390
          if (skin === 'robbie' && (width === 1440 || width === 390)) {
            const vh = width === 390 ? 844 : 900;
            await page.setViewportSize({ width, height: vh });
            await settle(page, 200);
            await shot(page, `${skin}-${view.name}-viewport-${width}x${vh}`, { fullPage: false });
          }
        }
        allHeights[skin][width] = heights;
        fs.writeFileSync(
          path.join(OUT, `${skin}-heights-${width}.json`),
          JSON.stringify({ skin, width, heights, capturedAt: new Date().toISOString() }, null, 2)
        );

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

    // HiFi music transport shots when the running server has HIFI_MUSIC_PATH configured
    const musicPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await musicPage.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
    await settle(musicPage, 1000);
    const transport = musicPage.locator('#hifi-transport');
    const visible = await transport.isVisible().catch(() => false);
    if (visible) {
      const play = musicPage.locator('#hifi-music-play');
      await play.click();
      await settle(musicPage, 900);
      await shot(musicPage, 'hifi-music-playing-1440', { fullPage: false });
      const next = musicPage.locator('#hifi-music-next');
      if (await next.isVisible().catch(() => false)) {
        const before = await musicPage.locator('#hifi-music-credit').innerText().catch(() => '');
        await next.click();
        await settle(musicPage, 700);
        const after = await musicPage.locator('#hifi-music-credit').innerText().catch(() => '');
        if (before && after && before === after) {
          console.warn('hifi next clicked but credit text unchanged');
        }
        await shot(musicPage, 'hifi-music-next-1440', { fullPage: false });
      }
      const mute = musicPage.locator('#hifi-music-mute');
      await mute.click();
      await settle(musicPage, 400);
      await shot(musicPage, 'hifi-music-muted-1440', { fullPage: false });

      await musicPage.setViewportSize({ width: 390, height: 664 });
      await settle(musicPage, 400);
      // ensure playing for mobile playing shot
      if ((await play.getAttribute('aria-pressed')) !== 'true') await play.click();
      if ((await mute.getAttribute('aria-pressed')) === 'true') await mute.click();
      await settle(musicPage, 500);
      await shot(musicPage, 'hifi-music-playing-390x664', { fullPage: false });
      await mute.click();
      await settle(musicPage, 300);
      await shot(musicPage, 'hifi-music-muted-390x664', { fullPage: false });
    } else {
      console.warn('hifi transport hidden — set HIFI_MUSIC_PATH on the screenshot server for music shots');
    }
    await musicPage.close();

    fs.writeFileSync(path.join(OUT, 'heights-summary.json'), JSON.stringify({ allHeights, capturedAt: new Date().toISOString() }, null, 2));
    console.log('heights summary:', JSON.stringify(allHeights, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
