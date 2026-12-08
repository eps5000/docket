import { chromium } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/web/node_modules/@playwright/test/index.mjs';

const browser = await chromium.launch({ headless: true });
const base = 'http://127.0.0.1:7420';
try {
  const page = await browser.newPage();
  for (const path of ['/work?scope=DKT&epic=DKT-1&layout=list', '/items/DKT-1', '/items/DKT-38', '/items/DKT-41']) {
    await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('main').waitFor({ timeout: 15000 });
    if (path.startsWith('/work')) await page.locator('[data-layout="list"]').waitFor({ timeout: 15000 });
    else await page.locator('[data-item-page] h1:not(.sr)').waitFor({ timeout: 15000 });
    const result = await page.evaluate(() => {
      const main = document.querySelector('main');
      const text = main?.innerText ?? '';
      const anchors = [...(main?.querySelectorAll('a') ?? [])].filter(a => /DKT-(1|38|41)|PR #249|PR checks|PR run|Combined|Main|GitHub/i.test(a.textContent ?? '')).slice(0, 30).map(a => ({ text: a.textContent?.trim().slice(0, 100), href: a.getAttribute('href'), target: a.getAttribute('target') }));
      const dkt1 = [...(main?.querySelectorAll('[data-card="epics"] a') ?? [])].find(a => a.textContent?.includes('DKT-1'));
      const rows = [...(main?.querySelectorAll('[data-layout="list"] tr') ?? [])].filter(r => /DKT-(1|38|41|40)/.test(r.textContent ?? '')).map(r => r.textContent?.replace(/\s+/g, ' ').trim().slice(0, 450));
      return { title: document.title, heading: main?.querySelector('h1:not(.sr)')?.textContent, epic: dkt1?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 500), rows, anchors, excerpt: text.replace(/\s+/g, ' ').slice(0, 1800) };
    });
    console.log(JSON.stringify({ path, ...result }));
  }
} finally {
  await browser.close();
}
