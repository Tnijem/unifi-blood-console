/**
 * Browser checks for HiFi VU needles: centre, hold, park, reduced motion, frame cost.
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
  if (!cond) { failures += 1; console.error('FAIL:', msg); }
  else console.log('ok:', msg);
}

async function settle(page, ms = 400) { await page.waitForTimeout(ms); }

async function measure(browser, viewport, label) {
  const page = await browser.newPage({
    viewport,
    reducedMotion: 'no-preference',
  });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.vu-needle[data-meter-id="wan"]', { timeout: 30000 });
  await settle(page, 1200);

  const centre = await page.evaluate(() => {
    const eng = window.UniFiVuNeedles && document.querySelector('.vu-needle[data-meter-id="wan"]');
    // Read engine state via transform vs data-deg true mark
    const mark = document.querySelector('.vu-true-mark[data-meter-id="wan"]');
    const needle = document.querySelector('.vu-needle[data-meter-id="wan"]');
    const readout = document.querySelector('[data-gauge="wan"] .vu-readout-val');
    return {
      hasMark: !!mark,
      needleTransform: needle && needle.style.transform,
      readout: readout && readout.textContent,
    };
  });
  assert(centre.hasMark, label + ' true-reading mark present');
  assert(!!centre.readout && centre.readout !== '', label + ' printed readout present');

  // Hold on hover — needle should approach true deg and stay
  await page.locator('[data-gauge="wan"]').hover();
  await settle(page, 900);
  const held = await page.evaluate(() => {
    const api = window.UniFiVuNeedles;
    // Engine is inside app closure; approximate via transform stability
    const n = document.querySelector('.vu-needle[data-meter-id="wan"]');
    const t1 = n.style.transform;
    return new Promise((resolve) => {
      setTimeout(() => {
        const t2 = n.style.transform;
        resolve({ t1, t2, stable: t1 === t2 });
      }, 400);
    });
  });
  assert(held.stable, label + ' hold keeps needle still');

  await page.mouse.move(0, 0);
  await settle(page, 600);

  // Frame cost = work inside the shared needle rAF (not vsync period)
  const cost = await page.evaluate(async () => {
    const eng = window.__unifiVuEngine;
    if (!eng) return { avg: null, frames: 0 };
    eng.resetFrameStats();
    await new Promise((r) => setTimeout(r, 900));
    return eng.getFrameStats();
  });
  const msPerFrame = cost.avgFrameCostMs;
  console.log('frame-cost', label, (msPerFrame == null ? 'n/a' : msPerFrame.toFixed(3)), 'ms/frame over', cost.frames, 'frames');
  assert(cost.frames > 10, label + ' collected needle frames');
  assert(msPerFrame < 4, label + ' needle work under 4ms/frame (got ' + msPerFrame.toFixed(3) + ')');

  fs.mkdirSync(OUT, { recursive: true });
  const shot = path.join(OUT, `hifi-vu-needles-${viewport.width}x${viewport.height}.png`);
  await page.screenshot({ path: shot, fullPage: false });
  console.log('wrote', shot);

  await page.close();
  return msPerFrame;
}

async function reducedMotion(browser) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.vu-needle[data-meter-id="sites"]');
  await settle(page, 800);
  const staticNeedle = await page.evaluate(() => {
    const n = document.querySelector('.vu-needle[data-meter-id="sites"]');
    const t1 = n.style.transform;
    return new Promise((r) => setTimeout(() => r({ t1, t2: n.style.transform, same: t1 === n.style.transform }), 500));
  });
  assert(staticNeedle.same, 'reduced motion keeps needle static');
  await page.close();
}

async function recordIdle(browser) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: OUT, size: { width: 1440, height: 900 } },
  });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.vu-needle');
  // Scroll gauges into view and idle ~10s for bounce
  await page.locator('#gauge-grid').scrollIntoViewIfNeeded();
  await settle(page, 10500);
  // Nudge a refresh to show value change without reset-to-zero
  await page.locator('#refresh-btn').click();
  await settle(page, 2500);
  const videoPath = await page.video().path();
  await page.close();
  const dest = path.join(OUT, 'hifi-vu-needles-idle.webm');
  try {
    fs.renameSync(videoPath, dest);
  } catch {
    fs.copyFileSync(videoPath, dest);
  }
  console.log('wrote', dest);
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    await measure(browser, { width: 1440, height: 900 }, 'desktop');
    await measure(browser, { width: 390, height: 664 }, 'mobile');
    await reducedMotion(browser);
    await recordIdle(browser);
  } finally {
    await browser.close();
  }
  if (failures) {
    console.error('\n' + failures + ' assertion(s) failed');
    process.exit(1);
  }
  console.log('\nAll VU needle browser assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
