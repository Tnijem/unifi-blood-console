/**
 * axe-core accessibility scan against the demo console.
 * Requires demo server on UNIFI_A11Y_BASE (default http://127.0.0.1:8787).
 * Fails on serious or critical violations.
 */
import { createRequire } from 'module';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.UNIFI_A11Y_BASE || 'http://127.0.0.1:8787';
const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

const VIEWS = [
  { name: 'devices', click: '#tab-devices' },
  { name: 'agents', click: '#tab-agents' },
  { name: 'activity', click: '#tab-activity' },
];

async function runAxe(page) {
  await page.evaluate(axeSource);
  return page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const results = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    });
    return {
      violations: results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.length,
      })),
    };
  });
}

function badViolations(violations) {
  return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const report = [];
  try {
    for (const skin of ['hifi', 'unifi', 'robbie']) {
      for (const view of VIEWS) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        await page.goto(`${BASE}/?skin=${skin}&demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForSelector('#gauge-grid .gauge-card, #topology-map, #agents-list, #activity-timeline', { timeout: 30000 }).catch(() => {});
        await page.click(view.click);
        await page.waitForTimeout(600);
        if (view.name === 'devices') {
          // Open and close a modal once to exercise dialog markup.
          const gauge = await page.$('#gauge-grid .gauge-card, #gauge-grid button, .gauge-tile');
          if (gauge) {
            await gauge.click();
            await page.waitForSelector('#drilldown-modal:not([hidden])', { timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(400);
            const modalResult = await runAxe(page);
            report.push({ skin, view: view.name + '+modal', violations: modalResult.violations });
            await page.keyboard.press('Escape');
            await page.waitForTimeout(200);
          }
        }
        const result = await runAxe(page);
        report.push({ skin, view: view.name, violations: result.violations });
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  const outDir = path.join(ROOT, 'docs', 'acceptance');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'a11y-report.json'), JSON.stringify(report, null, 2));

  const failures = [];
  for (const row of report) {
    const bad = badViolations(row.violations);
    if (bad.length) {
      failures.push({ skin: row.skin, view: row.view, bad });
    }
  }

  if (failures.length) {
    console.error('axe serious/critical violations:');
    console.error(JSON.stringify(failures, null, 2));
    process.exit(1);
  }

  console.log('a11y ok — 0 serious/critical across', report.length, 'scans');
  const minor = report.flatMap((r) => r.violations.filter((v) => v.impact !== 'serious' && v.impact !== 'critical'));
  if (minor.length) {
    console.log('non-blocking findings:', minor.length);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
