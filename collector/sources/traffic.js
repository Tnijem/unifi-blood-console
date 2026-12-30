'use strict';

const fs = require('fs');
const path = require('path');

const MAX_SAMPLES = 60;

function readHistory(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object') return raw;
  } catch {
    /* missing or invalid history starts empty */
  }
  return { samples: {} };
}

function writeHistory(file, history) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(history, null, 2));
}

function pickCounter(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

function siteWanCounters(site) {
  const stats = (site && site.statistics) || {};
  const wans = stats.wans || {};
  const wan = wans.WAN || wans.wan || Object.values(wans)[0] || {};
  const tx = pickCounter(wan, ['txBytes', 'tx_bytes', 'bytesTx', 'wanTxBytes', 'tx'])
    ?? pickCounter(stats, ['txBytes', 'wanTxBytes', 'bytesTx']);
  const rx = pickCounter(wan, ['rxBytes', 'rx_bytes', 'bytesRx', 'wanRxBytes', 'rx'])
    ?? pickCounter(stats, ['rxBytes', 'wanRxBytes', 'bytesRx']);
  return { tx, rx };
}

function rateFromDelta(prev, next, dtSec) {
  if (prev === null || next === null || prev === undefined || next === undefined) return null;
  if (!dtSec || dtSec <= 0) return null;
  const delta = next - prev;
  if (delta < 0) return null;
  return delta / dtSec;
}

function pushSample(bucket, sample) {
  bucket.push(sample);
  while (bucket.length > MAX_SAMPLES) bucket.shift();
}

function seriesFromSamples(samples) {
  const series = [];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const dt = (cur.t - prev.t) / 1000;
    const tx = rateFromDelta(prev.tx, cur.tx, dt);
    const rx = rateFromDelta(prev.rx, cur.rx, dt);
    series.push({
      t: cur.t,
      tx: tx === null ? 0 : tx,
      rx: rx === null ? 0 : rx,
    });
  }
  return series;
}

function updateTraffic({ sites, tailnet, historyPath, nowMs }) {
  const now = nowMs || Date.now();
  const history = readHistory(historyPath);
  if (!history.samples) history.samples = {};

  const siteRows = [];
  const siteList = (sites && sites.data) || [];
  for (const site of siteList) {
    const id = site.siteId || site.hostId || site.id;
    const name = (site.meta && (site.meta.desc || site.meta.name)) || site.hostId || id;
    const counters = siteWanCounters(site);
    const key = 'site:' + id;
    if (!history.samples[key]) history.samples[key] = [];
    if (counters.tx !== null || counters.rx !== null) {
      pushSample(history.samples[key], { t: now, tx: counters.tx, rx: counters.rx });
    }
    const samples = history.samples[key];
    const series = seriesFromSamples(samples);
    const last = series[series.length - 1];
    const available = counters.tx !== null || counters.rx !== null;
    siteRows.push({
      id,
      name,
      sentTotal: counters.tx,
      recvTotal: counters.rx,
      series,
      bytesPerSecTx: last ? last.tx : null,
      bytesPerSecRx: last ? last.rx : null,
      available,
      reason: available ? undefined : 'WAN byte counters not present in Site Manager statistics',
    });
  }

  const deviceRows = [];
  const peers = (tailnet && tailnet.devices) || [];
  for (const peer of peers) {
    const key = 'peer:' + peer.id;
    if (!history.samples[key]) history.samples[key] = [];
    const tx = typeof peer.txBytes === 'number' ? peer.txBytes : null;
    const rx = typeof peer.rxBytes === 'number' ? peer.rxBytes : null;
    if (tx !== null || rx !== null) {
      pushSample(history.samples[key], { t: now, tx, rx });
    }
    const samples = history.samples[key];
    const series = seriesFromSamples(samples);
    const last = series[series.length - 1];
    const available = tx !== null || rx !== null;
    deviceRows.push({
      id: peer.id,
      name: peer.name,
      sentTotal: tx,
      recvTotal: rx,
      series,
      bytesPerSecTx: last ? last.tx : null,
      bytesPerSecRx: last ? last.rx : null,
      available,
      reason: available ? undefined : 'Tailnet tx/rx byte counters not present for this peer',
    });
  }

  writeHistory(historyPath, history);

  return {
    updatedAt: new Date(now).toISOString(),
    sites: siteRows,
    devices: deviceRows,
  };
}

function trafficFromFixtures(fixtureTraffic) {
  return fixtureTraffic || { sites: [], devices: [], updatedAt: new Date().toISOString() };
}

module.exports = {
  updateTraffic,
  trafficFromFixtures,
  siteWanCounters,
  readHistory,
  MAX_SAMPLES,
};
