/**
 * Browser checks for HiFi VU needles: bounce ranges, hold, park, reduced motion,
 * frame cost, and Protect Cameras meter (must not stay parked at rest).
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

function parseDeg(transform) {
  const m = /rotate\(([-\d.]+)deg\)/.exec(String(transform || ''));
  return m ? Number(m[1]) : null;
}

async function sampleNeedle(page, meterId, ms, interval = 50) {
  return page.evaluate(async ({ id, ms, interval }) => {
    const n = document.querySelector('.vu-needle[data-meter-id="' + id + '"]');
    const eng = window.__unifiVuEngine;
    const samples = [];
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const m = eng && eng._meters && eng._meters.get(id);
      const tr = n && n.style.transform;
      const degMatch = /rotate\(([-\d.]+)deg\)/.exec(String(tr || ''));
      samples.push({
        t: performance.now() - t0,
        deg: degMatch ? Number(degMatch[1]) : null,
        posPct: m ? m.posPct : null,
        truePct: m ? m.truePct : null,
      });
      await new Promise((r) => setTimeout(r, interval));
    }
    return samples;
  }, { id: meterId, ms, interval });
}

function analyzeSamples(samples, label) {
  const degs = samples.map((s) => s.deg).filter((d) => d != null && Number.isFinite(d));
  assert(degs.length > 20, label + ' collected needle samples');
  if (degs.length < 2) return { peakToPeak: 0, maxStep: 0 };
  let min = degs[0];
  let max = degs[0];
  let maxStep = 0;
  for (let i = 0; i < degs.length; i++) {
    min = Math.min(min, degs[i]);
    max = Math.max(max, degs[i]);
    if (i > 0) maxStep = Math.max(maxStep, Math.abs(degs[i] - degs[i - 1]));
  }
  const peakToPeak = max - min;
  console.log('bounce', label, 'pp=', peakToPeak.toFixed(2), 'deg maxStep=', maxStep.toFixed(3), 'range', min.toFixed(2), '..', max.toFixed(2));
  return { peakToPeak, maxStep, min, max, degs };
}

async function measure(browser, viewport, label) {
  const page = await browser.newPage({
    viewport,
    reducedMotion: 'no-preference',
  });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.vu-needle[data-meter-id="wan"]', { timeout: 30000 });
  await settle(page, 800);

  const centre = await page.evaluate(() => {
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

  // Idle bounce ~8s on a mid-scale meter (sites) for the full 5–8° band,
  // plus WAN near 100% must still dip visibly below the end stop.
  await page.locator('#gauge-grid').scrollIntoViewIfNeeded();
  // Sample near frame rate so maxStep reflects per-frame travel (clamp ≈1.35°).
  const idleSites = analyzeSamples(await sampleNeedle(page, 'sites', 8000, 16), label + ' idle sites');
  assert(idleSites.peakToPeak >= 5 && idleSites.peakToPeak <= 11, label + ' idle sites peak-to-peak ~5–8° (got ' + idleSites.peakToPeak.toFixed(2) + ')');
  // Per-frame clamp is ~1.25°; allow a little headroom for 16ms sample jitter.
  assert(idleSites.maxStep < 2.0, label + ' idle sites step < 2° (got ' + idleSites.maxStep.toFixed(3) + ')');
  const idleWan = analyzeSamples(await sampleNeedle(page, 'wan', 6000, 16), label + ' idle wan');
  // One-sided end-stop travel: full idle band swings inward from ~100%.
  assert(idleWan.peakToPeak >= 5 && idleWan.peakToPeak <= 11, label + ' idle wan still bounces near 100% (got ' + idleWan.peakToPeak.toFixed(2) + ')');
  assert(idleWan.min < 47.2, label + ' wan dips below the end-stop (min=' + idleWan.min.toFixed(2) + ')');
  assert(idleWan.max < 48.05, label + ' wan does not past end stop');

  // Hold on hover — needle should approach true deg and stay (±0.2°)
  await page.locator('[data-gauge="sites"]').hover();
  await settle(page, 900);
  const held = await page.evaluate(() => {
    const eng = window.__unifiVuEngine;
    const m = eng && eng._meters && eng._meters.get('sites');
    const n = document.querySelector('.vu-needle[data-meter-id="sites"]');
    const t1 = n.style.transform;
    const pos1 = m && m.posPct;
    const truePct = m && m.truePct;
    return new Promise((resolve) => {
      setTimeout(() => {
        const t2 = n.style.transform;
        const pos2 = m && m.posPct;
        resolve({
          t1, t2,
          stable: t1 === t2,
          nearTrue: m && Math.abs(pos2 - truePct) < 0.25,
          holdDelta: m ? Math.abs(pos2 - pos1) : null,
          truePct, pos2,
        });
      }, 450);
    });
  });
  assert(held.stable || (held.holdDelta != null && held.holdDelta < 0.2), label + ' hold keeps needle still (±0.2°)');
  assert(held.nearTrue, label + ' hold settles near true value');

  await page.mouse.move(0, 0);
  await settle(page, 400);

  // Protect Cameras must leave rest (-48°) and track ~true value even after scroll
  const cam = page.locator('.vu-needle[data-meter-id="cameras"]');
  if (await cam.count()) {
    await cam.scrollIntoViewIfNeeded();
    await settle(page, 1200);
    const camState = await page.evaluate(() => {
      const eng = window.__unifiVuEngine;
      const m = eng && eng._meters && eng._meters.get('cameras');
      const n = document.querySelector('.vu-needle[data-meter-id="cameras"]');
      const degMatch = /rotate\(([-\d.]+)deg\)/.exec(String((n && n.style.transform) || ''));
      return {
        truePct: m && m.truePct,
        posPct: m && m.posPct,
        deg: degMatch ? Number(degMatch[1]) : null,
        parked: m && m.parked,
      };
    });
    assert(camState.truePct != null && camState.truePct > 10, label + ' cameras has a non-trivial true value');
    assert(!camState.parked, label + ' cameras not parked');
    assert(camState.deg != null && camState.deg > -40, label + ' cameras left rest (-48°) (deg=' + camState.deg + ')');
    assert(Math.abs(camState.posPct - camState.truePct) < 12, label + ' cameras near true value');
    const camBounce = analyzeSamples(await sampleNeedle(page, 'cameras', 4000, 40), label + ' cameras bounce');
    assert(camBounce.peakToPeak >= 3.5, label + ' cameras bounces (pp=' + camBounce.peakToPeak.toFixed(2) + ')');
  } else {
    console.log('skip: cameras meter not in DOM for', label);
  }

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

async function recordVideo(browser, name, interact) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: OUT, size: { width: 1440, height: 900 } },
  });
  await page.goto(`${BASE}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.vu-needle');
  await page.locator('#gauge-grid').scrollIntoViewIfNeeded();
  if (interact) await interact(page);
  else await settle(page, 10500);
  const videoPath = await page.video().path();
  await page.close();
  const dest = path.join(OUT, name);
  try {
    fs.renameSync(videoPath, dest);
  } catch {
    fs.copyFileSync(videoPath, dest);
  }
  console.log('wrote', dest);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    await measure(browser, { width: 1440, height: 900 }, 'desktop');
    await measure(browser, { width: 390, height: 664 }, 'mobile');
    await reducedMotion(browser);
    await recordVideo(browser, 'hifi-vu-needles-idle.webm');
    await recordVideo(browser, 'hifi-vu-needles-hover.webm', async (page) => {
      await settle(page, 2000);
      await page.locator('[data-gauge="wan"]').hover();
      await settle(page, 2500);
      await page.mouse.move(0, 0);
      await settle(page, 2000);
      const cam = page.locator('.vu-needle[data-meter-id="cameras"]');
      if (await cam.count()) {
        await cam.scrollIntoViewIfNeeded();
        await settle(page, 3500);
      }
    });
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
