/**
 * Browser test: firmware dialog must stack ABOVE the device drilldown and be
 * clickable with real pointer events (not element.click()).
 *
 * Repro path: Devices gauge → All → Update.
 * Runs all three skins at 1440×900 and 390×664.
 *
 * This test must FAIL on 21903ab (firmware z-index 80 under drilldown 100).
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
const OUT_ART = '/opt/cursor/artifacts';
const OUT_DOCS = path.join(ROOT, 'docs', 'acceptance');
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const SKINS = ['hifi', 'unifi', 'robbie'];
const VIEWPORTS = [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 664 },
];

let failures = 0;
function assert(cond, msg) {
  if (!cond) {
    failures += 1;
    console.error('FAIL:', msg);
    const err = new Error(msg);
    err.assertion = true;
    throw err;
  }
  console.log('ok:', msg);
}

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
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    console.log('wrote', file);
  }
}

/** Real pointer click via Playwright mouse — not element.click() from script. */
async function pointerClick(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('no bounding box for pointer click');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
}

async function setSkin(page, skin) {
  await page.evaluate((s) => {
    localStorage.setItem('unifi_console_skin', s);
  }, skin);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#gauge-grid .gauge-tile, #gauge-grid button', { timeout: 20000 });
  await settle(page, 500);
}

async function openDevicesAll(page) {
  // Devices gauge is the second tile (index 1): sites, devices, firmware, ...
  const devices = page.locator('#gauge-grid [data-gauge="devices"]');
  assert(await devices.count() > 0, 'Devices gauge present');
  await pointerClick(page, devices);
  await page.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 15000 });
  await settle(page, 400);

  const allBtn = page.locator('#modal-status-filter [data-status="all"]');
  if (await allBtn.count()) {
    await pointerClick(page, allBtn);
    await settle(page, 200);
  }
}

async function findUpdateButton(page) {
  // Prefer a visible Update in the table Action column, else detail pane.
  const candidates = page.locator(
    '#drilldown-modal:not([hidden]) button.firmware-update-btn, ' +
    '#drilldown-modal:not([hidden]) [data-fw-action="device"], ' +
    '#drilldown-modal:not([hidden]) [data-fw-action="site"]'
  );
  const n = await candidates.count();
  for (let i = 0; i < n; i++) {
    const btn = candidates.nth(i);
    if (await btn.isVisible()) return btn;
  }
  // Click a row that has an update so the detail pane shows Update.
  const rowBtn = page.locator('#drilldown-modal .firmware-update-btn').first();
  if (await rowBtn.count()) return rowBtn;
  return null;
}

async function assertFirmwareOnTop(page, label, { expectConfirm = false } = {}) {
  const fw = page.locator('#firmware-update-modal:not([hidden])');
  await fw.waitFor({ state: 'visible', timeout: 15000 });

  const bodyText = await page.locator('#firmware-modal-body').innerText().catch(() => '');
  assert(!/origin not allowed/i.test(bodyText), `${label}: preview must not fail origin check`);

  const z = await page.evaluate(() => {
    const fwEl = document.getElementById('firmware-update-modal');
    const dd = document.getElementById('drilldown-modal');
    const fwZ = parseInt(getComputedStyle(fwEl).zIndex, 10) || 0;
    const ddZ = parseInt(getComputedStyle(dd).zIndex, 10) || 0;
    return { fwZ, ddZ, fwHidden: fwEl.hidden, ddHidden: dd.hidden };
  });
  assert(z.fwZ > z.ddZ, `${label}: firmware z-index ${z.fwZ} > drilldown ${z.ddZ}`);
  assert(!z.fwHidden, `${label}: firmware modal visible`);
  assert(!z.ddHidden, `${label}: drilldown still open underneath`);

  if (expectConfirm) {
    await page.waitForSelector('#firmware-update-modal [data-fw="confirm"]', { timeout: 10000 });
  }

  // Prefer the confirm button center — that is exactly what was unclickable on 21903ab.
  const target = page.locator(
    expectConfirm
      ? '#firmware-update-modal [data-fw="confirm"]'
      : '#firmware-update-modal [data-fw="confirm"], #firmware-update-modal [data-fw="cancel"], #firmware-update-modal [data-fw="close"]'
  ).first();
  await target.waitFor({ state: 'visible', timeout: 10000 });
  const box = await target.boundingBox();
  assert(!!box && box.width > 8 && box.height > 8, `${label}: firmware control has geometry`);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return { ok: false, tag: null, id: null, inDd: false };
    const inFw = !!(el.closest && el.closest('#firmware-update-modal'));
    const inDd = !!(el.closest && el.closest('#drilldown-modal'));
    const fwAttr = el.getAttribute && el.getAttribute('data-fw');
    return {
      ok: inFw && !inDd,
      tag: el.tagName,
      id: el.id || (el.className && String(el.className).slice(0, 48)),
      fwAttr: fwAttr || null,
      inDd,
    };
  }, { x: cx, y: cy });
  assert(hit.ok, `${label}: elementFromPoint at control center hits firmware (got ${hit.tag}.${hit.id} inDd=${hit.inDd})`);
  if (expectConfirm) {
    assert(hit.fwAttr === 'confirm' || hit.tag === 'BUTTON', `${label}: confirm button is the top hit (attr=${hit.fwAttr})`);
  }
  return target;
}

