'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vu = require('../web/vu-needles.js');

describe('vu-needles ballistics', () => {
  it('maps pct to dial degrees and back', () => {
    assert.equal(vu.pctToDeg(0), vu.CONFIG.restDeg);
    assert.equal(vu.pctToDeg(100), vu.CONFIG.restDeg + vu.CONFIG.sweepDeg);
    assert.ok(Math.abs(vu.degToPct(vu.pctToDeg(42)) - 42) < 1e-9);
  });

  it('keeps sway amplitude inside the true reading zone', () => {
    // Near the warn boundary from the OK side
    const ampOk = vu.maxSafeAmplitude(86);
    assert.ok(ampOk < (86 - vu.CONFIG.zoneOkAt));
    assert.equal(vu.zoneForPct(86), 'ok');
    // Crit side
    const ampCrit = vu.maxSafeAmplitude(10);
    assert.ok(ampCrit <= 10);
    assert.ok(10 + ampCrit < vu.CONFIG.zoneWarnAt);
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
    // Channels should not be identical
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
    assert.equal(m.posPct, 0); // starts at rest
    eng.setHolding('wan', true);
    assert.equal(m.holding, true);
    // Glide toward hold target with ballistics
    for (let i = 0; i < 180; i++) vu.integrateNeedle(m, m.truePct, 1 / 60);
    assert.ok(Math.abs(m.posPct - m.truePct) < 2, 'held needle settles near true (' + m.posPct + ')');
    eng.destroy();
  });

  it('intensity uses clients for sites and idle for firmware', () => {
    const model = { sites: [{ clients: 40 }, { clients: 40 }], protectCameras: [], protectSecurity: [] };
    assert.ok(vu.intensityFromSignal('sites', model, null) > 0.4);
    assert.equal(vu.intensityFromSignal('firmware', model, null), 0);
  });

  it('amplitude never exceeds safe zone bound', () => {
    for (const pct of [5, 50, 69, 71, 84, 86, 99]) {
      const safe = vu.maxSafeAmplitude(pct);
      const amp = vu.amplitudeFor(pct, 1, null);
      assert.ok(amp <= safe + 1e-9, 'pct=' + pct);
      const z = vu.zoneForPct(pct);
      const b = vu.zoneBounds(z);
      assert.ok(pct - amp >= b.lo - 1e-6);
      assert.ok(pct + amp <= b.hi + 1e-6);
    }
  });
});
