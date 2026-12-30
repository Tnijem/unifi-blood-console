/**
 * Capture large-fleet (51-site) acceptance screenshots for all three skins
 * at 1440 / 1024 / 390. Writes docs/acceptance/large-*.png and heights JSON.
 *
 * Usage: UNIFI_A11Y_BASE=http://127.0.0.1:8792 node test/screenshots-large.mjs
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'acceptance', 'large');
const BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8792';
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const WIDTHS = [1440, 1024, 390];
const SKINS = ['hifi', 'unifi', 'robbie'];

async function settle(page, ms = 700) {
  await page.waitForTimeout(ms);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const report = {};

  try {
    for (const skin of SKINS) {
      report[skin] = {};
      for (const width of WIDTHS) {
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
        await page.goto(`${BASE}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#gauge-grid', { timeout: 30000 });
        await page.click('#tab-devices');
        await page.waitForSelector('#topology-map', { state: 'attached', timeout: 15000 });
        await settle(page, 1000);

        // Default phone state keeps topology collapsed for height; expand only for map shot.
        let topoExpanded = false;
        if (width <= 390) {
          const toggle = page.locator('#topology-summary-toggle');
          if (await toggle.isVisible().catch(() => false)) {
            topoExpanded = (await toggle.getAttribute('aria-expanded')) === 'true';
          }
        }

        const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        const mapMeta = await page.evaluate(() => {
          const host = document.getElementById('topology-map');
          const labels = [...(host ? host.querySelectorAll('.topology-node-label') : [])].map((t) => t.textContent.trim());
          let problemSites = 0;
          let problemNamed = 0;
          const problemNames = [];
          (host ? host.querySelectorAll('.topology-node') : []).forEach((g) => {
            const id = g.getAttribute('data-node-id') || '';
            if (id.indexOf('site:') !== 0) return;
            const prob = g.classList.contains('crit') || g.classList.contains('warn') || g.classList.contains('offline');
            if (!prob) return;
            problemSites += 1;
            const lab = g.querySelector('.topology-node-label');
            if (lab) {
              problemNamed += 1;
              problemNames.push(lab.textContent.trim());
            }
          });
          const svg = host && host.querySelector('.topology-svg');
          const vb = svg && svg.viewBox && svg.viewBox.baseVal;
          return {
            labels: labels.length,
            problemSites,
            problemNamed,
            problemNames,
            viewBox: vb ? { w: vb.width, h: vb.height } : null,
            mapCssH: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
          };
        });

        report[skin][width] = {
          scrollHeight,
          topoExpanded,
          ...mapMeta,
          capturedAt: new Date().toISOString(),
        };

        const prefix = `large-${skin}-devices-${width}`;
        await page.screenshot({ path: path.join(OUT, `${prefix}.png`), fullPage: true });
        console.log('wrote', `docs/acceptance/large/${prefix}.png`, 'h=' + scrollHeight,
          `problems ${mapMeta.problemNamed}/${mapMeta.problemSites} named`);

        // Viewport crop of the topology panel for eye-check
        const map = page.locator('#topology-map, #section-topology');
        if (await map.count()) {
          if (width <= 390) {
            const toggle = page.locator('#topology-summary-toggle');
            if (await toggle.isVisible().catch(() => false) && (await toggle.getAttribute('aria-expanded')) !== 'true') {
              await toggle.click();
              await settle(page, 400);
            }
          }
          await page.locator('#section-topology').screenshot({
            path: path.join(OUT, `large-${skin}-topology-${width}.png`),
          });
          console.log('wrote', `docs/acceptance/large/large-${skin}-topology-${width}.png`);
        }

        fs.writeFileSync(
          path.join(OUT, `large-${skin}-heights-${width}.json`),
          JSON.stringify(report[skin][width], null, 2)
        );
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  fs.writeFileSync(path.join(OUT, 'large-heights-summary.json'), JSON.stringify(report, null, 2));
  console.log('\nSummary:');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
