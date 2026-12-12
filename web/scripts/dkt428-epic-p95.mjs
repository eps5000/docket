#!/usr/bin/env node
/** Read-only, cold epic-page timing on a production-sized Docket copy. */
import { chromium } from '@playwright/test';

const [base, item, sampleArg = '20'] = process.argv.slice(2);
if (!base || !item || !/^https?:\/\/127\.0\.0\.1:\d+$/.test(base)) {
  throw new Error(
    'Usage: node web/scripts/dkt428-epic-p95.mjs http://127.0.0.1:PORT EPIC-ID [samples]',
  );
}
const samples = Number(sampleArg);
if (!Number.isInteger(samples) || samples < 5 || samples > 50) throw new Error('Use 5-50 samples');
const bootstrap = await fetch(`${base}/api/bootstrap`).then((response) => response.json());
const browser = await chromium.launch();
const timings = [];
try {
  for (let i = 0; i < samples; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${base}/items/${encodeURIComponent(item)}?tab=map`);
    await page.waitForFunction((id) => {
      const root = globalThis.document.querySelector(`[data-item-page="${id}"]`);
      return !!root?.querySelector('h1:not(.sr)')?.textContent?.trim();
    }, item);
    timings.push(await page.evaluate(() => performance.now()));
    await context.close();
  }
} finally {
  await browser.close();
}
const sorted = [...timings].sort((a, b) => a - b);
console.log(
  JSON.stringify({
    version: bootstrap.server_version,
    bundle: bootstrap.web_bundle_id,
    item,
    samples,
    p95_ms: Math.round(sorted[Math.ceil(samples * 0.95) - 1]),
    median_ms: Math.round(sorted[Math.floor(samples / 2)]),
    readings_ms: timings.map(Math.round),
  }),
);
