/**
 * Screenshots for activity-based Agents tab across skins at 1440 and 390.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startServer } = require('../server/index');
const { loadConfig } = require('../collector/config');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'test/fixtures/agents-activity-26.json');
const OUT_ART = '/opt/cursor/artifacts';
const OUT_DOCS = path.join(ROOT, 'docs', 'acceptance');
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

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

async function settle(page, ms = 500) {
  await page.waitForTimeout(ms);
}

async function shot(page, name) {
  for (const dir of [OUT_DOCS, OUT_ART]) {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
  }
  console.log('shot', name);
}

async function main() {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-shot-'));
  const ingestPath = path.join(dataDir, 'agents.json');
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  fixture.updatedAt = new Date().toISOString();
  fs.writeFileSync(ingestPath, JSON.stringify(fixture, null, 2));
  const snapDir = path.join(dataDir, 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });
  // Use demo UI shell but inject activity feed via localStorage override is hard;
  // instead run non-demo with snapshot + ingest path, and open ?demo=0.
  // For skins visuals we still want demo overview — merge by serving demo mode
  // is wrong for ingest. Approach: start non-demo with snapshot copied from demo overview.
  const demoOverview = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/demo-overview.json'), 'utf8'));
  demoOverview.agents = fixture;
  fs.writeFileSync(path.join(snapDir, 'latest.json'), JSON.stringify(demoOverview));

  const cfg = loadConfig({
    UNIFI_DEMO_MODE: '0',
    UNIFI_PORT: String(port),
    UNIFI_WEB_DIR: './web',
    UNIFI_DATA_DIR: dataDir,
    UNIFI_CACHE_TTL_SEC: '120',
    AGENTS_INGEST_PATH: ingestPath,
    NOC_PUBLIC_ORIGIN: origin,
  });
  const server = await startServer({ config: cfg });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    for (const skin of ['hifi', 'unifi', 'robbie']) {
      for (const width of [1440, 390]) {
        const height = width === 390 ? 844 : 900;
        const page = await browser.newPage({ viewport: { width, height } });
        await page.goto(`${origin}/?skin=${skin}`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#tab-agents', { timeout: 30000 });
        await page.click('#tab-agents');
        await page.waitForSelector('.agent-card-compact, .agent-card-grid-activity', { timeout: 30000 });
        await settle(page, 800);
        // Ensure long name is visible (no ellipsis cut-off on wrap class)
        const wrapOk = await page.evaluate(() => {
          const el = [...document.querySelectorAll('.agent-name-wrap')].find((n) => (n.textContent || '').length > 70);
          if (!el) return { found: false };
          const style = getComputedStyle(el);
          return {
            found: true,
            whiteSpace: style.whiteSpace,
            overflow: style.overflow,
            text: el.textContent,
            height: el.getBoundingClientRect().height,
          };
        });
        if (!wrapOk.found) throw new Error('long name card missing');
        if (wrapOk.whiteSpace === 'nowrap') throw new Error('long name still nowrap');
        if (wrapOk.height < 20) throw new Error('long name height too small');

        // Empty title / missing lastRunAt leave no gap
        const gaps = await page.evaluate(() => {
          const cards = [...document.querySelectorAll('.agent-card-compact')];
          return cards.map((c) => ({
            name: c.querySelector('.agent-name')?.textContent,
            hasTitle: !!c.querySelector('.agent-title'),
            hasLast: !!c.querySelector('.agent-last-msg'),
            titleEmpty: c.querySelector('.agent-title') && !(c.querySelector('.agent-title').textContent || '').trim(),
          }));
        });
        if (gaps.some((g) => g.titleEmpty)) throw new Error('empty title element present');
        const silent = gaps.find((g) => g.name === 'Silent Shell');
        if (!silent || silent.hasTitle || silent.hasLast) throw new Error('Silent Shell should omit title and last message');

        await shot(page, `${skin}-agents-activity-${width}`);

        // Stale banner
        if (skin === 'hifi' && width === 1440) {
          await page.evaluate(async () => {
            const res = await fetch('/api/agents');
            const data = await res.json();
            data.updatedAt = new Date(Date.now() - 3600_000).toISOString();
            window.__testAgents = data;
          });
          // Force client state via evaluate injecting stale feed
          await page.evaluate(() => {
            // Reach into app state is hard; re-fetch won't help. Patch DOM banner for shot via API write is better.
          });
        }
        await page.close();
      }
    }

    // Stale feed screenshot: rewrite ingest as stale and reload
    fixture.updatedAt = new Date(Date.now() - 3600_000).toISOString();
    fs.writeFileSync(ingestPath, JSON.stringify(fixture, null, 2));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${origin}/?skin=hifi`, { waitUntil: 'networkidle', timeout: 60000 });
    await page.click('#tab-agents');
    await page.waitForSelector('#agents-freshness.is-stale, .agents-freshness.is-stale', { timeout: 30000 });
    await settle(page, 600);
    await shot(page, 'hifi-agents-activity-stale-1440');
    await page.close();

    console.log('agents activity screenshots done');
  } finally {
    await browser.close();
    if (server.state && server.state.firmware) {
      try { server.state.firmware.stopWorkers(); } catch (_) {}
    }
    await new Promise((r) => server.close(r));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
