#!/usr/bin/env node
/** Read-only, cold epic-page timing on a production-sized Docket copy. */
import { chromium } from '@playwright/test';

const [base, item, sampleArg = '20', apiBase = base] = process.argv.slice(2);
if (!base || !item || !/^https?:\/\/127\.0\.0\.1:\d+$/.test(base)) {
  throw new Error(
    'Usage: node web/scripts/dkt428-epic-p95.mjs http://127.0.0.1:PORT EPIC-ID [samples] [http://127.0.0.1:API-PORT]',
  );
}
if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(apiBase)) throw new Error('Use a local API origin');
const samples = Number(sampleArg);
if (!Number.isInteger(samples) || samples < 5 || samples > 50) throw new Error('Use 5-50 samples');
const bootstrap = await fetch(`${apiBase}/api/bootstrap`).then((response) => response.json());
const browser = await chromium.launch();
const timings = [];
try {
  for (let i = 0; i < samples; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (apiBase !== base) {
      await context.route(`${base}/api/**`, async (route) => {
        if (route.request().method() !== 'GET') throw new Error('Benchmark is read only');
        if (new URL(route.request().url()).pathname === '/api/stream') {
          return route.fulfill({ status: 204 });
        }
        const target = new URL(route.request().url());
        try {
          const remote = await route.fetch({
            url: `${apiBase}${target.pathname}${target.search}`,
            timeout: 10000,
          });
          return route.fulfill({ response: remote });
        } catch {
          // Shared dev can restart during a sample; omit sensitive request details.
          return route.abort();
        }
      });
    }
    const page = await context.newPage();
    await page.goto(`${base}/items/${encodeURIComponent(item)}?tab=map`);
    await page.waitForFunction((id) => {
      const root = globalThis.document.querySelector(`[data-item-page="${id}"]`);
      return !!root?.querySelector('h1:not(.sr)')?.textContent?.trim();
    }, item);
    timings.push(await page.evaluate(() => performance.now()));
    if (apiBase !== base) await context.unrouteAll({ behavior: 'ignoreErrors' });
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
    api_origin: apiBase,
    item,
    samples,
    p95_ms: Math.round(sorted[Math.ceil(samples * 0.95) - 1]),
    median_ms: Math.round(sorted[Math.floor(samples / 2)]),
    readings_ms: timings.map(Math.round),
  }),
);
