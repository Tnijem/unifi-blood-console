'use strict';

/**
 * Music AGC — measure RENDERED needle swing (posPct → degrees) via the real
 * engine tick + a fake rAF/clock. Target-amplitude-only checks are not enough:
 * the spring must actually deliver 8–14° peak-to-peak above idle.
 *
 * Signals (10s measure after 2s settle): loud steady, dynamic, quiet compressed.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vu = require('../web/vu-needles');

function fakeEl() {
  return { style: {}, isConnected: true, getBoundingClientRect: () => ({ top: 10, bottom: 110, left: 10, right: 110 }) };
}

function fakeWrap() {
  return { getBoundingClientRect: () => ({ top: 10, bottom: 200, left: 10, right: 200, width: 190, height: 190 }) };
}

/**
 * Drive createEngine with a controllable clock + rAF queue.
 * Returns helpers to step frames and read meters.
 */
function makeClockEngine() {
  let clockMs = 0;
  let rafCb = null;
  let rafId = 0;
  const eng = vu.createEngine({
    reducedMotion: false,
    window: {
      requestAnimationFrame: (cb) => {
        rafCb = cb;
        return ++rafId;
      },
      cancelAnimationFrame: () => { rafCb = null; },
      performance: { now: () => clockMs },
      innerHeight: 900,
      innerWidth: 1440,
      matchMedia: () => ({ matches: false }),
    },
    document: {
      documentElement: { getAttribute: (k) => (k === 'data-skin' ? 'hifi' : null) },
      hidden: false,
    },
  });

  function step(dtMs) {
    clockMs += dtMs;
    if (rafCb) {
      const cb = rafCb;
      rafCb = null;
      cb(clockMs);
    }
  }

  function flush(n, dtMs) {
    for (let i = 0; i < n; i++) step(dtMs);
  }

  return { eng, step, flush, get clockMs() { return clockMs; } };
}

function seedMeters(eng) {
  const specs = [
    { id: 'sites', pct: 62 },
    { id: 'wan', pct: 99.5 },
    { id: 'firmware', pct: 100 },
    { id: 'access', pct: 97.9 },
    { id: 'cameras', pct: 78 },
    { id: 'protect', pct: 55 },
  ];
  specs.forEach((s, i) => {
    eng.upsert({
      id: s.id,
      kind: s.id,
      pct: s.pct,
      el: fakeEl(),
      wrap: fakeWrap(),
      intensity: 0.6,
      channel: i,
      bandIndex: i % 4,
      fromRest: false,
    });
  });
  return specs.map((s) => s.id);
}

function measureRenderedSwing(signalFn, label) {
  const { eng, step, flush } = makeClockEngine();
  const ids = seedMeters(eng);

  // Settle at true without music (~0.5s)
  flush(30, 1000 / 60);

  // Idle baseline: 2s of idle bounce
  const idleExtrema = {};
  ids.forEach((id) => { idleExtrema[id] = { min: Infinity, max: -Infinity }; });
  for (let i = 0; i < 120; i++) {
    step(1000 / 60);
    ids.forEach((id) => {
      const m = eng.getMeter(id);
      const deg = vu.pctToDeg(m.posPct);
      idleExtrema[id].min = Math.min(idleExtrema[id].min, deg);
      idleExtrema[id].max = Math.max(idleExtrema[id].max, deg);
    });
  }
  const idlePp = {};
  ids.forEach((id) => {
    idlePp[id] = idleExtrema[id].max - idleExtrema[id].min;
  });

  // Music: 2s settle + 10s measure
  const musicExtrema = {};
  const stepDeg = {};
  ids.forEach((id) => {
    musicExtrema[id] = { min: Infinity, max: -Infinity };
    stepDeg[id] = { max: 0, hits: 0, frames: 0 };
  });

  const dt = 1000 / 60;
  const settleFrames = Math.round(2 / (dt / 1000));
  const measureFrames = Math.round(10 / (dt / 1000));
  let tSec = 0;
  let prevDeg = {};

  for (let i = 0; i < settleFrames + measureFrames; i++) {
    tSec = i * (dt / 1000);
    const bands = signalFn(tSec);
    eng.setAudioLevels(bands);
    step(dt);
    const measuring = i >= settleFrames;
    ids.forEach((id) => {
      const m = eng.getMeter(id);
      const deg = vu.pctToDeg(m.posPct);
      if (measuring) {
        musicExtrema[id].min = Math.min(musicExtrema[id].min, deg);
        musicExtrema[id].max = Math.max(musicExtrema[id].max, deg);
        if (prevDeg[id] != null) {
          const d = Math.abs(deg - prevDeg[id]);
          stepDeg[id].max = Math.max(stepDeg[id].max, d);
          stepDeg[id].frames += 1;
          if (d >= 1.24) stepDeg[id].hits += 1;
        }
      }
      prevDeg[id] = deg;
    });
  }

  eng.destroy();
  const result = { label, idlePp, musicPp: {}, stepDeg };
  ids.forEach((id) => {
    result.musicPp[id] = musicExtrema[id].max - musicExtrema[id].min;
  });
  return result;
}

