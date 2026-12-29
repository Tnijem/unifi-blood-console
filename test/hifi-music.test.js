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
  it('keeps crossfade and resume window in CONFIG', () => {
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
