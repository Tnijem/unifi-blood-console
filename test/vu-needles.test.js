'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vu = require('../web/vu-needles');

describe('vu-needles ballistics', () => {
  it('maps pct to dial degrees and back', () => {
    assert.equal(vu.pctToDeg(0), vu.CONFIG.restDeg);
    assert.equal(vu.pctToDeg(100), vu.CONFIG.restDeg + vu.CONFIG.sweepDeg);
    assert.ok(Math.abs(vu.degToPct(vu.pctToDeg(42)) - 42) < 1e-9);
  });

  it('idle amplitude targets ~6–8° peak-to-peak (half in % of scale)', () => {
    const half = vu.amplitudeFor(50, 0.5, null);
    const ppDeg = (half * 2 / 100) * vu.CONFIG.sweepDeg;
    assert.ok(ppDeg >= vu.CONFIG.idlePeakToPeakDegMin - 0.3, 'ppDeg=' + ppDeg);
    assert.ok(ppDeg <= vu.CONFIG.idlePeakToPeakDegMax + 0.3, 'ppDeg=' + ppDeg);
  });

  it('music amplitude widens targets by springComp so rendered lands ~8–14°', () => {
    const half = vu.amplitudeFor(50, 0.5, 0.8);
    const ppDeg = (half * 2 / 100) * vu.CONFIG.sweepDeg;
    const comp = vu.CONFIG.musicSpringComp || 1;
    // Target window is spring-compensated; RENDERED swing is asserted in vu-music-agc.test.js
    assert.ok(ppDeg >= vu.CONFIG.musicPeakToPeakDegMin * comp - 0.5, 'ppDeg=' + ppDeg);
    assert.ok(ppDeg <= vu.CONFIG.musicPeakToPeakDegMax * comp + 0.5, 'ppDeg=' + ppDeg);
    const idleHalf = vu.amplitudeFor(50, 0.5, null);
    assert.ok(half > idleHalf, 'music halfAmp must exceed idle');
  });

  it('sway is not clamped to colour zones (WAN 99.8% still has room below)', () => {
    const half = vu.amplitudeFor(99.8, 0.5, null);
    const b = vu.bounceBounds(99.8, half);
    assert.ok(b.hi <= 100);
    assert.ok(b.lo < 99.8 - 0.5, 'must bounce below true: lo=' + b.lo);
    // Crossing zoneOkAt (85) from an OK reading is allowed
    const mid = vu.bounceBounds(86, vu.amplitudeFor(86, 1, null));
    assert.ok(mid.lo < vu.CONFIG.zoneOkAt, 'may enter warn band: lo=' + mid.lo);
  });

  it('end-stop meters keep full idle/music peak-to-peak via one-sided bounce', () => {
    const cases = [0, 1, 50, 97.9, 99.9, 100];
    for (const pct of cases) {
      const idleAmp = vu.amplitudeFor(pct, 1, null);
      const musicAmp = vu.amplitudeFor(pct, 1, 1);
      const idleB = vu.bounceBounds(pct, idleAmp);
      const musicB = vu.bounceBounds(pct, musicAmp);
      const idleSpanDeg = ((idleB.hi - idleB.lo) / 100) * vu.CONFIG.sweepDeg;
      const musicSpanDeg = ((musicB.hi - musicB.lo) / 100) * vu.CONFIG.sweepDeg;
      // Configured window is 6–8° idle; sampled UI travel lands in the user-facing 5–8° band.
      assert.ok(idleSpanDeg >= 5 - 0.05,
        'idle span @' + pct + ' deg=' + idleSpanDeg.toFixed(2));
      assert.ok(idleSpanDeg <= vu.CONFIG.idlePeakToPeakDegMax + 0.5,
        'idle span @' + pct + ' deg=' + idleSpanDeg.toFixed(2));
      assert.ok(musicSpanDeg >= vu.CONFIG.musicPeakToPeakDegMin - 0.5,
        'music span @' + pct + ' deg=' + musicSpanDeg.toFixed(2));
      assert.ok(musicSpanDeg > idleSpanDeg + 0.4,
        'music must widen swing @' + pct + ' idle=' + idleSpanDeg.toFixed(2) + ' music=' + musicSpanDeg.toFixed(2));
      // bounceTarget uses the full window
      const loT = vu.bounceTarget(pct, idleAmp, -1);
      const hiT = vu.bounceTarget(pct, idleAmp, 1);
      assert.ok(Math.abs(loT - idleB.lo) < 0.05 && Math.abs(hiT - idleB.hi) < 0.05,
        'bounceTarget covers bounds @' + pct);
      assert.ok(idleB.lo >= 0 && idleB.hi <= 100);
    }
  });

  it('parks missing data at rest with zero velocity after integrate toward 0', () => {
    const st = { posPct: 40, velPct: 5 };
    for (let i = 0; i < 120; i++) vu.integrateNeedle(st, 0, 1 / 60);
    assert.ok(Math.abs(st.posPct) < 1.5);
  });

  it('music envelope is non-sine and channel-phased', () => {
    const a = [];
    const b = [];
    for (let t = 0; t < 2; t += 0.02) {
      a.push(vu.musicEnvelope(t, 0, 0.8));
      b.push(vu.musicEnvelope(t, 3, 0.8));
    }
    const meanA = a.reduce((x, y) => x + y, 0) / a.length;
    const meanB = b.reduce((x, y) => x + y, 0) / b.length;
    assert.ok(meanA > 0.05 && meanB > 0.05);
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    assert.ok(diff > 0.5);
  });

  it('engine centres needle on true value and respects hold', () => {
    const eng = vu.createEngine({
      reducedMotion: false,
      window: {
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        performance: { now: () => 0 },
        innerHeight: 900,
        innerWidth: 1440,
        matchMedia: () => ({ matches: false }),
      },
      document: {
        documentElement: { getAttribute: () => 'hifi' },
      },
    });
    eng.upsert({ id: 'wan', pct: 99, el: { style: {}, isConnected: true }, fromRest: true });
    const m = eng.getMeter('wan');
    assert.equal(m.truePct, 99);
    assert.equal(m.posPct, 0);
    eng.setHolding('wan', true);
    assert.equal(m.holding, true);
    for (let i = 0; i < 60; i++) {
      vu.integrateNeedle(m, m.truePct, 1 / 60, {
        stiffness: vu.CONFIG.holdAttack,
        damping: vu.CONFIG.holdDamping,
      });
    }
    assert.ok(Math.abs(m.posPct - m.truePct) < 0.5, 'held needle settles near true (' + m.posPct + ')');
    eng.destroy();
  });

  it('intensity uses clients for sites and idle for firmware', () => {
    const model = { sites: [{ clients: 40 }, { clients: 40 }], protectCameras: [], protectSecurity: [] };
    assert.ok(vu.intensityFromSignal('sites', model, null) > 0.4);
    assert.equal(vu.intensityFromSignal('firmware', model, null), 0);
  });

  it('amplitude stays within end stops via bounceBounds', () => {
    for (const pct of [5, 50, 69, 71, 84, 86, 99.8]) {
      const amp = vu.amplitudeFor(pct, 1, null);
      const b = vu.bounceBounds(pct, amp);
      assert.ok(b.lo >= 0 && b.hi <= 100, 'pct=' + pct);
      assert.ok(b.lo <= pct && b.hi >= Math.min(pct, 100), 'window covers true pct=' + pct);
    }
  });
});
