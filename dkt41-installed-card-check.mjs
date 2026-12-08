import { chromium } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/web/node_modules/@playwright/test/index.mjs';

const base = 'http://127.0.0.1:7420';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(`${base}/work?scope=DKT&epic=DKT-1&layout=list`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-layout="list"]').waitFor();
  const epic = page.locator('section[data-card="epics"] a[href="/items/DKT-1"]').first();
  const ci = page.locator('[aria-label="GitHub CI for DKT-41"]').first();
  const row = page.locator('[data-layout="list"] tr').filter({ has: page.locator('a[href="/items/DKT-41"]') }).first();
  const result = {
    epic_card: (await epic.innerText()).replace(/\s+/g, ' ').trim(),
    work_row: (await row.innerText()).replace(/\s+/g, ' ').trim(),
    ci_labels: (await ci.innerText()).replace(/\s+/g, ' ').trim(),
    ci_links: await ci.locator('a').evaluateAll(as => as.map(a => ({ label: a.textContent?.trim(), href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') }))),
    nested_anchors: await page.locator('a a').count(),
  };
  await epic.focus();
  result.epic_keyboard_focus = await epic.evaluate(a => document.activeElement === a);
  await page.keyboard.press('Enter');
  await page.waitForURL('**/items/DKT-1');
  await page.locator('[data-item-page="DKT-1"] h1:not(.sr)').waitFor();
  result.epic_enter_opened = new URL(page.url()).pathname === '/items/DKT-1';
  result.epic_item_agent = (await page.locator('[data-agent-bar]').first().innerText()).replace(/\s+/g, ' ').trim().slice(0, 300);
  await page.goto(`${base}/items/DKT-38`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-item-page="DKT-38"] h1:not(.sr)').waitFor();
  result.done_item_header = (await page.locator('[data-item-page="DKT-38"] .tk-head').first().innerText()).replace(/\s+/g, ' ').trim().slice(0, 350);
  result.done_item_agent_bar_count = await page.locator('[data-item-page="DKT-38"] [data-agent-bar]').count();
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
