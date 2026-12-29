/**
 * HiFi analog VU needle ballistics + decorative bounce.
 *
 * Decorative only — bounce is not live traffic. Intensity may scale with real
 * telemetry where noted; otherwise a small constant idle sway is used.
 *
 * Meter intensity signals (documented):
 *   sites   — total Wi‑Fi+wired clients across sites (activity scale)
 *   devices — same client total (fleet activity proxy)
 *   wan     — site traffic rx+tx bytes when /api/traffic is present; else idle
 *   protect — Protect camera + sensor count (weak activity scale)
 *   firmware — idle constant (no suitable live signal)
 *   access  — idle constant (no suitable live signal)
 *   cameras — Protect camera online ratio companion meter; camera count scale
 *
 * Exposed on window.UniFiVuNeedles for app.js and Node unit tests.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) root.UniFiVuNeedles = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** Tunable ballistics + music-like envelope. One block for easy tweaking. */
  const CONFIG = {
    tempoBpm: 96,
    beatsPerBar: 4,
    // Spring / VU ballistics (toward rising vs falling targets)
    attack: 220,       // stiffness when rising (quick smooth attack)
    release: 70,       // stiffness when falling (slower release)
    damping: 18,
    mass: 1,
    maxDtSec: 0.05,    // clamp after tab resume
    substepSec: 1 / 120,
    // Decorative bounce amplitude (% of full scale), centred on true reading
    idleAmplitudePct: 1.35,
    maxAmplitudePct: 4.8,
    // Music envelope shape
    accentBoost: 1.55,
    quietFloor: 0.22,
    phraseBars: 8,
    // Zone edges on the dial (must match SVG bands)
    zoneWarnAt: 70,
    zoneOkAt: 85,
    restDeg: -48,
    sweepDeg: 96,
    // Hold glide
    holdAttack: 160,
  };

  const ZONE = {
    CRIT: 'crit', // 0 .. warn
    WARN: 'warn', // warn .. ok
    OK: 'ok',     // ok .. 100
  };

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function pctToDeg(pct) {
    const c = clamp(Number.isFinite(pct) ? pct : 0, 0, 100);
    return CONFIG.restDeg + (c / 100) * CONFIG.sweepDeg;
  }

  function degToPct(deg) {
    return ((deg - CONFIG.restDeg) / CONFIG.sweepDeg) * 100;
  }

  function zoneForPct(pct) {
    const p = clamp(pct, 0, 100);
    if (p < CONFIG.zoneWarnAt) return ZONE.CRIT;
    if (p < CONFIG.zoneOkAt) return ZONE.WARN;
    return ZONE.OK;
  }

  function zoneBounds(zone) {
    if (zone === ZONE.CRIT) return { lo: 0, hi: CONFIG.zoneWarnAt };
    if (zone === ZONE.WARN) return { lo: CONFIG.zoneWarnAt, hi: CONFIG.zoneOkAt };
    return { lo: CONFIG.zoneOkAt, hi: 100 };
  }

  /**
   * Max half-amplitude so sway stays inside the true reading's zone and
   * never crosses into another warning/critical band. Also shrinks near 0/100.
   */
  function maxSafeAmplitude(truePct) {
    const z = zoneForPct(truePct);
    const b = zoneBounds(z);
    // Stay strictly inside the open interval toward neighboring zones.
    const edgePad = 0.35;
    const toLo = Math.max(0, truePct - (b.lo + edgePad));
    const toHi = Math.max(0, (b.hi - edgePad) - truePct);
    const toEnds = Math.min(truePct, 100 - truePct);
    return Math.max(0, Math.min(toLo, toHi, toEnds, CONFIG.maxAmplitudePct));
  }

  /**
   * Synthetic music-like envelope: shared tempo, per-channel level/timing.
   * Returns 0..1. Reads as a song (beat + accents + phrasing), not a sine.
   */
  function musicEnvelope(timeSec, channel, intensity01) {
    const bpm = CONFIG.tempoBpm;
    const beatSec = 60 / bpm;
    const barSec = beatSec * CONFIG.beatsPerBar;
    const phase = (channel * 0.37) % 1;
    const t = timeSec + phase * barSec;

    const beatPos = (t / beatSec) % 1;
    const beatIndex = Math.floor(t / beatSec);
    const beatInBar = ((beatIndex % CONFIG.beatsPerBar) + CONFIG.beatsPerBar) % CONFIG.beatsPerBar;

    // Pulse with fast attack / exponential fall (kick-like)
    const pulse = Math.exp(-beatPos * 6.5);

    // Varied accents: 1 strong, 3 medium, 2&4 lighter, plus syncopation
    let accent = beatInBar === 0 ? CONFIG.accentBoost
      : beatInBar === 2 ? 1.15
      : 0.72;
    // Occasional off-beat ghost (channel-dependent)
    const ghost = ((beatIndex + channel * 3) % 7 === 0) ? 0.35 * Math.exp(-((beatPos + 0.5) % 1) * 10) : 0;

    // Phrase: quieter passages every N bars
    const barIndex = Math.floor(t / barSec);
    const phrasePos = (barIndex % CONFIG.phraseBars) / CONFIG.phraseBars;
    let phrase = 0.55 + 0.45 * Math.sin(phrasePos * Math.PI * 2 + channel);
    if ((barIndex % CONFIG.phraseBars) >= CONFIG.phraseBars - 2) phrase *= 0.55; // breakdown

    const level = CONFIG.quietFloor + (1 - CONFIG.quietFloor) * clamp(intensity01, 0, 1);
    const env = (pulse * accent + ghost) * phrase * level;
    return clamp(env, 0, 1.8);
  }

  function springStep(pos, vel, target, dt, rising) {
    const k = rising ? CONFIG.attack : CONFIG.release;
    const acc = (k * (target - pos) - CONFIG.damping * vel) / CONFIG.mass;
    const v2 = vel + acc * dt;
    const p2 = pos + v2 * dt;
    return { pos: p2, vel: v2 };
  }

  function integrateNeedle(state, targetPct, dtSec) {
    let dt = clamp(dtSec, 0, CONFIG.maxDtSec);
    let pos = state.posPct;
    let vel = state.velPct;
    const step = CONFIG.substepSec;
    while (dt > 1e-6) {
      const h = Math.min(step, dt);
      const rising = targetPct >= pos || (targetPct > pos - 0.01 && vel >= 0);
      const next = springStep(pos, vel, targetPct, h, rising);
      pos = next.pos;
      vel = next.vel;
      dt -= h;
    }
    state.posPct = pos;
    state.velPct = vel;
    return pos;
  }

  function intensityFromSignal(kind, model, traffic) {
    const idle = 0;
    if (!model) return idle;
    if (kind === 'sites' || kind === 'devices') {
      const clients = (model.sites || []).reduce((a, s) => a + (Number(s.clients) || 0), 0);
      return clamp(clients / 80, 0, 1);
    }
    if (kind === 'wan') {
      if (traffic && Array.isArray(traffic.sites) && traffic.sites.length) {
        let bytes = 0;
        traffic.sites.forEach((s) => {
          bytes += Number(s.rxBytes || s.txBytes || s.bytes || 0) || 0;
        });
        // Log-ish scale: a few MB of recent counters → noticeable
        return clamp(Math.log10(1 + bytes) / 8, 0, 1);
      }
      return idle;
    }
    if (kind === 'protect' || kind === 'cameras') {
      const n = (model.protectCameras || []).length + (model.protectSecurity || []).length;
      return clamp(n / 12, 0, 1);
    }
    // firmware, access, and unknown: idle constant sway only
    return idle;
  }

  function amplitudeFor(truePct, intensity01, audioLevel01) {
    const safe = maxSafeAmplitude(truePct);
    if (safe <= 0) return 0;
    const base = intensity01 > 0.02
      ? CONFIG.idleAmplitudePct + (CONFIG.maxAmplitudePct - CONFIG.idleAmplitudePct) * intensity01
      : CONFIG.idleAmplitudePct;
    const audio = audioLevel01 != null ? CONFIG.idleAmplitudePct + (CONFIG.maxAmplitudePct - CONFIG.idleAmplitudePct) * clamp(audioLevel01, 0, 1) : base;
    return Math.min(safe, audioLevel01 != null ? audio : base);
  }

  function createEngine(opts) {
    opts = opts || {};
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const meters = new Map();
    let raf = 0;
    let lastTs = 0;
    let musicTime = 0;
    let running = false;
    let reducedMotion = false;
    let modalOpen = false;
    let tabHidden = false;
    let audioLevels = null; // Float32Array or null
    let frameCostMs = 0;
    let frameCount = 0;

    function isHifi() {
      if (!doc || !doc.documentElement) return false;
      return doc.documentElement.getAttribute('data-skin') === 'hifi';
    }

    function prefersReduced() {
      if (opts.reducedMotion != null) return !!opts.reducedMotion;
      if (!win || !win.matchMedia) return false;
      try { return win.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
    }

    function meterOnscreen(el) {
      if (!el || !win) return true;
      try {
        const r = el.getBoundingClientRect();
        return r.bottom > 0 && r.top < (win.innerHeight || 0) && r.right > 0 && r.left < (win.innerWidth || 0);
      } catch (e) {
        return true;
      }
    }

    function applyTransform(m) {
      if (!m.el) return;
      const deg = pctToDeg(m.posPct);
      m.el.style.transform = 'rotate(' + deg.toFixed(3) + 'deg)';
    }

    function syncMarker(m) {
      if (!m.marker) return;
      const deg = pctToDeg(m.truePct);
      m.marker.setAttribute('transform', 'rotate(' + deg.toFixed(3) + ' ' + 90 + ' ' + 96 + ')');
    }

    function shouldAnimate() {
      if (!isHifi()) return false;
      if (reducedMotion || prefersReduced()) return false;
      if (modalOpen) return false;
      if (tabHidden) return false;
      return true;
    }

    function tick(ts) {
      raf = 0;
      if (!running) return;
      const t0 = (win && win.performance && win.performance.now) ? win.performance.now() : ts;
      if (!lastTs) lastTs = ts;
      let dt = (ts - lastTs) / 1000;
      lastTs = ts;
      if (dt > CONFIG.maxDtSec) dt = CONFIG.maxDtSec;
      if (dt < 0) dt = 0;
      musicTime += dt;

      const animate = shouldAnimate();
      let any = false;

      meters.forEach((m) => {
        if (!m.el || !m.el.isConnected) return;
        any = true;
        if (m.parked || reducedMotion || prefersReduced()) {
          m.posPct = m.truePct;
          m.velPct = 0;
          applyTransform(m);
          return;
        }
        if (!animate || !meterOnscreen(m.wrap || m.el)) {
          // Freeze in place (keep velocity for smooth resume)
          return;
        }

        let target = m.truePct;
        if (!m.holding) {
          let level = null;
          if (audioLevels && audioLevels.length && m.bandIndex != null) {
            level = audioLevels[m.bandIndex % audioLevels.length];
          }
          if (level != null && level > 0.01) {
            const amp = amplitudeFor(m.truePct, m.intensity, level);
            // Audio peaks push above centre; release falls back (VU-like)
            target = m.truePct + amp * (level * 2 - 0.35);
          } else {
            const env = musicEnvelope(musicTime, m.channel, m.intensity);
            const amp = amplitudeFor(m.truePct, m.intensity, null);
            // Signed swing: envelope modulates a bipolar beat shape
            const beatSec = 60 / CONFIG.tempoBpm;
            const phase = (musicTime / beatSec + m.channel * 0.17) % 1;
            const bipolar = phase < 0.18 ? (1 - phase / 0.18) : -(phase - 0.18) / 0.82 * 0.35;
            target = m.truePct + amp * env * bipolar;
          }
          const safe = maxSafeAmplitude(m.truePct);
          target = clamp(target, m.truePct - safe, m.truePct + safe);
          target = clamp(target, 0, 100);
          // Never leave the true zone
          const z = zoneForPct(m.truePct);
          const b = zoneBounds(z);
          target = clamp(target, b.lo + 0.05, b.hi - 0.05);
        } else {
          target = m.truePct;
        }

        integrateNeedle(m, target, dt);
        // Soft clamp display inside zone
        const z = zoneForPct(m.truePct);
        const b = zoneBounds(z);
        m.posPct = clamp(m.posPct, b.lo, b.hi);
        applyTransform(m);
      });

      const t1 = (win && win.performance && win.performance.now) ? win.performance.now() : ts;
      frameCostMs += Math.max(0, t1 - t0);
      frameCount += 1;

      if (any && running) {
        raf = (win && win.requestAnimationFrame) ? win.requestAnimationFrame(tick) : 0;
      } else {
        running = false;
      }
    }

    function ensureLoop() {
      if (running) return;
      if (!meters.size) return;
      running = true;
      lastTs = 0;
      if (win && win.requestAnimationFrame) raf = win.requestAnimationFrame(tick);
    }

    function stopLoop() {
      running = false;
      if (raf && win && win.cancelAnimationFrame) win.cancelAnimationFrame(raf);
      raf = 0;
    }

    function upsert(spec) {
      const id = String(spec.id || '');
      if (!id) return null;
      let m = meters.get(id);
      const truePct = spec.missing || spec.stale || !Number.isFinite(spec.pct)
        ? 0
        : clamp(spec.pct, 0, 100);
      const parked = !!(spec.missing || spec.stale || spec.parked);
      if (!m) {
        m = {
          id,
          el: spec.el || null,
          wrap: spec.wrap || null,
          marker: spec.marker || null,
          truePct,
          posPct: parked ? truePct : (spec.fromRest ? 0 : truePct),
          velPct: 0,
          channel: spec.channel != null ? spec.channel : meters.size,
          bandIndex: spec.bandIndex != null ? spec.bandIndex : meters.size,
          intensity: clamp(spec.intensity || 0, 0, 1),
          parked,
          holding: false,
          kind: spec.kind || id,
        };
        meters.set(id, m);
      } else {
        // Refresh: travel from old reading to new — never snap to zero
        m.el = spec.el || m.el;
        m.wrap = spec.wrap || m.wrap;
        m.marker = spec.marker || m.marker;
        m.truePct = truePct;
        m.parked = parked;
        m.intensity = clamp(spec.intensity != null ? spec.intensity : m.intensity, 0, 1);
        m.kind = spec.kind || m.kind;
        if (parked) {
          m.posPct = truePct;
          m.velPct = 0;
        }
      }
      if (reducedMotion || prefersReduced()) {
        m.posPct = m.truePct;
        m.velPct = 0;
      }
      syncMarker(m);
      applyTransform(m);
      ensureLoop();
      return m;
    }

    function syncFromDom(root, list) {
      const scope = root || doc;
      if (!scope) return;
      const seen = new Set();
      (list || []).forEach((spec, i) => {
        const el = scope.querySelector('.vu-needle[data-meter-id="' + spec.id + '"]');
        const wrap = el && el.closest ? el.closest('.vu-wrap') : null;
        const marker = scope.querySelector('.vu-true-mark[data-meter-id="' + spec.id + '"]');
        upsert({
          id: spec.id,
          kind: spec.kind || spec.id,
          pct: spec.pct,
          missing: spec.missing,
          stale: spec.stale,
          intensity: spec.intensity,
          channel: i,
          bandIndex: i,
          el,
          wrap,
          marker,
          fromRest: !meters.has(spec.id),
        });
        seen.add(spec.id);
      });
      // Drop detached meters
      Array.from(meters.keys()).forEach((id) => {
        if (!seen.has(id)) {
          const m = meters.get(id);
          if (!m.el || !m.el.isConnected) meters.delete(id);
        }
      });
      ensureLoop();
    }

    function setHolding(id, on) {
      const m = meters.get(id);
      if (!m || m.parked) return;
      m.holding = !!on;
      ensureLoop();
    }

    function setModalOpen(on) { modalOpen = !!on; if (!modalOpen) ensureLoop(); }
    function setTabHidden(on) { tabHidden = !!on; if (!tabHidden) { lastTs = 0; ensureLoop(); } }
    function setReducedMotion(on) {
      reducedMotion = !!on;
      if (reducedMotion) {
        meters.forEach((m) => { m.posPct = m.truePct; m.velPct = 0; applyTransform(m); });
      } else ensureLoop();
    }
    function setAudioLevels(levels) { audioLevels = levels; }
    function clearAudioLevels() { audioLevels = null; }

    function getMeter(id) { return meters.get(id) || null; }
    function getFrameStats() {
      return {
        avgFrameCostMs: frameCount ? frameCostMs / frameCount : 0,
        frames: frameCount,
      };
    }
    function resetFrameStats() { frameCostMs = 0; frameCount = 0; }

    function destroy() {
      stopLoop();
      meters.clear();
    }

    return {
      CONFIG,
      syncFromDom,
      upsert,
      setHolding,
      setModalOpen,
      setTabHidden,
      setReducedMotion,
      setAudioLevels,
      clearAudioLevels,
      getMeter,
      getFrameStats,
      resetFrameStats,
      ensureLoop,
      stopLoop,
      destroy,
      pctToDeg,
      zoneForPct,
      maxSafeAmplitude,
      musicEnvelope,
      integrateNeedle,
      intensityFromSignal,
      shouldAnimate: () => shouldAnimate(),
      _meters: meters,
    };
  }

  return {
    CONFIG,
    ZONE,
    clamp,
    pctToDeg,
    degToPct,
    zoneForPct,
    zoneBounds,
    maxSafeAmplitude,
    musicEnvelope,
    integrateNeedle,
    springStep,
    intensityFromSignal,
    amplitudeFor,
    createEngine,
  };
});
