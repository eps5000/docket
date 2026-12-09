/**
 * Project decisions get their own page; tickets show their own, end to end
 * (owner decision 38; tasks.md T195; spec US5 scenario 6; FR-173–FR-176;
 * UI_SPEC §6.1, §6.3.5, §6.3.7):
 *
 * - a ticket (RCP-12) and an epic (RCP-1) list only their own scopes'
 *   decisions, with "N project decisions also apply · View" counting the
 *   active project ones, and *View* opens the project Decisions page;
 * - recorded decisions of any scope, including older grouped records, make no
 *   Needs you card or count; the page retains its actions;
 * - the project page: *Needs your review*, *Confirm*, *Supersede*,
 *   *Withdraw…* with Undo, *+ Record a decision*, and no sideways scroll at
 *   1024 px;
 * - the agent's `get_context` still lists every project decision.
 *
 * axe is clean in both themes on the sections and the page.
 */
import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';
import { CONTAINER } from './fixtures/container';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();
test.describe.configure({ mode: 'serial' });

/** Run SQL updates in the container's database (fixture: records from before decision 38). */
function sql(statements: [string, unknown[]][]): void {
  const script =
    "const D=require('better-sqlite3');const db=new D('/data/docket.db');db.pragma('busy_timeout = 5000');" +
    'for (const [q, a] of JSON.parse(process.argv[1])) db.prepare(q).run(...a);db.close();';
  execFileSync(
    'docker',
    ['exec', '-w', '/app/server', CONTAINER, 'node', '-e', script, JSON.stringify(statements)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

async function publish(
  agent: McpAgent,
  scope: { kind: string; id?: string },
  title: string,
  project = 'RCP',
): Promise<string> {
  const res = await agent.call('publish_decision', {
    project,
    scope,
    title,
    decision: `${title}: the text.`,
    rationale: `Why ${title}.`,
  });
  expect(res.isError, res.text).toBe(false);
  return (res.structured.decision as { id: string }).id;
}

const section = (page: Page) => page.locator('section[data-section="decisions"]');
const row = (page: Page, title: string) =>
  section(page)
    .locator('.decrow')
    .filter({ has: page.locator('.dt', { hasText: title }) });
const toast = (page: Page, text: string) => page.locator('.toast').filter({ hasText: text });

async function openNeedsYou(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
}

test('a ticket and an epic list their own scopes, with one line for the project ones', async ({
  ownerPage: page,
  agent,
}) => {
  await publish(agent, { kind: 'project' }, 'Prototypes for owner review');
  await publish(agent, { kind: 'project' }, 'Open with no commands');
  const old = await publish(agent, { kind: 'project' }, 'An old project rule');
  const w = await agent.call('withdraw_decision', { decision_id: old, reason: 'Gone.' });
  expect(w.isError, w.text).toBe(false);

  await page.goto('/items/RCP-12');
  const sec = section(page);
  await expect(sec).toBeVisible();
  // RCP-12: epic RCP-1's owner record and label ui-refresh's agent record; no project rows.
  await expect(row(page, 'Units are metric internally')).toContainText('◆ Meal planning MVP');
  await expect(row(page, 'Use design tokens v2 spacing')).toContainText('#ui-refresh');
  await expect(row(page, 'Prototypes for owner review')).toHaveCount(0);
  await expect(sec.locator('.sechead')).toContainText('2 in scope · 1 by agents');
  // Two active project decisions; the withdrawn one doesn't count.
  const line = sec.locator('[data-also-apply]');
  await expect(line).toHaveText('2 project decisions also apply · View');
  // The toggle covers only what's listed: nothing inactive here.
  await expect(sec.getByRole('button', { name: /Show withdrawn and superseded/ })).toHaveCount(0);
  await expectAxeClean(page, 'ticket Decisions with the also-apply line', {
    include: 'section[data-section="decisions"]',
  });

  // The epic: its own record, chipped "This epic", and the same line.
  await page.goto('/items/RCP-1?tab=details');
  await expect(row(page, 'Units are metric internally')).toContainText('This epic');
  await expect(section(page).locator('[data-also-apply]')).toHaveText(
    '2 project decisions also apply · View',
  );
  await expectAxeClean(page, 'epic Decisions with the also-apply line', {
    include: 'section[data-section="decisions"]',
  });

  // View opens the project Decisions page.
  await section(page).getByRole('link', { name: 'View RCP project decisions' }).click();
  await expect(page).toHaveURL(/\/projects\/RCP\/decisions$/);
  await expect(row(page, 'Prototypes for owner review')).toBeVisible();
  await expect(row(page, 'Open with no commands')).toBeVisible();

  // Agents still get every project decision in context.
  const ctx = await agent.call('get_context', { id: 'RCP-12', budget: 'medium' });
  expect(ctx.isError, ctx.text).toBe(false);
  const context = ctx.structured.context as { decisions: { title: string }[] };
  const titles = context.decisions.map((d) => d.title);
  expect(titles).toEqual(
    expect.arrayContaining(['Prototypes for owner review', 'Open with no commands']),
  );
});

test('Needs you excludes recorded decisions while the page keeps them', async ({
  ownerPage: page,
  agent,
}) => {
  const recorded = await publish(agent, { kind: 'project' }, 'Recorded convention');
  await publish(agent, { kind: 'item', id: 'RCP-12' }, 'Item convention');
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNeedsYou(page);
  await expect(page.locator('[data-project-decision-card]')).toHaveCount(0);
  await expect(page.locator('[data-project-decision-group]')).toHaveCount(0);
  const needs = (await (await page.request.get('/api/needs-you')).json()) as {
    project_decisions?: unknown[];
    project_decision_groups?: unknown[];
  };
  expect(needs.project_decisions ?? []).toEqual([]);
  expect(needs.project_decision_groups ?? []).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await expectAxeClean(page, 'Needs you without decision cards');
  await page.goto(`/projects/RCP/decisions?decision=${recorded}`);
  const focused = row(page, 'Recorded convention');
  await expect(focused).toBeFocused();
  await expect(focused).toHaveClass(/focused/);
});

test('the project page: Needs your review, Confirm, Supersede, Withdraw with Undo, at 1024 px', async ({
  ownerPage: page,
  agent,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await publish(agent, { kind: 'project' }, 'Follow the Gameflow constitution');
  await page.goto('/projects/RCP/decisions');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Project decisions · Sample · Recipe App' }),
  ).toBeVisible();
  // No sideways scroll at 1024 px.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);

  // Needs your review: agents' active, unconfirmed records.
  const review = page.getByRole('button', { name: /^Needs your review \(\d+\)$/ });
  await review.click();
  await expect(review).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/filter=review/);
  await expect(row(page, 'Follow the Gameflow constitution')).toBeVisible();
  await expect(section(page).locator('.decrow .auth', { hasText: 'Owner' })).toHaveCount(0);
  await expectAxeClean(page, 'project Decisions page (Needs your review)');

  // Confirm takes it out of the filter; Undo brings it back.
  await row(page, 'Follow the Gameflow constitution')
    .getByRole('button', { name: 'Confirm' })
    .click();
  const confirmed = toast(page, 'Confirmed “Follow the Gameflow constitution”');
  await expect(confirmed).toBeVisible();
  await expect(row(page, 'Follow the Gameflow constitution')).toHaveCount(0);
  await confirmed.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'Follow the Gameflow constitution')).toBeVisible();

  // All: Supersede opens the form prefilled; saving supersedes the agent's record.
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await row(page, 'Follow the Gameflow constitution')
    .getByRole('button', { name: 'Supersede' })
    .click();
  const form = section(page).locator('form[data-decision-form]');
  await expect(form.getByLabel(/^Title/)).toHaveValue('Follow the Gameflow constitution');
  await form.getByLabel(/^Title/).fill('Follow the constitution, v1.2');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toContainText('is superseded');
  await expect(row(page, 'Follow the constitution, v1.2')).toContainText('Owner');
  await expect(row(page, 'Follow the Gameflow constitution')).toHaveCount(0);

  // Withdraw… with Undo.
  const mine = row(page, 'Follow the constitution, v1.2');
  await mine.getByRole('button', { name: 'Withdraw…' }).click();
  await mine.getByRole('button', { name: 'Withdraw', exact: true }).click();
  const withdrew = toast(page, 'Withdrew “Follow the constitution, v1.2”.');
  await expect(withdrew).toBeVisible();
  await expect(row(page, 'Follow the constitution, v1.2')).toHaveCount(0);
  await withdrew.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'Follow the constitution, v1.2')).toBeVisible();

  // + Record a decision: scope Project.
  await section(page).getByRole('button', { name: '+ Record a decision' }).click();
  await expect(form.locator('[data-scope]')).toHaveText('Project');
  await form.getByLabel(/^Title/).fill('Ship behind a flag');
  await form.getByLabel(/^Decision/).fill('Every new screen ships behind a flag first.');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(row(page, 'Ship behind a flag')).toContainText('Owner');
  await expectAxeClean(page, 'project Decisions page (All)');

  // Settings → Projects links here too.
  await page.goto('/settings');
  await page.locator('[data-project-decisions="RCP"]').click();
  await expect(page).toHaveURL(/\/projects\/RCP\/decisions$/);
});

test('older grouped project decisions stay on their page without a Needs you card', async ({
  ownerPage: page,
  agent,
}) => {
  const ids: string[] = [];
  for (const t of ['Docs use sentence case', 'One example per endpoint', 'No screenshots'])
    ids.push(await publish(agent, { kind: 'project' }, t, 'DOC'));
  // As if they were recorded before decision 38 (migration 0014 marks those).
  sql(ids.map((id) => ['UPDATE decision_records SET review_grouped = 1 WHERE id = ?', [id]]));

  await openNeedsYou(page);
  await expect(page.locator('[data-project-decision-group]')).toHaveCount(0);
  await page.goto('/projects/DOC/decisions?filter=review');
  for (const title of ['Docs use sentence case', 'One example per endpoint', 'No screenshots'])
    await expect(row(page, title)).toBeVisible();
  await expectAxeClean(page, 'legacy decisions on project page');
});
