'use strict';

/**
 * File-based sync barriers for multi-process tests.
 * Wired only via createStore({ hooks: { pause } }) — never via env in production code.
 */
const fs = require('fs');
const path = require('path');

function sleep(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, Math.max(1, ms));
}

function makeHooks(barrierDir) {
  fs.mkdirSync(barrierDir, { recursive: true });
  return {
    pause(step, detail) {
      const jobId = (detail && detail.jobId) || 'job';
      const itemId = (detail && detail.itemId) || 'item';
      const id = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '') + '__' +
        String(itemId).replace(/[^a-zA-Z0-9_-]/g, '');
      const ready = path.join(barrierDir, step + '.' + id + '.' + process.pid + '.ready');
      const go = path.join(barrierDir, step + '.' + id + '.go');
      fs.writeFileSync(ready, JSON.stringify({ pid: process.pid, step: step, at: Date.now() }));
      if (fs.existsSync(go)) return;
      const deadline = Date.now() + 30000;
      while (!fs.existsSync(go)) {
        if (Date.now() > deadline) throw new Error('barrier timeout: ' + step);
        sleep(20);
      }
    },
  };
}

function waitReady(barrierDir, step, jobId, itemId, count, ms) {
  const id = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '') + '__' +
    String(itemId).replace(/[^a-zA-Z0-9_-]/g, '');
  const deadline = Date.now() + (ms || 15000);
  while (Date.now() < deadline) {
    let names = [];
    try { names = fs.readdirSync(barrierDir); } catch { names = []; }
    const ready = names.filter((n) => n.startsWith(step + '.' + id + '.') && n.endsWith('.ready'));
    if (ready.length >= count) return ready;
    sleep(20);
  }
  throw new Error('ready timeout: ' + step);
}

function release(barrierDir, step, jobId, itemId) {
  const id = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '') + '__' +
    String(itemId).replace(/[^a-zA-Z0-9_-]/g, '');
  fs.writeFileSync(path.join(barrierDir, step + '.' + id + '.go'), '1');
}

function releaseAll(barrierDir, steps, jobId, itemId) {
  steps.forEach((s) => release(barrierDir, s, jobId, itemId));
}

module.exports = { makeHooks, waitReady, release, releaseAll, sleep };
