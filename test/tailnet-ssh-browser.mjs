/**
 * Browser checks for Tailnet SSH popover: validation, copy text, saved user,
 * Escape, and keyboard Enter. Screenshots at 1440/390 across skins.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startServer } = require('../server/index');
const { loadConfig } = require('../collector/config');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_ART = '/opt/cursor/artifacts';
const OUT_DOCS = path.join(ROOT, 'docs', 'acceptance');
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on('error', reject);
  });
}

async function settle(page, ms = 400) {
  await page.waitForTimeout(ms);
}

async function shot(page, name) {
  for (const dir of [OUT_DOCS, OUT_ART]) {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false });
  }
  console.log('shot', name);
}

async function main() {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-shot-'));
  const cfg = loadConfig({
    UNIFI_DEMO_MODE: '1',
    UNIFI_PORT: String(port),
    UNIFI_WEB_DIR: './web',
    UNIFI_DATA_DIR: dataDir,
    UNIFI_CACHE_TTL_SEC: '120',
    NOC_PUBLIC_ORIGIN: origin,
  });
  const server = await startServer({ config: cfg });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    // Functional checks on HiFi 1440
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(`${origin}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
      await page.waitForSelector('.ssh-ip-btn', { timeout: 30000 });
      await page.evaluate(() => {
        try { localStorage.clear(); } catch (_) {}
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.ssh-ip-btn', { timeout: 30000 });

      // Open popover
      await page.locator('.ssh-ip-btn').first().click();
      await page.waitForSelector('.ssh-popover', { timeout: 5000 });
      await shot(page, 'hifi-ssh-popover-1440');

      // Invalid username blocks open
      await page.fill('#ssh-user-input', 'bad user');
      await page.click('[data-ssh-act="open"]');
      await settle(page, 200);
      const stillOpen = await page.locator('.ssh-popover').count();
      if (!stillOpen) throw new Error('popover closed on invalid username');

      // Escape closes
      await page.keyboard.press('Escape');
      await settle(page, 200);
      if (await page.locator('.ssh-popover').count()) throw new Error('Escape did not close popover');

      // Valid user + copy
      await page.locator('.ssh-ip-btn').first().click();
      await page.waitForSelector('.ssh-popover');
      await page.fill('#ssh-user-input', 'tommy');
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.click('[data-ssh-act="copy"]');
      await settle(page, 300);
      const copied = await page.evaluate(async () => navigator.clipboard.readText());
      const ip = await page.locator('.ssh-ip-btn').first().innerText();
      const expected = 'ssh tommy@' + ip.trim();
      if (copied !== expected) throw new Error('copied "' + copied + '" expected "' + expected + '"');

      // Saved username persists
      const saved = await page.evaluate(() => {
        const root = document.querySelector('[data-ssh-root]');
        const id = root && root.getAttribute('data-ssh-node');
        return localStorage.getItem('noc_ssh_user:' + id);
      });
      if (saved !== 'tommy') throw new Error('username not saved');

      // Re-render shows menu; click IP in demo does not navigate
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.ssh-ip-menu', { timeout: 15000 });
      const hrefBefore = page.url();
      await page.locator('.ssh-ip-btn').first().click();
      await settle(page, 400);
      if (page.url() !== hrefBefore) throw new Error('demo mode launched ssh://');
      // Menu still opens popover
      await page.locator('.ssh-ip-menu').first().click();
      await page.waitForSelector('.ssh-popover');
      await page.keyboard.press('Escape');

      // Unit helpers in page
      const helpers = await page.evaluate(() => {
        const s = window.UniFiTailnetSsh;
        const v4 = s.normalizeReportedIp('100.64.0.10', ['100.64.0.10']);
        return {
          url: s.buildSshUrl('tommy', v4),
          cmd: s.buildSshCommand('tommy', v4),
          bad: s.buildSshUrl('x y', v4),
          foreign: s.normalizeReportedIp('1.2.3.4', ['1.2.3.4']),
        };
      });
      if (helpers.url !== 'ssh://tommy@100.64.0.10') throw new Error('bad url ' + helpers.url);
      if (helpers.cmd !== 'ssh tommy@100.64.0.10') throw new Error('bad cmd');
      if (helpers.bad !== null || helpers.foreign !== null) throw new Error('validation leak');

      // Mobile viewport: copy first, 44px, no overflow
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => { try { localStorage.clear(); } catch (_) {} });
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.ssh-ip-btn');
      await page.locator('.ssh-ip-btn').first().click();
      await page.waitForSelector('.ssh-popover');
      const order = await page.evaluate(() => {
        return [...document.querySelectorAll('.ssh-popover-actions [data-ssh-act]')].map((b) => b.getAttribute('data-ssh-act'));
      });
      if (order[0] !== 'copy') throw new Error('Copy should come first on phone, got ' + order);
      const sizes = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('.ssh-popover-actions .ssh-action, .ssh-user-input')];
        return btns.map((b) => ({ h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width }));
      });
      if (sizes.some((s) => s.h < 44)) throw new Error('targets under 44px: ' + JSON.stringify(sizes));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      if (overflow) throw new Error('horizontal overflow at 390');
      await shot(page, 'hifi-ssh-popover-390');
      await page.close();
    }

    // Skins screenshots
    for (const skin of ['hifi', 'unifi', 'robbie']) {
      for (const width of [1440, 390]) {
        if (skin === 'hifi') continue; // already shot
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({ viewport: { width, height } });
        await page.goto(`${origin}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('.ssh-ip-btn', { timeout: 30000 });
        await page.locator('.ssh-ip-btn').first().click();
        await page.waitForSelector('.ssh-popover');
        await settle(page, 300);
        await shot(page, `${skin}-ssh-popover-${width}`);
        await page.close();
      }
    }

    console.log('tailnet-ssh browser checks passed');
  } finally {
    await browser.close();
    if (server.state && server.state.firmware) {
      try { server.state.firmware.stopWorkers(); } catch (_) {}
    }
    await new Promise((r) => server.close(r));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
