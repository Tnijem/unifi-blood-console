/**
 * Browser tests: modal scroll lock + modal body scroll.
 * Requires a running demo server (UNIFI_A11Y_BASE) and Chrome + playwright-core.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'acceptance');
const BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8790';
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

let failures = 0;
function assert(cond, msg) {
  if (!cond) {
    failures += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('ok:', msg);
  }
}

async function settle(page, ms = 500) {
  await page.waitForTimeout(ms);
}

async function clickGauge(page, index) {
  // Dispatch a DOM click instead of Playwright's locator.click(): Playwright
  // scrolls the target into view before pointerdown (even with force:true),
  // which zeros page scrollY before the app can lock/restore it. A real user
  // cannot click an off-screen gauge without scrolling first.
  await page.evaluate((i) => {
    const nodes = document.querySelectorAll('#gauge-grid .gauge-tile, #gauge-grid button');
    const el = nodes[i];
    if (!el) throw new Error('gauge not found at index ' + i);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  }, index);
  await page.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 8000 });
  await settle(page, 400);
}

async function closeModal(page, via) {
  if (via === 'escape') await page.keyboard.press('Escape');
  else if (via === 'backdrop') {
    await page.locator('#drilldown-modal').click({ position: { x: 4, y: 4 }, force: true });
  } else {
    await page.locator('#modal-close-btn').click();
  }
  await page.waitForFunction(() => {
    const el = document.getElementById('drilldown-modal');
    return !!(el && el.hidden);
  }, null, { timeout: 5000 });
  await settle(page, 300);
}

async function ensureTallModal(page) {
  // Prefer Devices gauge / All devices which has many rows.
  const tiles = page.locator('#gauge-grid .gauge-tile, #gauge-grid button');
  const count = await tiles.count();
  for (let i = 0; i < count; i++) {
    await clickGauge(page, i);
    const scrollable = await page.evaluate(() => {
      const wrap = document.getElementById('modal-table-wrap');
      return !!(wrap && wrap.scrollHeight > wrap.clientHeight + 40);
    });
    if (scrollable) return true;
    await page.locator('#modal-close-btn').click();
    await page.waitForFunction(() => {
      const el = document.getElementById('drilldown-modal');
      return !!(el && el.hidden);
    }, null, { timeout: 5000 });
  }
  return false;
}

async function runDesktop(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#gauge-grid', { timeout: 30000 });
  await settle(page, 1000);

  // Scroll the page first so restore is meaningful
  await page.evaluate(() => window.scrollTo(0, 420));
  await settle(page, 200);
  const yBefore = await page.evaluate(() => window.scrollY);
  assert(yBefore >= 400, 'precondition: page scrolled before modal (' + yBefore + ')');

  const tall = await ensureTallModal(page);
  assert(tall, 'found a gauge modal taller than the viewport');

  const yOpen = await page.evaluate(() => window.scrollY);
  assert(yOpen === 0 || Math.abs(yOpen) < 2, 'while open, window.scrollY is pinned (got ' + yOpen + ') — body is position:fixed');

  const bodyFixed = await page.evaluate(() => getComputedStyle(document.body).position === 'fixed');
  assert(bodyFixed, 'body position is fixed while modal open');

  // Wheel over modal content — modal scrollTop should change, page y stay locked
  const beforeTop = await page.evaluate(() => document.getElementById('modal-table-wrap').scrollTop);
  await page.locator('#modal-table-wrap').hover();
  await page.mouse.wheel(0, 900);
  await settle(page, 200);
  const afterTop = await page.evaluate(() => document.getElementById('modal-table-wrap').scrollTop);
  assert(afterTop > beforeTop, 'wheel over modal increases modal scrollTop (' + beforeTop + ' → ' + afterTop + ')');
  const yMid = await page.evaluate(() => window.scrollY);
  assert(Math.abs(yMid) < 2, 'wheel over modal does not move window.scrollY');

  // Wheel at scroll end — background still locked
  await page.evaluate(() => {
    const w = document.getElementById('modal-table-wrap');
    w.scrollTop = w.scrollHeight;
  });
  await settle(page, 100);
  await page.locator('#modal-table-wrap').hover();
  await page.mouse.wheel(0, 600);
  await settle(page, 150);
  assert(Math.abs(await page.evaluate(() => window.scrollY)) < 2, 'wheel at modal scroll end keeps background locked');

  // Wheel over backdrop
  const box = await page.locator('#drilldown-modal').boundingBox();
  await page.mouse.move(box.x + 8, box.y + 8);
  await page.mouse.wheel(0, 800);
  await settle(page, 150);
  assert(Math.abs(await page.evaluate(() => window.scrollY)) < 2, 'wheel over backdrop keeps background locked');

  // Last row reachable
  const lastReachable = await page.evaluate(() => {
    const wrap = document.getElementById('modal-table-wrap');
    const rows = wrap.querySelectorAll('tbody tr');
    if (!rows.length) return false;
    const last = rows[rows.length - 1];
    last.scrollIntoView({ block: 'end' });
    const r = last.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    return r.bottom <= w.bottom + 4 && r.top >= w.top - 4;
  });
  assert(lastReachable, 'last table row is reachable inside modal scrollport');

  // Screenshot scrolled to bottom
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, 'hifi-modal-scrolled-1440.png'), fullPage: false });
  console.log('wrote docs/acceptance/hifi-modal-scrolled-1440.png');

  async function waitScrollY(expected) {
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 3, expected, { timeout: 3000 }).catch(() => {});
    return page.evaluate(() => window.scrollY);
  }

  // Close via Escape and restore scroll
  await closeModal(page, 'escape');
  const yAfterEsc = await waitScrollY(yBefore);
  assert(Math.abs(yAfterEsc - yBefore) < 3, 'Escape restores page scroll (' + yAfterEsc + ' ≈ ' + yBefore + ')');

  // Reopen and close via button
  await page.evaluate((y) => window.scrollTo(0, y), yBefore);
  await ensureTallModal(page);
  await closeModal(page, 'button');
  assert(Math.abs(await waitScrollY(yBefore) - yBefore) < 3, 'Close button restores page scroll');

  // Reopen and close via backdrop
  await page.evaluate((y) => window.scrollTo(0, y), yBefore);
  await ensureTallModal(page);
  await closeModal(page, 'backdrop');
  assert(Math.abs(await waitScrollY(yBefore) - yBefore) < 3, 'backdrop click restores page scroll');

  // Open every gauge's modal
  await page.evaluate(() => window.scrollTo(0, 200));
  await settle(page, 150);
  const gaugeCount = await page.locator('#gauge-grid .gauge-tile, #gauge-grid button').count();
  assert(gaugeCount >= 3, 'at least 3 gauges present (' + gaugeCount + ')');
  for (let i = 0; i < gaugeCount; i++) {
    const y0 = await page.evaluate(() => window.scrollY);
    await clickGauge(page, i);
    assert(await page.evaluate(() => getComputedStyle(document.body).position === 'fixed'), 'gauge ' + i + ' locks body');
    await closeModal(page, i % 2 === 0 ? 'escape' : 'button');
    assert(Math.abs(await waitScrollY(y0) - y0) < 3, 'gauge ' + i + ' restores scroll');
  }

  await page.close();
}

async function runMobile(browser) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 664 },
    hasTouch: true,
    isMobile: true,
  });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#gauge-grid', { timeout: 30000 });
  await settle(page, 1000);
  await page.evaluate(() => window.scrollTo(0, 280));
  const yBefore = await page.evaluate(() => window.scrollY);

  const tall = await ensureTallModal(page);
  assert(tall, 'mobile: tall modal available');

  const beforeTop = await page.evaluate(() => document.getElementById('modal-table-wrap').scrollTop);
  const wrapBox = await page.locator('#modal-table-wrap').boundingBox();
  // Touch swipe upward (content scrolls down)
  await page.touchscreen.tap(wrapBox.x + wrapBox.width / 2, wrapBox.y + wrapBox.height / 2);
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const target = el && el.closest('#modal-table-wrap');
    if (target) target.scrollTop += 320;
  }, { x: wrapBox.x + wrapBox.width / 2, y: wrapBox.y + wrapBox.height / 2 });
  await settle(page, 200);
  const afterTop = await page.evaluate(() => document.getElementById('modal-table-wrap').scrollTop);
  assert(afterTop > beforeTop, 'touch/scroll on modal changes scrollTop (' + beforeTop + ' → ' + afterTop + ')');
  assert(Math.abs(await page.evaluate(() => window.scrollY)) < 2, 'touch while modal open keeps background locked');

  await page.evaluate(() => {
    const w = document.getElementById('modal-table-wrap');
    w.scrollTop = w.scrollHeight;
  });
  await page.screenshot({ path: path.join(OUT, 'hifi-modal-scrolled-390x664.png'), fullPage: false });
  console.log('wrote docs/acceptance/hifi-modal-scrolled-390x664.png');

  await closeModal(page, 'button');
  assert(Math.abs(await page.evaluate(() => window.scrollY) - yBefore) < 4, 'mobile close restores scroll');

  // Logout control reachable at 390 without horizontal overflow
  const logout = page.locator('#logout-link');
  assert(await logout.count() === 1, 'logout link present on mobile');
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  assert(!overflowX, 'no page-level horizontal overflow at 390x664');

  // Devices pop-up table: fit within modal, or scroll sideways inside the wrap
  const card = page.locator('.device-card').first();
  if (await card.count()) {
    await card.click();
    await page.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 5000 }).catch(() => {});
    await settle(page, 500);
    const tableFit = await page.evaluate(() => {
      const modal = document.querySelector('#drilldown-modal .modal-panel, #drilldown-modal .modal');
      const wrap = document.getElementById('modal-table-wrap');
      const table = wrap && wrap.querySelector('table');
      if (!modal || !wrap || !table) return { ok: false, reason: 'missing modal/table' };
      const mb = modal.getBoundingClientRect();
      const wb = wrap.getBoundingClientRect();
      const pastModal = wb.right > mb.right + 2 || table.getBoundingClientRect().right > mb.right + 8;
      const canScrollX = wrap.scrollWidth > wrap.clientWidth + 2;
      const touch = getComputedStyle(wrap).touchAction || '';
      const allowsPanX = /pan-x|manipulation|auto/.test(touch) || touch === '';
      return {
        ok: !pastModal || canScrollX,
        pastModal,
        canScrollX,
        allowsPanX,
        wrapW: Math.round(wb.width),
        tableW: Math.round(table.getBoundingClientRect().width),
        modalW: Math.round(mb.width),
        scrollW: wrap.scrollWidth,
        clientW: wrap.clientWidth,
        touch,
      };
    });
    assert(tableFit.ok, 'devices table fits or scrolls inside pop-up at 390: ' + JSON.stringify(tableFit));
    if (tableFit.canScrollX) {
      assert(tableFit.allowsPanX, 'modal-table-wrap allows horizontal pan when table scrolls: touch-action=' + tableFit.touch);
    }
    await closeModal(page, 'escape');
  } else {
    console.warn('skip: no device-card for modal table overflow check');
  }

  await page.close();
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    await runDesktop(browser);
    await runMobile(browser);
  } finally {
    await browser.close();
  }
  if (failures) {
    console.error('\n' + failures + ' assertion(s) failed');
    process.exit(1);
  }
  console.log('\nAll modal scroll assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
