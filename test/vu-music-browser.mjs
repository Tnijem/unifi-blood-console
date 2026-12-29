/**
 * Browser: play a generated beat WAV through the real HiFi player and measure
 * RENDERED needle transform degrees. Expects 8–14° peak-to-peak after settle.
 *
 * Self-contained: spins a demo server with HIFI_MUSIC_PATH pointing at a
 * generated dynamic track. Must fail on the pre-fix sine/spring AGC.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startServer } = require('../server/index');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

/** Dynamic beat WAV with kick + mid energy so analyser bands move. */
function writeBeatWav(filePath, seconds) {
  const sampleRate = 22050;
  const samples = Math.floor(sampleRate * seconds);
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate;
    const beat = Math.exp(-((t % 0.5) / 0.5) * 10);
    const snare = ((t % 1.0) > 0.5 && (t % 1.0) < 0.58) ? 0.8 : 0;
    const kick = Math.sin(2 * Math.PI * 80 * t) * beat * 0.55;
    const mid = Math.sin(2 * Math.PI * 350 * t) * (0.12 + beat * 0.35 + snare * 0.4);
    const high = Math.sin(2 * Math.PI * 1400 * t) * (0.08 + snare * 0.5 + beat * 0.15);
    const sample = (kick + mid + high) * 0.85 * 32767;
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, sample | 0)), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const net = require('node:net');
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on('error', reject);
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hifi-beat-'));
  writeBeatWav(path.join(dir, 'hifi-track.wav'), 16);
  // Short intro so needles drop quickly into the track
  writeBeatWav(path.join(dir, 'hifi-intro.wav'), 0.4);
  fs.writeFileSync(path.join(dir, 'hifi-track.json'), JSON.stringify({
    title: 'Generated Beat',
    artist: 'Test',
    sourceUrl: 'https://example.com/beat',
    licenseName: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    changeNote: 'Synthetic beat for needle AGC browser test.',
    // Skip long needle-drop wait in practice — CONFIG still applies client-side
  }));

  const port = await freePort();
  const server = await startServer({
    env: {
      UNIFI_DEMO_MODE: '1',
      UNIFI_PORT: String(port),
      UNIFI_WEB_DIR: './web',
      HIFI_MUSIC_PATH: dir,
    },
  });
  const base = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
  });

  let failed = false;
  try {
    const page = await browser.newPage({
      // Tall viewport so every gauge stays on-screen (engine skips off-screen bounce)
      viewport: { width: 1440, height: 1800 },
      reducedMotion: 'no-preference',
    });
    await page.goto(`${base}/?skin=hifi&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForSelector('.vu-needle[data-meter-id="wan"]', { timeout: 30000 });
    await page.waitForSelector('#hifi-transport:not([hidden])', { timeout: 15000 }).catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 0));
    // Wait out from-rest settle before measuring idle bounce
    await page.waitForTimeout(2000);

    const transportVisible = await page.locator('#hifi-transport').isVisible().catch(() => false);
    assert.ok(transportVisible, 'hifi transport visible with generated track');

    // Idle baseline (~2s of settled bounce)
    const idle = await page.evaluate(async () => {
      const ids = ['sites', 'wan', 'firmware', 'access', 'cameras', 'protect'];
      const extrema = {};
      ids.forEach((id) => { extrema[id] = { min: Infinity, max: -Infinity }; });
      const t0 = performance.now();
      while (performance.now() - t0 < 2000) {
        ids.forEach((id) => {
          const n = document.querySelector('.vu-needle[data-meter-id="' + id + '"]');
          const m = /rotate\(([-\d.]+)deg\)/.exec(String(n && n.style.transform || ''));
          if (!m) return;
          const deg = Number(m[1]);
          extrema[id].min = Math.min(extrema[id].min, deg);
          extrema[id].max = Math.max(extrema[id].max, deg);
        });
        await new Promise((r) => requestAnimationFrame(r));
      }
      const pp = {};
      ids.forEach((id) => { pp[id] = extrema[id].max - extrema[id].min; });
      return pp;
    });

    await page.locator('#hifi-music-play').click();
    // Wait for track (intro may be short); then 2s settle + 10s measure
    await page.waitForTimeout(2800);

    const music = await page.evaluate(async () => {
      const ids = ['sites', 'wan', 'firmware', 'access', 'cameras', 'protect'];
      const extrema = {};
      ids.forEach((id) => { extrema[id] = { min: Infinity, max: -Infinity }; });
      // 2s settle discard
      const settleUntil = performance.now() + 2000;
      while (performance.now() < settleUntil) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      const t0 = performance.now();
      while (performance.now() - t0 < 10000) {
        ids.forEach((id) => {
          const n = document.querySelector('.vu-needle[data-meter-id="' + id + '"]');
          const m = /rotate\(([-\d.]+)deg\)/.exec(String(n && n.style.transform || ''));
          if (!m) return;
          const deg = Number(m[1]);
          extrema[id].min = Math.min(extrema[id].min, deg);
          extrema[id].max = Math.max(extrema[id].max, deg);
        });
        await new Promise((r) => requestAnimationFrame(r));
      }
      const pp = {};
      ids.forEach((id) => { pp[id] = extrema[id].max - extrema[id].min; });
      return { pp, playing: !!(window.UniFiHifiMusic && window.UniFiHifiMusic._state && window.UniFiHifiMusic._state.playing) };
    });

    console.log('idle pp', idle);
    console.log('music pp', music.pp, 'playing', music.playing);
    assert.ok(music.playing, 'player still playing during measure');

    for (const id of Object.keys(music.pp)) {
      const pp = music.pp[id];
      const idlePp = idle[id] || 0;
      try {
        assert.ok(pp >= 8 - 0.5, id + ' RENDERED pp=' + pp.toFixed(2) + '° < 8° (idle ' + idlePp.toFixed(2) + '°)');
        assert.ok(pp <= 14 + 0.75, id + ' RENDERED pp=' + pp.toFixed(2) + '° > 14°');
        assert.ok(pp > idlePp + 0.4, id + ' music must exceed idle');
        console.log('ok:', id, 'rendered', pp.toFixed(2) + '°');
      } catch (e) {
        failed = true;
        console.error('FAIL:', e.message);
      }
    }

    // Mute → idle motion (levels cleared)
    await page.locator('#hifi-music-mute').click();
    await page.waitForTimeout(1200);
    const mutedPp = await page.evaluate(async () => {
      const n = document.querySelector('.vu-needle[data-meter-id="wan"]');
      let min = Infinity;
      let max = -Infinity;
      const t0 = performance.now();
      while (performance.now() - t0 < 1500) {
        const m = /rotate\(([-\d.]+)deg\)/.exec(String(n && n.style.transform || ''));
        if (m) {
          const deg = Number(m[1]);
          min = Math.min(min, deg);
          max = Math.max(max, deg);
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return max - min;
    });
    console.log('muted wan pp', mutedPp.toFixed(2));
    // After mute, swing should fall back toward idle band (not stay at music 8–14)
    if (!(mutedPp < 8.5)) {
      failed = true;
      console.error('FAIL: muted wan still swinging like music (' + mutedPp.toFixed(2) + '°)');
    } else {
      console.log('ok: muted returns toward idle');
    }

    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }

  if (failed) {
    console.error('\nVU music browser assertions failed');
    process.exit(1);
  }
  console.log('\nAll VU music browser assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
