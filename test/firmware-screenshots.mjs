/**
 * Capture firmware update modal screenshots (confirm / progress / success / fail / UniFi fallback)
 * across HiFi, UniFi, and Robbie skins at 1440 and 390. Writes under /opt/cursor/artifacts and docs/acceptance.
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DOCS = path.join(ROOT, 'docs', 'acceptance');
const OUT_ART = '/opt/cursor/artifacts';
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

async function settle(page, ms = 600) {
  await page.waitForTimeout(ms);
}

async function shot(page, name) {
  for (const dir of [OUT_DOCS, OUT_ART]) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    console.log('wrote', file);
  }
}

async function openConfirm(page) {
  await page.evaluate(async () => {
    await window.UniFiFirmwareUpdates.openUpdateFlow({ siteId: 'demo-site-north', kind: 'network' });
  });
  await page.waitForSelector('#firmware-update-modal:not([hidden])', { timeout: 15000 });
  await page.waitForSelector('.firmware-plan-table, .fw-select', { timeout: 15000 });
  await settle(page, 400);
}

async function runJob(page, { forceFail = false } = {}) {
  await page.evaluate(async (fail) => {
    await window.UniFiFirmwareUpdates.openUpdateFlow({
      siteId: fail ? 'demo-site-south' : 'demo-site-north',
      kind: 'network',
      deviceId: fail ? 'demo-dev-ap-fail' : 'demo-dev-ap-lobby',
      forceFail: fail,
    });
  }, forceFail);
  await page.waitForSelector('#firmware-update-modal:not([hidden])', { timeout: 15000 });
  await settle(page, 300);
  // select all and confirm
  await page.evaluate(() => {
    document.querySelectorAll('.fw-select').forEach((b) => { b.checked = true; b.dispatchEvent(new Event('change', { bubbles: true })); });
  });
  await settle(page, 200);
  const confirm = page.locator('[data-fw="confirm"]');
  await confirm.click();
  await page.waitForSelector('.firmware-job-items', { timeout: 15000 });
  await settle(page, 400);
  await shot(page, page.__skinPrefix + '-firmware-progress');
  // wait for terminal state
  await page.waitForFunction(() => {
    const el = document.querySelector('.firmware-job-items');
    if (!el) return false;
    const text = el.textContent || '';
    return /succeeded|failed|skipped|unknown/.test(text) && !/queued|sending|accepted|updating/.test(
      Array.from(document.querySelectorAll('.firmware-item-status')).map((n) => n.textContent).join(' ')
    );
  }, { timeout: 20000 }).catch(() => {});
  // Poll a bit more for job footer refresh
  for (let i = 0; i < 30; i++) {
    const status = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.firmware-item-status')).map((n) => n.textContent.trim());
      return items;
    });
    if (status.length && status.every((s) => ['succeeded', 'failed', 'skipped', 'unknown'].includes(s))) break;
    await settle(page, 400);
  }
  await settle(page, 500);
}

async function main() {
  fs.mkdirSync(OUT_DOCS, { recursive: true });
  fs.mkdirSync(OUT_ART, { recursive: true });
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-shot-'));
  const cfg = loadConfig({
    UNIFI_DEMO_MODE: '1',
    UNIFI_PORT: String(port),
    UNIFI_WEB_DIR: './web',
    UNIFI_DATA_DIR: dataDir,
    UNIFI_CACHE_TTL_SEC: '120',
    NOC_PUBLIC_ORIGIN: origin,
    NOC_FIRMWARE_UPDATES_ENABLED: '0',
  });
  const server = await startServer({ config: cfg });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    for (const skin of ['hifi', 'unifi', 'robbie']) {
      for (const width of [1440, 390]) {
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
        page.__skinPrefix = `${skin}-firmware-${width}`;
        await page.goto(`${origin}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#gauge-grid', { timeout: 30000 });
        await page.waitForFunction(() => !!(window.UniFiFirmwareUpdates && window.UniFiFirmwareUpdates.openUpdateFlow), { timeout: 15000 });
        await settle(page, 800);

        // Confirm dialog
        await openConfirm(page);
        await shot(page, `${skin}-firmware-confirm-${width}`);

        // UniFi fallback (console)
        await page.evaluate(async () => {
          await window.UniFiFirmwareUpdates.openUpdateFlow({
            kind: 'console',
            current: '4.0.6',
            target: '4.1.13',
          });
        });
        await settle(page, 400);
        await shot(page, `${skin}-firmware-unifi-fallback-${width}`);

        // Progress + success
        await page.evaluate(() => {
          const m = document.getElementById('firmware-update-modal');
          if (m) m.hidden = true;
        });
        await runJob(page, { forceFail: false });
        await shot(page, `${skin}-firmware-success-${width}`);

        // Fail path
        await page.evaluate(() => {
          const m = document.getElementById('firmware-update-modal');
          if (m) m.hidden = true;
        });
        await runJob(page, { forceFail: true });
        await shot(page, `${skin}-firmware-fail-${width}`);

        await page.close();
      }
    }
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
