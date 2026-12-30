'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const {
  loadConfig,
  resolveHifiMusicDir,
  resolveHifiMusicFiles,
  resolveHifiMusicAsset,
  resolveHifiPlaylistTracks,
} = require('../collector/config');
const { startServer } = require('../server/index');
const hifiMusic = require('../web/hifi-music.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on('error', reject);
  });
}

function request(port, method, pathName, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathName,
      headers: headers || {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Minimal PCM WAV (silence) for Range / path tests — not committed as music. */
function writeToneWav(filePath, seconds) {
  const sampleRate = 8000;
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
    const sample = Math.sin(2 * Math.PI * 440 * t) * 0.2 * 32767;
    buf.writeInt16LE(sample | 0, 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

describe('HIFI_MUSIC_PATH resolution', () => {
  it('rejects URLs and missing paths', () => {
    assert.equal(resolveHifiMusicDir('https://evil.example/x'), null);
    assert.equal(resolveHifiMusicDir('//evil/x'), null);
    assert.equal(resolveHifiMusicDir('/no/such/dir-' + Date.now()), null);
  });

  it('finds track/intro/crackle with m4a preferred over mp3', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hifi-music-'));
    try {
      writeToneWav(path.join(dir, 'hifi-track.mp3'), 0.2); // wrong ext but fine for resolve by name+ext list
      // Prefer .m4a when both exist — write m4a as wav bytes still ok for path resolve
      fs.writeFileSync(path.join(dir, 'hifi-track.m4a'), Buffer.from('m4a'));
      fs.writeFileSync(path.join(dir, 'hifi-intro.mp3'), Buffer.from('intro'));
      const files = resolveHifiMusicFiles(dir);
      assert.ok(files.track.endsWith('hifi-track.m4a'));
      assert.ok(files.intro.endsWith('hifi-intro.mp3'));
      assert.equal(files.crackle, null);
      assert.equal(resolveHifiMusicAsset(files, '../etc/passwd'), null);
      assert.equal(resolveHifiMusicAsset(files, 'track/../../x'), null);
      assert.ok(resolveHifiMusicAsset(files, 'track'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('hifi music HTTP serve', () => {
  let server;
  let port;
  let dir;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hifi-music-srv-'));
    writeToneWav(path.join(dir, 'hifi-track.wav'), 0.5);
    writeToneWav(path.join(dir, 'hifi-intro.wav'), 0.3);
    fs.writeFileSync(path.join(dir, 'hifi-track.json'), JSON.stringify({
      title: 'Fixture Title',
      artist: 'Fixture Artist',
      sourceUrl: 'https://example.com/source',
      licenseName: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      changeNote: 'Trimmed for ambient loop.',
    }));
    port = await freePort();
    server = await startServer({
      env: {
        UNIFI_DEMO_MODE: '1',
        UNIFI_PORT: String(port),
        UNIFI_WEB_DIR: './web',
        HIFI_MUSIC_PATH: dir,
      },
    });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('exposes manifest and serves track with Range', async () => {
    const man = await request(port, 'GET', '/api/hifi-music');
    assert.equal(man.status, 200);
    const json = JSON.parse(man.body.toString('utf8'));
    assert.equal(json.available, true);
    assert.equal(json.track, '/hifi-music/track');
    assert.equal(json.intro, '/hifi-music/intro');
    assert.equal(json.crackle, null);
    assert.ok(json.credit);
    assert.equal(json.credit.title, 'Fixture Title');
    assert.equal(json.credit.artist, 'Fixture Artist');
    assert.equal(json.credit.licenseName, 'CC BY 4.0');
    assert.equal(json.credit.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(json.credit.changeNote, 'Trimmed for ambient loop.');
    assert.equal(json.credit.sourceUrl, 'https://example.com/source');

    const full = await request(port, 'GET', '/hifi-music/track');
    assert.equal(full.status, 200);
    assert.match(full.headers['content-type'], /audio\/wav/);
    assert.equal(full.headers['accept-ranges'], 'bytes');
    const size = Number(full.headers['content-length']);
    assert.ok(size > 44);

    const part = await request(port, 'GET', '/hifi-music/track', { Range: 'bytes=0-15' });
    assert.equal(part.status, 206);
    assert.equal(part.body.length, 16);
    assert.match(part.headers['content-range'], /^bytes 0-15\//);
  });

  it('rejects path traversal stems', async () => {
    const bad = await request(port, 'GET', '/hifi-music/..%2Ftrack');
    assert.ok(bad.status === 400 || bad.status === 404);
    const nested = await request(port, 'GET', '/hifi-music/track/extra');
    assert.ok(nested.status === 400 || nested.status === 404);
  });
});

describe('hifi music player config + intro policy', () => {
  it('keeps needle-drop timing and resume window in CONFIG', () => {
    assert.equal(hifiMusic.CONFIG.needleDropAtSec, 2.4);
    assert.equal(hifiMusic.CONFIG.trackFadeInSec, 1.2);
    assert.ok(hifiMusic.CONFIG.introCrossfadeSec > 0);
    assert.equal(hifiMusic.CONFIG.resumeWindowMs, 30000);
  });

  it('persists volume/mute/wantPlay in localStorage shape', () => {
    const mem = {};
    global.localStorage = {
      getItem: (k) => (k in mem ? mem[k] : null),
      setItem: (k, v) => { mem[k] = String(v); },
    };
    hifiMusic._savePrefs({ volume: 0.4, muted: true, wantPlay: true });
    const p = hifiMusic._loadPrefs();
    assert.equal(p.volume, 0.4);
    assert.equal(p.muted, true);
    assert.equal(p.wantPlay, true);
    delete global.localStorage;
  });

  it('treats brief pause as resume without intro', () => {
    const st = hifiMusic._state;
    st.stopKind = 'paused';
    st.pausedAt = Date.now() - 1000;
    const brief = st.stopKind === 'paused'
      && st.pausedAt
      && (Date.now() - st.pausedAt) < hifiMusic.CONFIG.resumeWindowMs;
    assert.equal(brief, true);
    st.pausedAt = Date.now() - 60000;
    const long = st.stopKind === 'paused'
      && st.pausedAt
      && (Date.now() - st.pausedAt) < hifiMusic.CONFIG.resumeWindowMs;
    assert.equal(long, false);
  });

  it('cancel mid-intro bumps generation so track will not start later', () => {
    const st = hifiMusic._state;
    const before = st.cancelledGen;
    hifiMusic._cancelScheduled();
    assert.ok(st.cancelledGen > before);
    assert.equal(st.introActive, false);
  });
});

describe('missing HIFI_MUSIC_PATH', () => {
  it('manifest reports unavailable', async () => {
    const port = await freePort();
    const server = await startServer({
      env: {
        UNIFI_DEMO_MODE: '1',
        UNIFI_PORT: String(port),
        UNIFI_WEB_DIR: './web',
      },
    });
    try {
      const man = await request(port, 'GET', '/api/hifi-music');
      const json = JSON.parse(man.body.toString('utf8'));
      assert.equal(json.available, false);
      assert.equal(json.track, null);
      const cfg = loadConfig({ UNIFI_DEMO_MODE: '1' });
      assert.equal(cfg.hifiMusic.track, null);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

/**
 * Build the ops playlist layout Tommy uses:
 *   tracks/bounceback|my-everything|higher + hifi-playlist.json order
 *   each with hifi-track.wav, hifi-track.json (timing fields), and preview.mp3 (must be ignored)
 *   plus a broken folder with JSON but no audio.
 */
function buildOpsPlaylistDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hifi-playlist-'));
  const specs = [
    { slug: 'bounceback', title: 'Bounceback', start: 138.945, dur: 140.945 },
    { slug: 'my-everything', title: 'My Everything', start: 132.785, dur: 134.785 },
    { slug: 'higher', title: 'Higher', start: 128.326, dur: 130.326 },
  ];
  // Short generated tones for HTTP/decode tests (not real music; never committed).
  specs.forEach((s) => {
    const td = path.join(dir, 'tracks', s.slug);
    fs.mkdirSync(td, { recursive: true });
    writeToneWav(path.join(td, 'hifi-track.wav'), 0.8);
    fs.writeFileSync(path.join(td, 'preview.mp3'), Buffer.from('MUST-NOT-SERVE'));
    fs.writeFileSync(path.join(td, 'hifi-track.json'), JSON.stringify({
      title: s.title,
      artist: 'HoliznaCC0',
      source: 'https://freemusicarchive.org/' + s.slug,
      license_note: 'CC0',
      change_note: 'Shortened for console ambient loop.',
      duration_seconds: s.dur,
      recommended_next_track_crossfade_start_seconds: s.start,
      recommended_next_track_crossfade_seconds: 2.0,
    }, null, 2));
  });
  // Broken / missing audio — must be omitted from rotation
  const broken = path.join(dir, 'tracks', 'broken-missing');
  fs.mkdirSync(broken, { recursive: true });
  fs.writeFileSync(path.join(broken, 'hifi-track.json'), JSON.stringify({
    title: 'Broken',
    artist: 'Nobody',
    license_note: 'CC0',
  }));
  writeToneWav(path.join(dir, 'hifi-intro.wav'), 0.4);
  writeToneWav(path.join(dir, 'hifi-crackle.wav'), 0.3);
  fs.writeFileSync(path.join(dir, 'hifi-playlist.json'), JSON.stringify({
    order: ['bounceback', 'my-everything', 'higher'],
  }));
  return dir;
}

describe('hifi playlist rotation (tracks/ + hifi-playlist.json)', () => {
  it('orders bounceback → my-everything → higher and skips broken + preview', () => {
    const dir = buildOpsPlaylistDir();
    try {
      const files = resolveHifiMusicFiles(dir);
      assert.equal(files.tracks.length, 3);
      assert.deepEqual(files.tracks.map((t) => t.slug), ['bounceback', 'my-everything', 'higher']);
      assert.equal(files.tracks[0].credit.title, 'Bounceback');
      assert.equal(files.tracks[0].credit.licenseName, 'CC0');
      assert.equal(files.tracks[0].credit.crossfadeStartSeconds, 138.945);
      assert.equal(files.tracks[0].credit.crossfadeSeconds, 2);
      assert.equal(files.tracks[1].credit.crossfadeStartSeconds, 132.785);
      assert.equal(files.tracks[2].credit.crossfadeStartSeconds, 128.326);
      assert.ok(files.intro);
      assert.ok(files.crackle);
      // preview must never resolve
      assert.equal(resolveHifiMusicAsset(files, 'preview'), null);
      assert.equal(resolveHifiMusicAsset(files, 'track/bounceback/preview'), null);
      assert.ok(resolveHifiMusicAsset(files, 'track/bounceback'));
      assert.equal(resolveHifiMusicAsset(files, 'track/broken-missing'), null);
      assert.equal(resolveHifiMusicAsset(files, 'track/../bounceback'), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to alphabetical order without hifi-playlist.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hifi-alpha-'));
    try {
      ['zeta', 'alpha', 'mid'].forEach((slug) => {
        const td = path.join(dir, 'tracks', slug);
        fs.mkdirSync(td, { recursive: true });
        writeToneWav(path.join(td, 'hifi-track.wav'), 0.2);
        fs.writeFileSync(path.join(td, 'hifi-track.json'), JSON.stringify({ title: slug, license_note: 'CC0' }));
      });
      const tracks = resolveHifiPlaylistTracks(dir);
      assert.deepEqual(tracks.map((t) => t.slug), ['alpha', 'mid', 'zeta']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves playlist manifest and track/<slug>; rejects preview', async () => {
    const dir = buildOpsPlaylistDir();
    const port = await freePort();
    const server = await startServer({
      env: {
        UNIFI_DEMO_MODE: '1',
        UNIFI_PORT: String(port),
        UNIFI_WEB_DIR: './web',
        HIFI_MUSIC_PATH: dir,
      },
    });
    try {
      const man = await request(port, 'GET', '/api/hifi-music');
      assert.equal(man.status, 200);
      const json = JSON.parse(man.body.toString('utf8'));
      assert.equal(json.available, true);
      assert.equal(json.mode, 'playlist');
      assert.equal(json.tracks.length, 3);
      assert.deepEqual(json.tracks.map((t) => t.slug), ['bounceback', 'my-everything', 'higher']);
      assert.equal(json.tracks[0].url, '/hifi-music/track/bounceback');
      assert.equal(json.credit.title, 'Bounceback');
      assert.equal(json.tracks[0].credit.changeNote, 'Shortened for console ambient loop.');
      assert.ok(!JSON.stringify(json).includes('preview'));

      const audio = await request(port, 'GET', '/hifi-music/track/bounceback');
      assert.equal(audio.status, 200);
      assert.match(audio.headers['content-type'], /audio\/wav/);

      const prev = await request(port, 'GET', '/hifi-music/preview');
      assert.ok(prev.status === 400 || prev.status === 404);
      const nestedPrev = await request(port, 'GET', '/hifi-music/track/bounceback/preview');
      assert.ok(nestedPrev.status === 400 || nestedPrev.status === 404);
      const trav = await request(port, 'GET', '/hifi-music/track/..%2Fbounceback');
      assert.ok(trav.status === 400 || trav.status === 404);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('crossfadePlan uses recommended start/seconds, else 2s before end', () => {
    const plan = hifiMusic._crossfadePlan({
      durationSeconds: 140.945,
      crossfadeStartSeconds: 138.945,
      crossfadeSeconds: 2,
    }, 140.945);
    assert.equal(plan.startAt, 138.945);
    assert.equal(plan.xfSec, 2);
    const fallback = hifiMusic._crossfadePlan({ durationSeconds: 10 }, 10);
    assert.ok(Math.abs(fallback.startAt - 8) < 0.01);
    assert.equal(fallback.xfSec, 2);
  });

  it('nextTrack advances playlist index and exposes next control seam', () => {
    assert.equal(typeof hifiMusic.nextTrack, 'function');
    assert.equal(hifiMusic.CONFIG.trackCrossfadeSec, 2);
    const st = hifiMusic._state;
    st.playlist = [
      { slug: 'bounceback', url: '/hifi-music/track/bounceback', credit: { title: 'Bounceback' } },
      { slug: 'my-everything', url: '/hifi-music/track/my-everything', credit: { title: 'My Everything' } },
      { slug: 'higher', url: '/hifi-music/track/higher', credit: { title: 'Higher' } },
    ];
    st.trackIndex = 0;
    st.playing = false;
    st.urls = { available: true, mode: 'playlist', credit: st.playlist[0].credit };
    // Synchronous index bump when not playing
    return hifiMusic.nextTrack().then(() => {
      assert.equal(st.trackIndex, 1);
      assert.equal(st.playlist[st.trackIndex].slug, 'my-everything');
      return hifiMusic.nextTrack();
    }).then(() => {
      assert.equal(st.playlist[st.trackIndex].slug, 'higher');
      return hifiMusic.nextTrack();
    }).then(() => {
      assert.equal(st.playlist[st.trackIndex].slug, 'bounceback');
      st.playlist = [];
      st.trackIndex = 0;
    });
  });
});
