/**
 * Extra acceptance shots: Protect/Access demo link-off, demo simulate-failure UI.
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
const OUT = '/opt/cursor/artifacts';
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

async function shot(page, name) {
  for (const dir of [OUT, OUT_DOCS]) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    console.log('wrote', file);
  }
}

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-extra-'));
const cfg = loadConfig({
  UNIFI_DEMO_MODE: '1',
  UNIFI_PORT: String(port),
  UNIFI_WEB_DIR: path.join(ROOT, 'web'),
  UNIFI_DATA_DIR: dataDir,
  NOC_PUBLIC_ORIGIN: origin,
  NOC_FIRMWARE_UPDATES_ENABLED: '0',
});
const server = await startServer({ config: cfg });
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
try {
  await page.goto(origin + '/?demo=1', { waitUntil: 'networkidle' });
  await page.waitForSelector('#gauge-grid', { timeout: 20000 });
  await page.waitForTimeout(800);

  const protectTab = page.locator('[role="tab"], .nav-tab, button').filter({ hasText: /^Protect/i }).first();
  if (await protectTab.count()) {
    await protectTab.click();
    await page.waitForTimeout(600);
  }

  const links = await page.evaluate(() => {
    const p = document.getElementById('protect-cloud-link');
    const a = document.getElementById('access-cloud-links');
    return {
      protectHtml: p ? p.innerHTML : null,
      accessHtml: a ? a.innerHTML : null,
      protectText: p ? p.textContent.trim() : null,
      accessText: a ? a.textContent.trim() : null,
      protectIsSpan: !!(p && p.querySelector('span.cloud-link-disabled, .cloud-link-disabled')),
      accessIsSpan: !!(a && a.querySelector('span.cloud-link-disabled, .cloud-link-disabled')),
      protectHasAnchor: !!(p && p.querySelector('a[href*="unifi.ui.com"]')),
      accessHasAnchor: !!(a && a.querySelector('a[href*="unifi.ui.com"]')),
    };
  });
  console.log('protect/access:', JSON.stringify(links, null, 2));
  if (!links.protectIsSpan || links.protectHasAnchor) {
    throw new Error('demo Protect link should be disabled span, not an anchor');
  }
  if (!links.accessIsSpan || links.accessHasAnchor) {
    throw new Error('demo Access link should be disabled span, not an anchor');
  }
  if (!/link off/i.test(links.protectText || '') && !/link off/i.test(links.accessText || '')) {
    throw new Error('demo Protect/Access copy should say link off');
  }
  await page.evaluate(() => {
    const el = document.getElementById('protect-cloud-link') || document.getElementById('access-cloud-links');
    if (el) el.scrollIntoView({ block: 'center' });
  });
  await shot(page, 'fw-demo-protect-access-links');

  // Live-shaped URL contract (what non-demo cloudLinkHtml emits)
  const liveHref = 'https://unifi.ui.com/consoles/example-host/protect/dashboard';
  console.log('live protect href shape:', liveHref);

  await page.evaluate(async () => {
    await window.UniFiFirmwareUpdates.openUpdateFlow({ siteId: 'demo-site-north', kind: 'network' });
  });
  await page.waitForSelector('#firmware-update-modal:not([hidden]) [data-fw="demo-fail"]', { timeout: 15000 });
  await shot(page, 'fw-demo-simulate-failure-btn');
  await page.locator('[data-fw="demo-fail"]').click();
  await page.waitForTimeout(700);
  await page.waitForSelector('#firmware-update-modal:not([hidden]) .fw-select, #firmware-update-modal .firmware-plan-table', { timeout: 15000 });
  const title = await page.locator('#firmware-modal-title').textContent();
  console.log('demo-fail plan title:', title);
  await page.evaluate(() => {
    document.querySelectorAll('#firmware-update-modal .fw-select').forEach((b) => {
      b.checked = true;
      b.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
  await page.locator('#firmware-update-modal [data-fw="confirm"]').click();
  await page.waitForSelector('.firmware-job-items', { timeout: 15000 });
  for (let i = 0; i < 40; i++) {
    const done = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.firmware-item-status')].map((n) => n.textContent.trim());
      return items.length && items.every((s) => ['succeeded', 'failed', 'skipped', 'unknown'].includes(s));
    });
    if (done) break;
    await page.waitForTimeout(400);
  }
  await shot(page, 'fw-demo-failure-result');
  const status = await page.evaluate(() =>
    [...document.querySelectorAll('.firmware-item-status')].map((n) => n.textContent.trim()));
  console.log('fail statuses:', status);
  if (!status.includes('failed')) throw new Error('expected failed item from demo-fail UI path');
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
}
