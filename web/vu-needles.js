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
    // Peak-to-peak decorative bounce in degrees (of the ~96° sweep).
    // Idle configured 6–8° so spring lag still lands sampled travel in 5–8°;
    // music targets are widened (~1.55×) so the RENDERED swing after spring
    // lands in 8–14° (including end-stop meters).
    idlePeakToPeakDegMin: 6,
    idlePeakToPeakDegMax: 8,
    musicPeakToPeakDegMin: 8,
    musicPeakToPeakDegMax: 14,
    // Widen music bounce *targets* so spring lag still yields 8–14° rendered
    musicSpringComp: 1.55,
    musicStiffness: 360,
    musicDamping: 24,
    idleStiffness: 220,
    idleDamping: 30,
    // Rolling AGC window for real-track frequency bands
    agcWindowSec: 3.5,
    agcMinSpan: 0.05, // floor so compressed tracks still expand
    // Per-band envelope follower (attack / release)
    envAttackSec: 0.075,   // 60–90 ms
    envReleaseSec: 0.32,   // 250–400 ms
    // Music envelope shape (idle synthetic)
    accentBoost: 1.55,
    quietFloor: 0.28,
    phraseBars: 8,
    // Zone edges on the dial (status colours only — never clamp sway to these)
    zoneWarnAt: 70,
    zoneOkAt: 85,
    restDeg: -48,
    sweepDeg: 96,
    // Hold glide — settle to true within ~400ms
    holdAttack: 420,
    holdDamping: 28,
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

  function degToAmpPct(deg) {
    return (deg / CONFIG.sweepDeg) * 100;
  }

  /**
   * Per-band envelope + rolling min/max AGC. One envelope per band is computed
   * once in push() so meters that share a band see the same sample. No sine
   * drive — the needle follows the envelope across the bounce window.
   */
  function createAudioAgc(opts) {
    opts = opts || {};
    const windowSec = opts.windowSec != null ? opts.windowSec : CONFIG.agcWindowSec;
    const minSpan = opts.minSpan != null ? opts.minSpan : CONFIG.agcMinSpan;
    const attackSec = opts.attackSec != null ? opts.attackSec : CONFIG.envAttackSec;
    const releaseSec = opts.releaseSec != null ? opts.releaseSec : CONFIG.envReleaseSec;
    const history = []; // { t, env: number[] }
    let env = [];       // current envelope per band
    let bandOut = [];   // per-band { level01, bipolar, beat, raw, norm }
    let lastT = null;
    let prevNorm = [];

    function push(levels, timeSec) {
      if (!levels || !levels.length) return;
      const t = timeSec != null ? timeSec : 0;
      let dt = lastT == null ? 1 / 60 : (t - lastT);
      if (!(dt > 0) || dt > 0.08) dt = 1 / 60;
      lastT = t;

      const n = levels.length;
      while (env.length < n) env.push(0);
      const envCopy = [];
      for (let i = 0; i < n; i++) {
        const raw = Number(levels[i]) || 0;
        const cur = env[i];
        const tau = raw > cur ? attackSec : releaseSec;
        const a = 1 - Math.exp(-dt / Math.max(1e-4, tau));
        env[i] = cur + (raw - cur) * a;
        envCopy.push(env[i]);
      }

      history.push({ t: t, env: envCopy });
      while (history.length > 1 && t - history[0].t > windowSec) history.shift();
      const maxSamples = Math.ceil(windowSec * 70);
      while (history.length > maxSamples) history.shift();

      // One normalized envelope per band for this frame
      bandOut = [];
      for (let i = 0; i < n; i++) {
        let mn = Infinity;
        let mx = -Infinity;
        for (let h = 0; h < history.length; h++) {
          const v = history[h].env[i % history[h].env.length];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        const span = Math.max(minSpan, mx - mn);
        const norm = clamp((env[i] - mn) / span, 0, 1);
        const prev = prevNorm[i] != null ? prevNorm[i] : norm;
        const delta = norm - prev;
        prevNorm[i] = norm;
        const beat = delta > 0.06 ? clamp(delta * 4, 0, 1) : 0;

        // Flat passages: blend a slow movement so swing stays above idle
        const flatness = 1 - clamp(span / Math.max(minSpan * 4, 0.12), 0, 1);
        const slow = 0.5 + 0.45 * Math.sin(t * Math.PI * 2 * 0.45 + i * 1.17);
        let drive = norm;
        if (flatness > 0.35) {
          drive = clamp(norm * (1 - flatness * 0.75) + slow * flatness * 0.75, 0, 1);
        }
        // Keep a music floor so quiet/compressed tracks still exceed idle
        const level01 = clamp(0.38 + 0.62 * Math.max(drive, beat * 0.7), 0, 1);
        // Envelope across the bounce window: low → high (no fixed sine)
        const bipolar = clamp(level01 * 2 - 1, -1, 1);
        bandOut[i] = {
          level01: level01,
          bipolar: bipolar,
          beat: beat,
          raw: Number(levels[i]) || 0,
          norm: norm,
          env: env[i],
        };
      }
    }

    function clear() {
      history.length = 0;
      env = [];
      bandOut = [];
      prevNorm = [];
      lastT = null;
    }

    /**
     * Returns { level01, bipolar, beat } for one band (from last push).
     * level01 is AGC-normalized 0..1; bipolar −1..1 follows the envelope.
     */
    function sample(bandIndex) {
      if (!bandOut.length) {
        return { level01: 0.55, bipolar: 0, beat: 0, raw: 0 };
      }
      const idx = ((bandIndex % bandOut.length) + bandOut.length) % bandOut.length;
      return bandOut[idx];
    }

    function hasSignal() {
      return history.length > 0;
    }

    return { push: push, clear: clear, sample: sample, hasSignal: hasSignal, _history: history };
  }

  /**
   * Half-amplitude in % of scale for the requested peak-to-peak degree range.
   * Sway is allowed to cross colour zones — only physical end stops (0/100) bind it.
   * When audio is active, the window is always the music band (8–14°) and strictly
   * wider than the idle window for the same intensity.
   */
  function halfAmplitudePct(truePct, intensity01, audioLevel01) {
    const hasAudio = audioLevel01 != null && audioLevel01 >= 0;
    let ppMin = hasAudio ? CONFIG.musicPeakToPeakDegMin : CONFIG.idlePeakToPeakDegMin;
    let ppMax = hasAudio ? CONFIG.musicPeakToPeakDegMax : CONFIG.idlePeakToPeakDegMax;
    const drive = hasAudio
      ? clamp(0.42 + 0.58 * clamp(audioLevel01, 0, 1), 0, 1)
      : clamp(0.55 + 0.45 * clamp(intensity01, 0, 1), 0, 1);
    let peakToPeakDeg = ppMin + (ppMax - ppMin) * drive;
    if (hasAudio) {
      // Never narrower than idle max — music must always read larger than idle
      peakToPeakDeg = Math.max(peakToPeakDeg, CONFIG.idlePeakToPeakDegMax + 0.5);
      peakToPeakDeg = clamp(peakToPeakDeg, CONFIG.musicPeakToPeakDegMin, CONFIG.musicPeakToPeakDegMax);
      // Widen the *target* window so spring lag still yields the configured
      // 8–14° RENDERED peak-to-peak (including ~97–100% end-stop meters).
      peakToPeakDeg *= CONFIG.musicSpringComp;
    }
    return degToAmpPct(peakToPeakDeg / 2);
  }

  /** @deprecated kept as alias for older tests — now means end-stop headroom only */
  function maxSafeAmplitude(truePct) {
    // Headroom to the nearer physical end stop (not colour-zone edges).
    return Math.max(0, Math.min(truePct, 100 - truePct, degToAmpPct(CONFIG.musicPeakToPeakDegMax / 2 + 1)));
  }

  /**
   * Asymmetric end-stop clamp: near 0/100 bounce mostly inward, never past stops.
   * Returns { lo, hi } whose span matches the configured peak-to-peak (2*halfAmp)
   * whenever the scale allows — so WAN 99.8% still swings ~5–8° idle / ~9–14° music.
   */
  function bounceBounds(truePct, halfAmp) {
    const p = clamp(truePct, 0, 100);
    const full = Math.max(0, halfAmp * 2); // desired peak-to-peak in % of scale
    let lo = p - halfAmp;
    let hi = p + halfAmp;
    // Fold overflow past physical end stops inward so total travel stays ~full
    if (lo < 0) {
      hi = Math.min(100, 0 + full);
      lo = 0;
    }
    if (hi > 100) {
      lo = Math.max(0, 100 - full);
      hi = 100;
    }
    // Guarantee a usable one-sided window near the ends even if halfAmp was tiny
    if (p >= 97) {
      hi = 100;
      lo = Math.min(lo, Math.max(0, 100 - Math.max(full, degToAmpPct(5))));
      if (hi - lo < degToAmpPct(5)) lo = Math.max(0, 100 - degToAmpPct(5));
    }
    if (p <= 3) {
      lo = 0;
      hi = Math.max(hi, Math.min(100, Math.max(full, degToAmpPct(5))));
      if (hi - lo < degToAmpPct(5)) hi = Math.min(100, degToAmpPct(5));
    }
    return { lo: clamp(lo, 0, 100), hi: clamp(hi, 0, 100) };
  }

  /**
   * Map a bipolar (−1…+1) drive across the full bounce window so end-stop
   * meters use the one-sided travel instead of only ±halfAmp around truePct.
   */
  function bounceTarget(truePct, halfAmp, bipolar) {
    const bounds = bounceBounds(truePct, halfAmp);
    const span = bounds.hi - bounds.lo;
    if (span <= 0) return clamp(truePct, 0, 100);
    const mid = (bounds.lo + bounds.hi) / 2;
    const u = clamp(bipolar, -1, 1);
    return clamp(mid + (span / 2) * u, bounds.lo, bounds.hi);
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

  function springStep(pos, vel, target, dt, rising, opts) {
    opts = opts || {};
    const k = opts.stiffness != null
      ? opts.stiffness
      : (rising ? CONFIG.attack : CONFIG.release);
    const damp = opts.damping != null ? opts.damping : CONFIG.damping;
    const acc = (k * (target - pos) - damp * vel) / CONFIG.mass;
    const v2 = vel + acc * dt;
    const p2 = pos + v2 * dt;
    return { pos: p2, vel: v2 };
  }

  function integrateNeedle(state, targetPct, dtSec, opts) {
    let dt = clamp(dtSec, 0, CONFIG.maxDtSec);
    let pos = state.posPct;
    let vel = state.velPct;
    const step = CONFIG.substepSec;
    while (dt > 1e-6) {
      const h = Math.min(step, dt);
      const rising = targetPct >= pos || (targetPct > pos - 0.01 && vel >= 0);
      const next = springStep(pos, vel, targetPct, h, rising, opts);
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
    // Every meter with data gets a visible bounce; intensity/audio only widen it.
    return halfAmplitudePct(truePct, intensity01, audioLevel01);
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
    let audioLevels = null; // Float32Array or null — presence means music is playing
    const audioAgc = createAudioAgc();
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
          // Off-screen / paused: still settle toward the true reading so meters
          // (e.g. Protect Cameras below the fold) are not left parked at rest (-48°).
          // Bounce resumes when the meter is on-screen again.
          if (!m.parked && Math.abs(m.posPct - m.truePct) > 0.35) {
            integrateNeedle(m, m.truePct, dt, {
              stiffness: CONFIG.holdAttack,
              damping: CONFIG.holdDamping,
            });
            m.posPct = clamp(m.posPct, 0, 100);
            applyTransform(m);
          }
          return;
        }

        let target = m.truePct;
        if (!m.holding) {
          const musicOn = !!(audioLevels && audioLevels.length);
          let agcSample = null;
          let level = null;
          if (musicOn && m.bandIndex != null) {
            agcSample = audioAgc.sample(m.bandIndex);
            level = agcSample.level01;
          }
          let amp = amplitudeFor(m.truePct, m.intensity, musicOn ? (level != null ? level : 0.55) : null);
          if (musicOn) {
            // Floor: music amplitude must exceed idle for the same meter
            const idleAmp = amplitudeFor(m.truePct, m.intensity, null);
            if (amp <= idleAmp * CONFIG.musicSpringComp) amp = idleAmp * CONFIG.musicSpringComp * 1.12;
          }
          const bounds = bounceBounds(m.truePct, amp);
          if (musicOn && agcSample) {
            // Real audio: envelope across the (spring-compensated) bounce window
            target = bounceTarget(m.truePct, amp, agcSample.bipolar);
          } else {
            // Idle synthetic envelope — per-channel phase so needles differ.
            const env = musicEnvelope(musicTime, m.channel, Math.max(0.35, m.intensity));
            const beatSec = 60 / CONFIG.tempoBpm;
            const phase01 = ((musicTime / (beatSec * 1.6)) + m.channel * 0.31) % 1;
            const square = phase01 < 0.5 ? -1 : 1;
            const accent = 0.98 + 0.02 * clamp(env / 1.6, 0, 1);
            target = bounceTarget(m.truePct, amp, clamp(square * accent, -1, 1));
          }
          target = clamp(target, bounds.lo, bounds.hi);
          // Music uses a snappier spring so the envelope is readable; idle stays soft.
          // Clamp per-frame travel ~1.25° so motion stays smooth.
          const beforePct = m.posPct;
          integrateNeedle(m, target, dt, {
            stiffness: musicOn ? CONFIG.musicStiffness : CONFIG.idleStiffness,
            damping: musicOn ? CONFIG.musicDamping : CONFIG.idleDamping,
          });
          const maxStepPct = degToAmpPct(1.25);
          const delta = m.posPct - beforePct;
          if (Math.abs(delta) > maxStepPct) {
            m.posPct = beforePct + Math.sign(delta) * maxStepPct;
            m.velPct *= 0.35;
          }
        } else {
          // Hold: ease to exact true value (~400ms) with stronger spring
          integrateNeedle(m, m.truePct, dt, {
            stiffness: CONFIG.holdAttack,
            damping: CONFIG.holdDamping,
          });
        }
        // Physical end stops only — colour zones do not clamp the needle
        m.posPct = clamp(m.posPct, 0, 100);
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
    function setAudioLevels(levels) {
      audioLevels = levels;
      if (levels && levels.length) {
        const t = (win && win.performance && win.performance.now)
          ? win.performance.now() / 1000
          : musicTime;
        audioAgc.push(levels, t);
      }
    }
    function clearAudioLevels() {
      audioLevels = null;
      audioAgc.clear();
    }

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
      bounceBounds,
      bounceTarget,
      halfAmplitudePct,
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
    bounceBounds,
    bounceTarget,
    halfAmplitudePct,
    musicEnvelope,
    integrateNeedle,
    springStep,
    intensityFromSignal,
    amplitudeFor,
    createAudioAgc,
    createEngine,
  };
});
