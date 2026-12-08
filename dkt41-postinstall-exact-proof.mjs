import assert from 'node:assert/strict';
import { chromium } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/web/node_modules/@playwright/test/index.mjs';

const base = 'http://127.0.0.1:7420';
const work = await fetch(`${base}/api/work`).then((response) => response.json());
const item = work.items.find((row) => row.id === 'DKT-41');
assert.equal(item?.github?.repo, 'eps5000/docket');
assert.equal(item?.github?.number, 258);
assert.equal(item?.github?.stale, false);
const runs = item.github.workflow_runs;
assert.equal(runs.find((run) => run.phase === 'pr_head')?.run_id, 46139426184);
assert.equal(runs.find((run) => run.phase === 'pr_head')?.head_sha,
  '6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7');
assert.equal(runs.find((run) => run.phase === 'main')?.run_id, 46140914668);
assert.equal(runs.find((run) => run.phase === 'main')?.head_sha,
  '148ea904d094883bc9fd6fd42c17bfcc7a923dfe');
assert.equal(runs.some((run) => run.phase === 'combined'), false);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(`${base}/work?scope=DKT&epic=DKT-1&layout=list`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-layout="list"]').waitFor();
  const ci = page.locator('[aria-label="GitHub CI for DKT-41"]').first();
  const links = await ci.locator('a').evaluateAll((anchors) => anchors.map((a) => ({
    text: a.textContent?.trim(), href: a.href, target: a.target, rel: a.rel,
  })));
  for (const runId of [46139426184, 46140914668]) {
    const link = links.find((a) => a.href === `https://github.com/eps5000/docket/actions/runs/${runId}/attempts/1`);
    assert.ok(link, `missing exact run ${runId}`);
    assert.equal(link.target, '_blank');
    assert.match(link.rel, /noopener/);
    assert.match(link.rel, /noreferrer/);
  }
  const ciText = (await ci.innerText()).replace(/\s+/g, ' ').trim();
  assert.match(ciText, /Combined.*Unknown/i);
  assert.equal(await page.locator('a a').count(), 0);
  const epic = page.locator('section[data-card="epics"] a[href="/items/DKT-1"]').first();
  const epicText = (await epic.innerText()).replace(/\s+/g, ' ').trim();
  await epic.focus();
  assert.equal(await epic.evaluate((a) => document.activeElement === a), true);
  await page.keyboard.press('Enter');
  await page.waitForURL('**/items/DKT-1');
  console.log(JSON.stringify({ github: item.github, ci_text: ciText, links, epic_text: epicText,
    epic_keyboard_opened: new URL(page.url()).pathname === '/items/DKT-1' }));
} finally { await browser.close(); }