async function runCase(browser, base, skin, vp) {
  const label = `${skin}@${vp.name}`;
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  page.__skinPrefix = `${skin}-${vp.name}`;
  try {
    await page.goto(base + '/?demo=1', { waitUntil: 'networkidle', timeout: 60000 });
    await setSkin(page, skin);
    await openDevicesAll(page);

    let updateBtn = await findUpdateButton(page);
    if (!updateBtn) {
      // Firmware gauge path as alternate entry that still opens drilldown + Update.
      await page.locator('#modal-close-btn').click().catch(() => {});
      await settle(page, 200);
      const fwGauge = page.locator('#gauge-grid [data-gauge="firmware"]');
      await pointerClick(page, fwGauge);
      await page.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 15000 });
      await settle(page, 400);
      const allBtn = page.locator('#modal-status-filter [data-status="all"]');
      if (await allBtn.count()) await pointerClick(page, allBtn);
      updateBtn = await findUpdateButton(page);
    }
    assert(!!updateBtn, `${label}: Update button found in drilldown`);
    if (!updateBtn) {
      await shot(page, `fw-stack-FAIL-no-update-${skin}-${vp.name}`);
      await page.close();
      return;
    }

    await pointerClick(page, updateBtn);
    await settle(page, 700);
    // Network Update should open the confirm plan; console/protect fall back without confirm.
    const kind = await updateBtn.getAttribute('data-kind').catch(() => 'network');
    const expectConfirm = !kind || kind === 'network';
    await assertFirmwareOnTop(page, label + ' after Update', { expectConfirm });
    await shot(page, `fw-stack-${skin}-${vp.name}`);

    if (expectConfirm) {
      // Enable confirm (checkboxes may already be preselected) then prove pointer can press it.
      await page.evaluate(() => {
        document.querySelectorAll('#firmware-update-modal .fw-select').forEach((b) => {
          b.checked = true;
          b.dispatchEvent(new Event('change', { bubbles: true }));
        });
      });
      await settle(page, 200);
      const confirm = page.locator('#firmware-update-modal [data-fw="confirm"]');
      assert(await confirm.isEnabled(), `${label}: confirm enabled after selection`);
      await assertFirmwareOnTop(page, label + ' confirm enabled', { expectConfirm: true });
      // Cancel via pointer — same stacking plane as confirm — then reopen for Escape.
      const cancel = page.locator('#firmware-update-modal [data-fw="cancel"]').first();
      await pointerClick(page, cancel);
    } else {
      const cancel = page.locator('#firmware-update-modal [data-fw="cancel"], #firmware-update-modal [data-fw="close"]').first();
      await pointerClick(page, cancel);
    }
    await settle(page, 300);
    const closed = await page.evaluate(() => {
      const fw = document.getElementById('firmware-update-modal');
      const dd = document.getElementById('drilldown-modal');
      return { fwHidden: !!(fw && fw.hidden), ddOpen: !!(dd && !dd.hidden) };
    });
    assert(closed.fwHidden, `${label}: firmware closed via pointer cancel`);
    assert(closed.ddOpen, `${label}: drilldown still open after firmware close`);

    // Re-open and verify Escape returns to drilldown (does not close both).
    updateBtn = await findUpdateButton(page);
    assert(!!updateBtn, `${label}: Update still available for Escape check`);
    await pointerClick(page, updateBtn);
    await settle(page, 700);
    await assertFirmwareOnTop(page, label + ' before Escape', { expectConfirm });
    await page.keyboard.press('Escape');
    await settle(page, 300);
    const afterEsc = await page.evaluate(() => {
      const fw = document.getElementById('firmware-update-modal');
      const dd = document.getElementById('drilldown-modal');
      return { fwHidden: !!(fw && fw.hidden), ddOpen: !!(dd && !dd.hidden) };
    });
    assert(afterEsc.fwHidden, `${label}: Escape closes firmware`);
    assert(afterEsc.ddOpen, `${label}: Escape leaves drilldown open`);

    // Scroll lock depth: body should stay locked while drilldown remains.
    const locked = await page.evaluate(() => getComputedStyle(document.body).position === 'fixed' ||
      document.documentElement.style.overflow === 'hidden' ||
      document.body.style.overflow === 'hidden');
    assert(locked, `${label}: background scroll still locked under drilldown`);

    await page.locator('#modal-close-btn').click();
    await settle(page, 200);
  } catch (err) {
    if (!(err && err.assertion)) {
      failures += 1;
      console.error('FAIL:', label, err && err.message ? err.message : err);
    }
    try { await shot(page, `fw-stack-ERROR-${skin}-${vp.name}`); } catch (_) {}
  } finally {
    await page.close();
  }
}

async function main() {
  fs.mkdirSync(OUT_ART, { recursive: true });
  fs.mkdirSync(OUT_DOCS, { recursive: true });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-stack-'));
  const cfg = loadConfig({
    UNIFI_DEMO_MODE: '1',
    UNIFI_PORT: String(port),
    UNIFI_WEB_DIR: path.join(ROOT, 'web'),
    UNIFI_DATA_DIR: dataDir,
    UNIFI_CACHE_TTL_SEC: '60',
    NOC_FIRMWARE_UPDATES_ENABLED: '0',
    NOC_PUBLIC_ORIGIN: origin,
  });
  const server = await startServer({ config: cfg });
  const base = origin;
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    for (const skin of SKINS) {
      for (const vp of VIEWPORTS) {
        await runCase(browser, base, skin, vp);
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  }

  if (failures) {
    console.error(`\nfirmware-modal-stack: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log('\nfirmware-modal-stack: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
