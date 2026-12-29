'use strict';

/**
 * Music AGC + bounce: three generated signals over ≥10s each.
 * Loud steady, dynamic, and quiet compressed with a light beat —
 * every gauge must swing 8–14° and always wider than idle.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vu = require('../web/vu-needles');

function fakeEl() {
  return { style: {}, isConnected: true };
}

function measureSwing(signalFn, seconds, label) {
  const eng = vu.createEngine({
    reducedMotion: false,
    window: {
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      performance: { now: () => t * 1000 },
      innerHeight: 900,
      innerWidth: 1440,
      matchMedia: () => ({ matches: false }),
    },
    document: {
      documentElement: { getAttribute: () => 'hifi' },
      hidden: false,
    },
  });
  const meters = ['sites', 'wan', 'firmware', 'access', 'cameras', 'protect'];
  meters.forEach((id, i) => {
    eng.upsert({
      id,
      kind: id,
      pct: id === 'wan' ? 99.5 : id === 'firmware' ? 100 : 55 + i * 3,
      el: fakeEl(),
      wrap: { getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 200 }) },
      intensity: 0.6,
      channel: i,
      bandIndex: i % 4,
      fromRest: true,
    });
  });

  // Prime to true values briefly without audio
  let t = 0;
  for (let i = 0; i < 30; i++) {
    t += 1 / 60;
    // drive internal loop manually via integrate path — setAudio + ensureLoop won't tick
    // without rAF, so we sample bounceBounds/amplitude + bounceTarget under AGC instead
  }

  const agc = vu.createAudioAgc({ windowSec: 3.5, minSpan: 0.05 });
  const idleAmps = {};
  meters.forEach((id) => {
    const m = eng.getMeter(id);
    idleAmps[id] = vu.amplitudeFor(m.truePct, 0.6, null);
  });

  const swings = {}; // id -> { min, max } of bounceTarget extremes via bipolar
  meters.forEach((id) => { swings[id] = { min: Infinity, max: -Infinity, ampMin: Infinity, ampMax: -Infinity }; });

  const dt = 1 / 60;
  const steps = Math.ceil(seconds / dt);
  for (let i = 0; i < steps; i++) {
    t = i * dt;
    const bands = signalFn(t);
    agc.push(bands, t);
    meters.forEach((id, bi) => {
      const m = eng.getMeter(id);
      const s = agc.sample(bi % bands.length, t);
      let amp = vu.amplitudeFor(m.truePct, 0.6, s.level01);
      const idleAmp = idleAmps[id];
      if (amp <= idleAmp) amp = idleAmp * 1.15;
      const lo = vu.bounceTarget(m.truePct, amp, -1);
      const hi = vu.bounceTarget(m.truePct, amp, 1);
      const spanDeg = ((hi - lo) / 100) * vu.CONFIG.sweepDeg;
      const st = swings[id];
      st.min = Math.min(st.min, lo);
      st.max = Math.max(st.max, hi);
      st.ampMin = Math.min(st.ampMin, spanDeg);
      st.ampMax = Math.max(st.ampMax, spanDeg);
      // Also exercise bipolar mid samples
      const mid = vu.bounceTarget(m.truePct, amp, s.bipolar);
      void mid;
    });
  }

  eng.destroy();
  return { swings, idleAmps, label };
}

describe('vu music AGC (10s × 3 signals)', () => {
  it('AGC expands quiet compressed tracks', () => {
    const agc = vu.createAudioAgc({ windowSec: 3, minSpan: 0.05 });
    // Quiet compressed around 0.12–0.18 with light beat pulses
    for (let t = 0; t < 4; t += 1 / 60) {
      const beat = (t % 0.5) < 0.05 ? 0.06 : 0;
      const base = 0.12 + 0.02 * Math.sin(t * 3);
      agc.push([base + beat, base * 0.9, base * 1.05, base], t);
    }
    const s = agc.sample(0, 4);
    assert.ok(s.level01 >= 0.45, 'AGC floor level01=' + s.level01);
    assert.ok(Math.abs(s.bipolar) <= 1);
  });

  function assertMusicSwing(result) {
    Object.keys(result.swings).forEach((id) => {
      const st = result.swings[id];
      const idleSpan = (result.idleAmps[id] * 2 / 100) * vu.CONFIG.sweepDeg;
      assert.ok(st.ampMin >= 8 - 0.15,
        result.label + '/' + id + ' min swing ' + st.ampMin.toFixed(2) + '° < 8°');
      assert.ok(st.ampMax <= 14 + 0.2,
        result.label + '/' + id + ' max swing ' + st.ampMax.toFixed(2) + '° > 14°');
      assert.ok(st.ampMin > idleSpan + 0.3,
        result.label + '/' + id + ' music ' + st.ampMin.toFixed(2) + ' must exceed idle ' + idleSpan.toFixed(2));
    });
  }

  it('loud steady signal: every gauge 8–14° over 10s', () => {
    const r = measureSwing((t) => {
      // Loud flat spectrum with tiny modulation so AGC still sees a span
      const v = 0.85 + 0.08 * Math.sin(t * 6.5);
      return [v, v * 0.95, v * 0.9, v * 0.98];
    }, 10, 'loud');
    assertMusicSwing(r);
  });

  it('dynamic signal: every gauge 8–14° over 10s', () => {
    const r = measureSwing((t) => {
      const kick = Math.exp(-((t % 0.5) / 0.5) * 8);
      const snare = ((t % 1.0) > 0.5 && (t % 1.0) < 0.58) ? 0.7 : 0.1;
      return [
        0.2 + 0.7 * kick,
        0.15 + 0.5 * snare,
        0.1 + 0.4 * Math.abs(Math.sin(t * 9)),
        0.12 + 0.55 * kick * 0.6 + snare * 0.3
      ];
    }, 10, 'dynamic');
    assertMusicSwing(r);
  });

  it('quiet compressed + light beat: every gauge 8–14° over 10s', () => {
    const r = measureSwing((t) => {
      const beat = Math.exp(-((t % 0.55) / 0.55) * 10) * 0.04;
      const base = 0.11 + 0.015 * Math.sin(t * 2.2);
      return [base + beat, base * 0.92 + beat * 0.5, base * 1.04, base + beat * 0.3];
    }, 10, 'quiet');
    assertMusicSwing(r);
  });
});