function assertRenderedMusic(result) {
  Object.keys(result.musicPp).forEach((id) => {
    const pp = result.musicPp[id];
    const idle = result.idlePp[id];
    assert.ok(pp >= 8 - 0.35,
      result.label + '/' + id + ' RENDERED pp=' + pp.toFixed(2) + '° < 8° (idle was ' + idle.toFixed(2) + '°)');
    assert.ok(pp <= 14 + 0.5,
      result.label + '/' + id + ' RENDERED pp=' + pp.toFixed(2) + '° > 14°');
    assert.ok(pp > idle + 0.5,
      result.label + '/' + id + ' music RENDERED ' + pp.toFixed(2) + '° must exceed idle ' + idle.toFixed(2) + '°');
    const sd = result.stepDeg[id];
    assert.ok(sd.max <= 1.35,
      result.label + '/' + id + ' max step ' + sd.max.toFixed(3) + '° > 1.35°');
    // Must not ride the per-frame cap constantly
    const hitRate = sd.frames ? sd.hits / sd.frames : 0;
    assert.ok(hitRate < 0.25,
      result.label + '/' + id + ' hit 1.25° cap too often (' + (hitRate * 100).toFixed(1) + '% of frames)');
  });
}

describe('vu music AGC rendered swing (engine tick)', () => {
  it('loud steady: rendered 8–14° on every gauge over 10s', () => {
    const r = measureRenderedSwing((t) => {
      const v = 0.85 + 0.08 * Math.sin(t * 6.5);
      return [v, v * 0.95, v * 0.9, v * 0.98];
    }, 'loud');
    assertRenderedMusic(r);
  });

  it('dynamic: rendered 8–14° on every gauge over 10s', () => {
    const r = measureRenderedSwing((t) => {
      const kick = Math.exp(-((t % 0.5) / 0.5) * 8);
      const snare = ((t % 1.0) > 0.5 && (t % 1.0) < 0.58) ? 0.7 : 0.1;
      return [
        0.2 + 0.7 * kick,
        0.15 + 0.5 * snare,
        0.1 + 0.4 * Math.abs(Math.sin(t * 9)),
        0.12 + 0.55 * kick * 0.6 + snare * 0.3
      ];
    }, 'dynamic');
    assertRenderedMusic(r);
  });

  it('quiet compressed + light beat: rendered 8–14° on every gauge over 10s', () => {
    const r = measureRenderedSwing((t) => {
      const beat = Math.exp(-((t % 0.55) / 0.55) * 10) * 0.04;
      const base = 0.11 + 0.015 * Math.sin(t * 2.2);
      return [base + beat, base * 0.92 + beat * 0.5, base * 1.04, base + beat * 0.3];
    }, 'quiet');
    assertRenderedMusic(r);
  });

  it('hold settles exactly on true value while music plays', () => {
    const { eng, step, flush } = makeClockEngine();
    seedMeters(eng);
    flush(30, 1000 / 60);
    for (let i = 0; i < 60; i++) {
      eng.setAudioLevels([0.8, 0.7, 0.6, 0.75]);
      step(1000 / 60);
    }
    eng.setHolding('wan', true);
    flush(45, 1000 / 60);
    const m = eng.getMeter('wan');
    assert.ok(Math.abs(m.posPct - m.truePct) < 0.25, 'held wan pos=' + m.posPct + ' true=' + m.truePct);
    eng.destroy();
  });
});
