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
    // Needle-drop: start track+crackle this many seconds after intro begins,
    // then fade them in over trackFadeInSec. Intro is expected ~3.6s.
    needleDropAtSec: 2.4,
    trackFadeInSec: 1.2,
    // Kept for older tests / resume math; needle timing uses the fields above.
    introCrossfadeSec: 1.2,
    // Playlist: overlap outgoing/incoming tracks by this many seconds.
    trackCrossfadeSec: 2,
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
    // Playlist rotation (tracks/<slug>/). Empty → single-track mode.
    playlist: [],
    trackIndex: 0,
    trackBufCache: {},
    crossfadeTimer: 0,
    startingMusic: false, // true only for the user-started session (needle drop once)
  };

  function isPlaylist() {
    return Array.isArray(state.playlist) && state.playlist.length > 0;
  }

  function currentEntry() {
    if (!isPlaylist()) return null;
    return state.playlist[state.trackIndex] || state.playlist[0] || null;
  }

  function currentCredit() {
    const entry = currentEntry();
    if (entry && entry.credit) return entry.credit;
    return state.urls && state.urls.credit ? state.urls.credit : null;
  }

  function trackUrlForIndex(idx) {
    if (!isPlaylist()) return state.urls && state.urls.track;
    const entry = state.playlist[idx];
    return entry && entry.url ? entry.url : null;
  }

  function $(id) {
    if (typeof document === 'undefined' || !document || !document.getElementById) return null;
    return document.getElementById(id);
  }

  function transportEl() { return $('hifi-transport'); }

  function setTransportVisible(on) {
    const el = transportEl();
    if (!el) return;
    el.hidden = !on;
    el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  function escText(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function safeHttpsHref(url) {
    const s = String(url == null ? '' : url).trim();
    if (!s) return null;
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:') return null;
      return u.toString();
    } catch (e) {
      return null;
    }
  }

  function renderCredit(credit) {
    const el = $('hifi-music-credit');
    if (!el) return;
    if (!credit) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    const parts = [];
    const title = credit.title ? escText(credit.title) : '';
    const artist = credit.artist ? escText(credit.artist) : '';
    const sourceHref = safeHttpsHref(credit.sourceUrl);
    const licenseHref = safeHttpsHref(credit.licenseUrl);
    const licenseName = credit.licenseName ? escText(credit.licenseName) : '';
    const changeNote = credit.changeNote ? escText(credit.changeNote) : '';

    if (title || artist) {
      let line = '';
      if (title && sourceHref) {
        line += '<a class="hifi-credit-link" href="' + escText(sourceHref) + '" target="_blank" rel="noopener noreferrer">' + title + '</a>';
      } else if (title) {
        line += '<span class="hifi-credit-title">' + title + '</span>';
      }
      if (title && artist) line += ' <span class="hifi-credit-by">by</span> ';
      if (artist) {
        if (sourceHref && !title) {
          line += '<a class="hifi-credit-link" href="' + escText(sourceHref) + '" target="_blank" rel="noopener noreferrer">' + artist + '</a>';
        } else {
          line += '<span class="hifi-credit-artist">' + artist + '</span>';
        }
      }
      parts.push('<span class="hifi-credit-work">' + line + '</span>');
    }
    if (credit.source && !sourceHref) {
      parts.push('<span class="hifi-credit-source">' + escText(credit.source) + '</span>');
    }
    if (licenseName || licenseHref) {
      if (licenseHref) {
        parts.push(
          '<a class="hifi-credit-link hifi-credit-license" href="' + escText(licenseHref) +
            '" target="_blank" rel="noopener noreferrer">' + (licenseName || 'License') + '</a>'
        );
      } else if (licenseName) {
        parts.push('<span class="hifi-credit-license">' + licenseName + '</span>');
      }
    }
    // change_note stays out of the one-line credit — details live in the tooltip.
    if (!parts.length) {
      el.hidden = true;
      el.innerHTML = '';
      el.removeAttribute('title');
      return;
    }
    el.innerHTML = parts.join('<span class="hifi-credit-sep" aria-hidden="true"> · </span>');
    // One-line credit: title · artist · source/license. Processing note in tooltip only.
    const tipParts = [
      credit.title,
      credit.artist ? ('by ' + credit.artist) : '',
      credit.source || '',
      credit.licenseName || credit.license_note || '',
      credit.changeNote || credit.change_note || ''
    ].filter(Boolean);
    if (tipParts.length) el.setAttribute('title', tipParts.join(' · '));
    else el.removeAttribute('title');
    el.hidden = false;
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
      else if (state.playing && state.introActive) status.textContent = 'Cue';
      else if (state.playing) status.textContent = 'Playing';
      else if (state.prefs.wantPlay) status.textContent = 'Ready';
      else status.textContent = 'Stopped';
    }
    const nextBtn = $('hifi-music-next');
    if (nextBtn) {
      const showNext = isPlaylist() && state.playlist.length > 1;
      nextBtn.hidden = !showNext;
      nextBtn.disabled = !state.available;
    }
    renderCredit(currentCredit());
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
      const list = man && Array.isArray(man.tracks) ? man.tracks.filter((t) => t && t.url && t.slug) : [];
      const hasSingle = !!(man && man.available && man.track);
      const hasPlaylist = list.length > 0;
      if (!man || !man.available || (!hasSingle && !hasPlaylist)) {
        if (!state.missingLogged) {
          state.missingLogged = true;
          console.info('[hifi-music] No track configured (set HIFI_MUSIC_PATH). Transport hidden.');
        }
        setTransportVisible(false);
        state.available = false;
        return false;
      }
      state.urls = man;
      state.playlist = hasPlaylist ? list : [];
      state.trackIndex = 0;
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
      // Pre-master sum bus → analyser (needle tap) and master (volume/mute) → speakers.
      // Needles see music before the volume slider; mute clears levels in the pump.
      state.preMaster = state.ctx.createGain();
      state.preMaster.gain.value = 1;
      state.master = state.ctx.createGain();
      state.master.gain.value = effectiveGain();
      state.analyser = state.ctx.createAnalyser();
      state.analyser.fftSize = 256;
      state.analyser.smoothingTimeConstant = 0.55;
      state.preMaster.connect(state.analyser); // leaf tap — not in the audible path
      state.preMaster.connect(state.master);
      state.master.connect(state.ctx.destination);
      state.trackGain = state.ctx.createGain();
      state.introGain = state.ctx.createGain();
      state.crackleGainNode = state.ctx.createGain();
      state.trackGain.connect(state.preMaster);
      state.introGain.connect(state.preMaster);
      state.crackleGainNode.connect(state.preMaster);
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

  async function loadTrackBuffer(idx) {
    const url = trackUrlForIndex(idx);
    if (!url) return null;
    const cacheKey = isPlaylist() ? (state.playlist[idx] && state.playlist[idx].slug) || String(idx) : 'single';
    if (state.trackBufCache[cacheKey]) return state.trackBufCache[cacheKey];
    const buf = await decodeUrl(url);
    if (buf) state.trackBufCache[cacheKey] = buf;
    return buf;
  }

  async function loadBuffers() {
    if (state.loadPromise) return state.loadPromise;
    state.loadPromise = (async () => {
      await ensureContext();
      const buf = await loadTrackBuffer(state.trackIndex);
      if (!buf) throw new Error('track decode failed');
      state.trackBuf = buf;
      if (state.urls.intro && !state.introBuf) {
        try { state.introBuf = await decodeUrl(state.urls.intro); } catch (e) { state.introBuf = null; }
      }
      if (state.urls.crackle && !state.crackleBuf) {
        try { state.crackleBuf = await decodeUrl(state.urls.crackle); } catch (e) { state.crackleBuf = null; }
      }
      // Warm the next playlist buffer in the background
      if (isPlaylist() && state.playlist.length > 1) {
        const next = (state.trackIndex + 1) % state.playlist.length;
        loadTrackBuffer(next).catch(() => {});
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

  function clearCrossfadeTimer() {
    if (state.crossfadeTimer) {
      clearTimeout(state.crossfadeTimer);
      state.crossfadeTimer = 0;
    }
  }

  function cancelScheduled(opts) {
    opts = opts || {};
    state.cancelledGen += 1;
    clearCrossfadeTimer();
    stopSource(state.trackSrc); state.trackSrc = null;
    stopSource(state.introSrc); state.introSrc = null;
    // Keep crackle running across playlist song changes unless hard stop.
    if (!opts.keepCrackle) {
      stopSource(state.crackleSrc); state.crackleSrc = null;
    }
    state.introActive = false;
    if (state.ctx) {
      const now = state.ctx.currentTime;
      const gains = opts.keepCrackle
        ? [state.trackGain, state.introGain]
        : [state.trackGain, state.introGain, state.crackleGainNode];
      gains.forEach((g) => {
        if (!g) return;
        try {
          g.gain.cancelScheduledValues(now);
          g.gain.setValueAtTime(0, now);
        } catch (e) {}
      });
    }
  }

  /** Crossfade timing from current track credit, with safe fallbacks. */
  function crossfadePlan(credit, bufferDuration) {
    const defaultXf = CONFIG.trackCrossfadeSec;
    const dur = (credit && credit.durationSeconds > 0)
      ? credit.durationSeconds
      : (bufferDuration > 0 ? bufferDuration : 0);
    let xfSec = (credit && credit.crossfadeSeconds > 0) ? credit.crossfadeSeconds : defaultXf;
    if (!Number.isFinite(xfSec) || xfSec <= 0) xfSec = defaultXf;
    let startAt = (credit && credit.crossfadeStartSeconds > 0) ? credit.crossfadeStartSeconds : null;
    if (startAt == null || !Number.isFinite(startAt)) {
      startAt = dur > xfSec ? dur - xfSec : Math.max(0, dur * 0.85);
    }
    // Clamp: must leave room to start next song before buffer ends
    if (dur > 0) {
      startAt = Math.min(startAt, Math.max(0, dur - 0.05));
      xfSec = Math.min(xfSec, Math.max(0.05, dur - startAt));
    }
    return { startAt: startAt, xfSec: xfSec, duration: dur };
  }

  function startAnalyserPump() {
    if (state.raf) return;
    const freq = new Uint8Array(state.analyser ? state.analyser.frequencyBinCount : 0);
    const bands = new Float32Array(CONFIG.bandHz.length);
    const loop = () => {
      state.raf = 0;
      const eng = state.hooks && state.hooks.getVuEngine && state.hooks.getVuEngine();
      if (!state.playing || !state.analyser) {
        if (eng && eng.clearAudioLevels) eng.clearAudioLevels();
        return;
      }
      // Mute → idle needle motion (analyser still hears pre-master audio)
      if (state.prefs.muted) {
        if (eng && eng.clearAudioLevels) eng.clearAudioLevels();
        state.raf = requestAnimationFrame(loop);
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

  function ensureCrackle(atTime, fadeInSec) {
    if (!state.crackleBuf || !state.crackleGainNode) return;
    if (state.crackleSrc) return; // already looping across songs
    state.crackleSrc = makeBufferSource(state.crackleBuf, true);
    state.crackleSrc.connect(state.crackleGainNode);
    const now = state.ctx.currentTime;
    const t0 = atTime != null ? atTime : now;
    const fade = fadeInSec != null ? fadeInSec : CONFIG.fadeInSec;
    state.crackleGainNode.gain.cancelScheduledValues(now);
    state.crackleGainNode.gain.setValueAtTime(0, now);
    state.crackleGainNode.gain.setValueAtTime(0, t0);
    state.crackleGainNode.gain.linearRampToValueAtTime(CONFIG.crackleGain, t0 + Math.max(0.05, fade));
    state.crackleSrc.start(t0);
  }

  function armPlaylistAdvance(myGen, trackStartedAt, plan) {
    if (!isPlaylist() || state.playlist.length < 1) return;
    clearCrossfadeTimer();
    const waitMs = Math.max(50, Math.round(plan.startAt * 1000));
    state.crossfadeTimer = setTimeout(() => {
      state.crossfadeTimer = 0;
      if (state.cancelledGen !== myGen || !state.playing) return;
      advancePlaylist({ crossfade: true, withIntro: false }).catch(() => {});
    }, waitMs);
    // Also handle natural end if timer missed (short test tones)
    if (state.trackSrc) {
      state.trackSrc.onended = () => {
        if (state.cancelledGen !== myGen || !state.playing) return;
        if (state.crossfadeTimer) return; // advance already armed/fired
        advancePlaylist({ crossfade: false, withIntro: false }).catch(() => {});
      };
    }
    void trackStartedAt;
  }

  function schedulePlayback(withIntro) {
    const ctx = state.ctx;
    const now = ctx.currentTime + 0.05;
    const vol = 1; // relative; master handles mute/volume
    const playlist = isPlaylist();

    cancelScheduled({ keepCrackle: playlist && !!state.crackleSrc && !withIntro });
    const myGen = state.cancelledGen;
    const stillValid = () => state.cancelledGen === myGen && state.playing;

    // Playlist: play each song once. Single-track: loop the one buffer.
    state.trackSrc = makeBufferSource(state.trackBuf, !playlist);
    state.trackSrc.connect(state.trackGain);

    const credit = currentCredit();
    const bufDur = state.trackBuf && state.trackBuf.duration ? state.trackBuf.duration : 0;
    const plan = crossfadePlan(credit, bufDur);
    let trackStart = now;

    if (withIntro && state.introBuf) {
      state.introActive = true;
      // Needle-drop only when music first starts — not between playlist songs.
      const dropAt = CONFIG.needleDropAtSec;
      const fadeIn = CONFIG.trackFadeInSec;
      trackStart = now + dropAt;

      state.introSrc = makeBufferSource(state.introBuf, false);
      state.introSrc.connect(state.introGain);
      state.introGain.gain.setValueAtTime(0, now);
      state.introGain.gain.linearRampToValueAtTime(vol, now + 0.08);
      state.introGain.gain.setValueAtTime(vol, trackStart);
      state.introGain.gain.linearRampToValueAtTime(0, trackStart + fadeIn);

      state.trackGain.gain.setValueAtTime(0, now);
      state.trackGain.gain.setValueAtTime(0, trackStart);
      state.trackGain.gain.linearRampToValueAtTime(vol, trackStart + fadeIn);

      state.introSrc.start(now);
      state.trackSrc.start(trackStart);
      state.introSrc.onended = () => {
        if (!stillValid()) return;
        state.introActive = false;
        syncTransportUi();
      };
      ensureCrackle(trackStart, fadeIn);
    } else {
      state.introActive = false;
      const fadeIn = CONFIG.fadeInSec;
      state.trackGain.gain.setValueAtTime(0, now);
      state.trackGain.gain.linearRampToValueAtTime(vol, now + fadeIn);
      state.trackSrc.start(now);
      ensureCrackle(now, fadeIn);
    }

    if (playlist) armPlaylistAdvance(myGen, trackStart, plan);

    applyMasterGain(0.05);
    startAnalyserPump();
    syncTransportUi();
  }

  async function advancePlaylist(opts) {
    opts = opts || {};
    if (!isPlaylist() || !state.playing) return;
    const next = (state.trackIndex + 1) % state.playlist.length;
    const xfSec = (opts.crossfade && currentCredit() && currentCredit().crossfadeSeconds > 0)
      ? currentCredit().crossfadeSeconds
      : CONFIG.trackCrossfadeSec;

    let nextBuf;
    try {
      nextBuf = await loadTrackBuffer(next);
    } catch (e) {
      nextBuf = null;
    }
    // Skip broken entries once around the list
    if (!nextBuf) {
      let probe = next;
      for (let i = 0; i < state.playlist.length - 1; i++) {
        probe = (probe + 1) % state.playlist.length;
        try {
          nextBuf = await loadTrackBuffer(probe);
        } catch (e) {
          nextBuf = null;
        }
        if (nextBuf) {
          state.trackIndex = probe;
          break;
        }
      }
      if (!nextBuf) return;
    } else {
      state.trackIndex = next;
    }
    state.trackBuf = nextBuf;
    state.loadPromise = null;

    if (!state.playing) return;
    const ctx = state.ctx;
    const now = ctx.currentTime + 0.02;
    const vol = 1;
    const myGen = state.cancelledGen;

    // Crossfade on a separate outgoing gain so the new track can fade in on trackGain.
    const oldSrc = state.trackSrc;
    state.trackSrc = null;
    if (opts.crossfade && oldSrc && state.master) {
      try { oldSrc.disconnect(); } catch (e) {}
      const outGain = ctx.createGain();
      outGain.gain.value = vol;
      try { oldSrc.connect(outGain); outGain.connect(state.master); } catch (e) {}
      try {
        outGain.gain.setValueAtTime(vol, now);
        outGain.gain.linearRampToValueAtTime(0, now + xfSec);
      } catch (e) {}
      setTimeout(() => {
        stopSource(oldSrc);
        try { outGain.disconnect(); } catch (e) {}
      }, Math.ceil(xfSec * 1000) + 40);
    } else {
      stopSource(oldSrc);
    }

    state.trackSrc = makeBufferSource(state.trackBuf, false);
    state.trackSrc.connect(state.trackGain);
    try {
      state.trackGain.gain.cancelScheduledValues(now);
      state.trackGain.gain.setValueAtTime(0, now);
      state.trackGain.gain.linearRampToValueAtTime(vol, now + (opts.crossfade ? xfSec : CONFIG.fadeInSec));
    } catch (e) {
      state.trackGain.gain.value = vol;
    }
    state.trackSrc.start(now);
    ensureCrackle(null, 0.05);

    const credit = currentCredit();
    const bufDur = state.trackBuf.duration || 0;
    const plan = crossfadePlan(credit, bufDur);
    armPlaylistAdvance(myGen, now, plan);
    // Preload following track
    const following = (state.trackIndex + 1) % state.playlist.length;
    loadTrackBuffer(following).catch(() => {});
    syncTransportUi();
  }

  async function nextTrack() {
    if (!isPlaylist() || state.playlist.length < 2) return;
    if (!state.playing) {
      state.trackIndex = (state.trackIndex + 1) % state.playlist.length;
      state.trackBuf = null;
      state.loadPromise = null;
      syncTransportUi();
      return;
    }
    clearCrossfadeTimer();
    await advancePlaylist({ crossfade: true, withIntro: false });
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
      state.loadPromise = null;
      await loadBuffers();
    } catch (e) {
      console.info('[hifi-music] Failed to load audio', e && e.message);
      setTransportVisible(false);
      return;
    }

    state.playing = true;
    // Needle drop only when starting music (not brief resume, not between songs).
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
    const nextBtn = $('hifi-music-next');
    const muteBtn = $('hifi-music-mute');
    const vol = $('hifi-music-volume');
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        if (state.playing) pause({});
        else play().catch(() => {});
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        nextTrack().catch(() => {});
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
    nextTrack,
    setMuted,
    setVolume,
    onSkin,
    ensureAvailable,
    _state: state,
    _schedulePlayback: schedulePlayback,
    _cancelScheduled: cancelScheduled,
    _crossfadePlan: crossfadePlan,
    _loadPrefs: loadPrefs,
    _savePrefs: savePrefs,
  };

  root.UniFiHifiMusic = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
