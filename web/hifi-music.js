/**
 * HiFi skin optional background music + vinyl needle-drop intro.
 *
 * Decorative only. Lazy-loads audio from same origin (/hifi-music/…).
 * Never autoplays with sound — starts only on explicit user play.
 *
 * Tunables live in CONFIG. Crossfade offset (intro → track) is there too.
 */
(function (root) {
  'use strict';

  const CONFIG = {
    defaultVolume: 0.22,
    fadeInSec: 1.4,
    fadeOutSec: 0.7,
    skinFadeOutSec: 0.55,
    // Seconds before the intro ends when the track begins fading in.
    introCrossfadeSec: 1.15,
    // Pause shorter than this is treated as resume (no re-intro).
    resumeWindowMs: 30000,
    crackleGain: 0.045,
    storageKey: 'unifi_hifi_music',
    // Frequency band centres (Hz) mapped to meters in order
    bandHz: [80, 180, 350, 700, 1400, 2800, 5000],
  };

  const LS = CONFIG.storageKey;

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(LS);
      if (!raw) return { volume: CONFIG.defaultVolume, muted: false, wantPlay: false };
      const j = JSON.parse(raw);
      return {
        volume: typeof j.volume === 'number' ? Math.max(0, Math.min(1, j.volume)) : CONFIG.defaultVolume,
        muted: !!j.muted,
        wantPlay: !!j.wantPlay,
      };
    } catch (e) {
      return { volume: CONFIG.defaultVolume, muted: false, wantPlay: false };
    }
  }

  function savePrefs(p) {
    try {
      localStorage.setItem(LS, JSON.stringify({
        volume: p.volume,
        muted: p.muted,
        wantPlay: p.wantPlay,
      }));
    } catch (e) {}
  }

  const state = {
    ready: false,
    available: false,
    urls: null,
    missingLogged: false,
    prefs: loadPrefs(),
    ctx: null,
    master: null,
    analyser: null,
    trackBuf: null,
    introBuf: null,
    crackleBuf: null,
    trackSrc: null,
    introSrc: null,
    crackleSrc: null,
    trackGain: null,
    introGain: null,
    crackleGainNode: null,
    playing: false,
    introActive: false,
    pausedAt: 0,
    stopKind: 'stopped', // stopped | paused
    loadPromise: null,
    raf: 0,
    hooks: null,
    cancelledGen: 0,
  };

  function $(id) { return document.getElementById(id); }

  function transportEl() { return $('hifi-transport'); }

  function setTransportVisible(on) {
    const el = transportEl();
    if (!el) return;
    el.hidden = !on;
    el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  function syncTransportUi() {
    const el = transportEl();
    if (!el || el.hidden) return;
    const play = $('hifi-music-play');
    const mute = $('hifi-music-mute');
    const vol = $('hifi-music-volume');
    const status = $('hifi-music-status');
    if (play) {
      play.setAttribute('aria-pressed', String(state.playing));
      play.textContent = state.playing ? 'Pause' : 'Play';
      play.title = state.playing ? 'Pause HiFi music' : (state.prefs.wantPlay ? 'Resume HiFi music' : 'Play HiFi music');
    }
    if (mute) {
      mute.setAttribute('aria-pressed', String(state.prefs.muted));
      mute.textContent = state.prefs.muted ? 'Unmute' : 'Mute';
    }
    if (vol) {
      vol.value = String(Math.round(state.prefs.volume * 100));
      vol.setAttribute('aria-valuenow', vol.value);
    }
    if (status) {
      if (!state.available) status.textContent = '';
      else if (state.playing && state.introActive) status.textContent = 'Needle drop…';
      else if (state.playing) status.textContent = 'Playing';
      else if (state.prefs.wantPlay) status.textContent = 'Ready';
      else status.textContent = 'Stopped';
    }
  }

  function effectiveGain() {
    if (state.prefs.muted) return 0;
    return state.prefs.volume;
  }

  function applyMasterGain(fadeSec) {
    if (!state.master || !state.ctx) return;
    const g = effectiveGain();
    const now = state.ctx.currentTime;
    try {
      state.master.gain.cancelScheduledValues(now);
      state.master.gain.setValueAtTime(state.master.gain.value, now);
      state.master.gain.linearRampToValueAtTime(g, now + Math.max(0.01, fadeSec || 0.05));
    } catch (e) {
      state.master.gain.value = g;
    }
  }

  async function fetchManifest() {
    const resp = await fetch('/api/hifi-music', { credentials: 'same-origin' });
    if (!resp.ok) return null;
    return resp.json();
  }

  async function ensureAvailable() {
    if (state.available && state.urls) return true;
    try {
      const man = await fetchManifest();
      if (!man || !man.available || !man.track) {
        if (!state.missingLogged) {
          state.missingLogged = true;
          console.info('[hifi-music] No track configured (set HIFI_MUSIC_PATH). Transport hidden.');
        }
        setTransportVisible(false);
        state.available = false;
        return false;
      }
      state.urls = man;
      state.available = true;
      setTransportVisible(true);
      syncTransportUi();
      return true;
    } catch (e) {
      if (!state.missingLogged) {
        state.missingLogged = true;
        console.info('[hifi-music] Manifest failed; transport hidden.', e && e.message);
      }
      setTransportVisible(false);
      return false;
    }
  }

  function AudioCtx() {
    return window.AudioContext || window.webkitAudioContext;
  }

  async function ensureContext() {
    const AC = AudioCtx();
    if (!AC) throw new Error('Web Audio unavailable');
    if (!state.ctx) {
      state.ctx = new AC();
      state.master = state.ctx.createGain();
      state.master.gain.value = effectiveGain();
      state.analyser = state.ctx.createAnalyser();
      state.analyser.fftSize = 256;
      state.analyser.smoothingTimeConstant = 0.7;
      state.master.connect(state.analyser);
      state.analyser.connect(state.ctx.destination);
      state.trackGain = state.ctx.createGain();
      state.introGain = state.ctx.createGain();
      state.crackleGainNode = state.ctx.createGain();
      state.trackGain.connect(state.master);
      state.introGain.connect(state.master);
      state.crackleGainNode.connect(state.master);
    }
    if (state.ctx.state === 'suspended') {
      try { await state.ctx.resume(); } catch (e) {}
    }
    return state.ctx;
  }

  async function decodeUrl(url) {
    if (!url) return null;
    const resp = await fetch(url, { credentials: 'same-origin' });
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    const ctx = await ensureContext();
    return await new Promise((resolve, reject) => {
      ctx.decodeAudioData(buf.slice(0), resolve, reject);
    });
  }

  async function loadBuffers() {
    if (state.loadPromise) return state.loadPromise;
    state.loadPromise = (async () => {
      await ensureContext();
      if (!state.trackBuf) state.trackBuf = await decodeUrl(state.urls.track);
      if (!state.trackBuf) throw new Error('track decode failed');
      if (state.urls.intro && !state.introBuf) {
        try { state.introBuf = await decodeUrl(state.urls.intro); } catch (e) { state.introBuf = null; }
      }
      if (state.urls.crackle && !state.crackleBuf) {
        try { state.crackleBuf = await decodeUrl(state.urls.crackle); } catch (e) { state.crackleBuf = null; }
      }
    })();
    try {
      await state.loadPromise;
    } catch (e) {
      state.loadPromise = null;
      throw e;
    }
    return state.loadPromise;
  }

  function stopSource(src) {
    if (!src) return;
    try { src.onended = null; src.stop(0); } catch (e) {}
    try { src.disconnect(); } catch (e) {}
  }

  function cancelScheduled() {
    state.cancelledGen += 1;
    stopSource(state.trackSrc); state.trackSrc = null;
    stopSource(state.introSrc); state.introSrc = null;
    stopSource(state.crackleSrc); state.crackleSrc = null;
    state.introActive = false;
    if (state.ctx) {
      const now = state.ctx.currentTime;
      [state.trackGain, state.introGain, state.crackleGainNode].forEach((g) => {
        if (!g) return;
        try {
          g.gain.cancelScheduledValues(now);
          g.gain.setValueAtTime(0, now);
        } catch (e) {}
      });
    }
  }

  function startAnalyserPump() {
    if (state.raf) return;
    const freq = new Uint8Array(state.analyser ? state.analyser.frequencyBinCount : 0);
    const bands = new Float32Array(CONFIG.bandHz.length);
    const loop = () => {
      state.raf = 0;
      if (!state.playing || !state.analyser) {
        const eng = state.hooks && state.hooks.getVuEngine && state.hooks.getVuEngine();
        if (eng && eng.clearAudioLevels) eng.clearAudioLevels();
        return;
      }
      state.analyser.getByteFrequencyData(freq);
      const sr = state.ctx.sampleRate;
      const binHz = sr / state.analyser.fftSize;
      for (let i = 0; i < CONFIG.bandHz.length; i++) {
        const bin = Math.min(freq.length - 1, Math.round(CONFIG.bandHz[i] / binHz));
        const v = (freq[bin] || 0) / 255;
        bands[i] = v;
      }
      const eng = state.hooks && state.hooks.getVuEngine && state.hooks.getVuEngine();
      if (eng && eng.setAudioLevels) eng.setAudioLevels(bands);
      state.raf = requestAnimationFrame(loop);
    };
    state.raf = requestAnimationFrame(loop);
  }

  function stopAnalyserPump() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    const eng = state.hooks && state.hooks.getVuEngine && state.hooks.getVuEngine();
    if (eng && eng.clearAudioLevels) eng.clearAudioLevels();
  }

  function makeBufferSource(buf, loop) {
    const src = state.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = !!loop;
    return src;
  }

  function schedulePlayback(withIntro) {
    const gen = state.cancelledGen;
    const ctx = state.ctx;
    const now = ctx.currentTime + 0.05;
    const vol = 1; // relative; master handles mute/volume

    cancelScheduled();
    // cancelScheduled bumps gen — capture after
    const myGen = state.cancelledGen;
    if (gen !== myGen - 1 && gen !== state.cancelledGen) {
      /* ok */
    }

    const stillValid = () => state.cancelledGen === myGen && state.playing;

    state.trackSrc = makeBufferSource(state.trackBuf, true);
    state.trackSrc.connect(state.trackGain);

    if (withIntro && state.introBuf) {
      state.introActive = true;
      const introDur = state.introBuf.duration;
      const cross = Math.min(CONFIG.introCrossfadeSec, Math.max(0.2, introDur * 0.4));
      const trackStart = now + Math.max(0.05, introDur - cross);

      state.introSrc = makeBufferSource(state.introBuf, false);
      state.introSrc.connect(state.introGain);
      state.introGain.gain.setValueAtTime(0, now);
      state.introGain.gain.linearRampToValueAtTime(vol, now + 0.08);
      state.introGain.gain.setValueAtTime(vol, trackStart);
      state.introGain.gain.linearRampToValueAtTime(0, trackStart + cross);

      state.trackGain.gain.setValueAtTime(0, now);
      state.trackGain.gain.setValueAtTime(0, trackStart);
      state.trackGain.gain.linearRampToValueAtTime(vol, trackStart + cross);

      state.introSrc.start(now);
      state.trackSrc.start(trackStart);
      state.introSrc.onended = () => {
        if (!stillValid()) return;
        state.introActive = false;
        syncTransportUi();
      };
    } else {
      state.introActive = false;
      state.trackGain.gain.setValueAtTime(0, now);
      state.trackGain.gain.linearRampToValueAtTime(vol, now + CONFIG.fadeInSec);
      state.trackSrc.start(now);
    }

    if (state.crackleBuf) {
      state.crackleSrc = makeBufferSource(state.crackleBuf, true);
      state.crackleSrc.connect(state.crackleGainNode);
      state.crackleGainNode.gain.setValueAtTime(0, now);
      state.crackleGainNode.gain.linearRampToValueAtTime(CONFIG.crackleGain, now + 0.4);
      state.crackleSrc.start(now);
    }

    applyMasterGain(0.05);
    startAnalyserPump();
    syncTransportUi();
  }

  async function play() {
    const skin = state.hooks && state.hooks.getSkin ? state.hooks.getSkin() : 'hifi';
    if (skin !== 'hifi') return;
    if (!(await ensureAvailable())) return;

    const briefResume = state.stopKind === 'paused'
      && state.pausedAt
      && (Date.now() - state.pausedAt) < CONFIG.resumeWindowMs;

    state.prefs.wantPlay = true;
    savePrefs(state.prefs);

    try {
      await ensureContext();
      await loadBuffers();
    } catch (e) {
      console.info('[hifi-music] Failed to load audio', e && e.message);
      setTransportVisible(false);
      return;
    }

    state.playing = true;
    const withIntro = !briefResume;
    if (!briefResume) state.stopKind = 'stopped';
    schedulePlayback(withIntro);
  }

  function pause(opts) {
    opts = opts || {};
    if (!state.playing && !state.introActive) {
      syncTransportUi();
      return;
    }
    state.playing = false;
    state.pausedAt = Date.now();
    state.stopKind = opts.asStop ? 'stopped' : 'paused';
    if (opts.asStop) state.prefs.wantPlay = false;
    savePrefs(state.prefs);

    const ctx = state.ctx;
    if (ctx && state.master) {
      const now = ctx.currentTime;
      const fade = opts.fadeSec != null ? opts.fadeSec : CONFIG.fadeOutSec;
      try {
        state.master.gain.cancelScheduledValues(now);
        state.master.gain.setValueAtTime(state.master.gain.value, now);
        state.master.gain.linearRampToValueAtTime(0, now + fade);
      } catch (e) {}
      const gen = state.cancelledGen;
      setTimeout(() => {
        if (state.cancelledGen !== gen && state.playing) return;
        cancelScheduled();
        applyMasterGain(0.01);
      }, Math.ceil(fade * 1000) + 30);
    } else {
      cancelScheduled();
    }
    stopAnalyserPump();
    syncTransportUi();
  }

  function stopHard() {
    state.playing = false;
    state.stopKind = 'stopped';
    state.prefs.wantPlay = false;
    savePrefs(state.prefs);
    cancelScheduled();
    stopAnalyserPump();
    if (state.ctx && state.master) {
      try { state.master.gain.value = 0; } catch (e) {}
    }
    syncTransportUi();
  }

  function setMuted(on) {
    state.prefs.muted = !!on;
    savePrefs(state.prefs);
    applyMasterGain(0.08);
    // Mute mid-intro must silence immediately but keep graph scheduled only if still playing —
    // master gain covers it. If we need to cancel music starting later after skin switch, that's stopHard.
    syncTransportUi();
  }

  function setVolume(v) {
    state.prefs.volume = Math.max(0, Math.min(1, Number(v) || 0));
    savePrefs(state.prefs);
    applyMasterGain(0.05);
    syncTransportUi();
  }

  function onSkin(skin) {
    if (skin === 'hifi') {
      ensureAvailable().then(() => syncTransportUi());
      return;
    }
    // UniFi: fade out and stop; cancel intro so track never starts later
    if (state.playing || state.introActive) {
      pause({ asStop: true, fadeSec: CONFIG.skinFadeOutSec });
      // Immediately invalidate scheduled track start
      cancelScheduled();
      stopAnalyserPump();
    }
    setTransportVisible(false);
  }

  function bindUi() {
    const playBtn = $('hifi-music-play');
    const muteBtn = $('hifi-music-mute');
    const vol = $('hifi-music-volume');
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        if (state.playing) pause({});
        else play().catch(() => {});
      });
    }
    if (muteBtn) {
      muteBtn.addEventListener('click', () => setMuted(!state.prefs.muted));
    }
    if (vol) {
      vol.addEventListener('input', () => setVolume(Number(vol.value) / 100));
    }
  }

  function init(hooks) {
    state.hooks = hooks || {};
    state.ready = true;
    bindUi();
    setTransportVisible(false);
    // Probe availability; show transport only when track exists. Never autoplay.
    ensureAvailable().then((ok) => {
      if (!ok) return;
      syncTransportUi();
      // If music was on last visit, show Ready — user must click Play (autoplay policy).
    });
  }

  // Test seams
  const api = {
    CONFIG,
    init,
    play,
    pause,
    stopHard,
    setMuted,
    setVolume,
    onSkin,
    ensureAvailable,
    _state: state,
    _schedulePlayback: schedulePlayback,
    _cancelScheduled: cancelScheduled,
    _loadPrefs: loadPrefs,
    _savePrefs: savePrefs,
  };

  root.UniFiHifiMusic = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
