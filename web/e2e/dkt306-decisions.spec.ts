/**
 * Every answer is a decision where it applies (DKT-570, epic DKT-306; UI_SPEC
 * §6.3.5, §6.3.7): the owner answers four questions of RCP-17, one of each
 * reach, and finds each answer on the ticket, its epic, the project and
 * another project's *Every project* section. Axe in both themes. All content
 * is synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  askForm,
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  useSeededContainer,
} from './fixtures/index';
import type { McpAgent } from './fixtures/mcp';
import { ownerAnswer } from './fixtures/owner';

useSeededContainer();
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt570-${name}-${theme}.png`), fullPage: true });
  }
  await setTheme(page, 'light');
}

const RULE = 'The planner opens on the week you looked at last.';
const QUESTIONS = [
  ['ticket', 'Where does the planner keep the week on this page?', {}],
  ['epic', 'Where does every planner screen keep its week?', {}],
  ['project', 'Should every screen in the app keep its place?', { rule: { text: RULE } }],
  ['all', 'Should every project keep the place a person left?', { rule: { text: RULE } }],
] as const;

let codex: McpAgent;

test.beforeEach(async () => {
  await resetSeededContainer();
  codex = await connectAgent('codex');
});
test.afterEach(async () => {
  await codex.close();
});

test('each answer is a decision where it applies, on the ticket, epic and project pages', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const claimed = await codex.call('claim_lead', { id: 'RCP-17', agent_label: 'e2e-570' });
  expect(claimed.isError, claimed.text).toBe(false);
  const run_id = claimed.structured.run_id as string;
  for (const [reach, question, more] of QUESTIONS) {
    const asked = await codex.call('ask_owner', {
      id: 'RCP-17',
      run_id,
      ...askForm(question),
      reach,
      ...more,
    });
    expect(asked.isError, asked.text).toBe(false);
    await ownerAnswer('RCP-17', asked.structured.question_id as string, 'In the URL');
  }

  // The ticket: its own answer, and one line each for the project and every project.
  await page.goto('/items/RCP-17?tab=details');
  const ticket = page.locator('section[data-section="decisions"]');
  await expect(ticket.locator('.decrow', { hasText: QUESTIONS[0][1] })).toBeVisible();
  await expect(ticket.locator('.decrow', { hasText: QUESTIONS[1][1] })).toBeVisible();
  await expect(ticket.locator('[data-every-project]')).toHaveText(
    '1 decision for every project also applies · View',
  );
  await expectAxeClean(page, 'ticket decisions', { include: 'section[data-section="decisions"]' });
  await shoot(page, 'ticket');

  // The epic: its own answer, and the ticket's under that ticket.
  await page.goto('/items/RCP-1?tab=details');
  const epic = page.locator('section[data-section="decisions"]');
  await expect(epic.locator('.decrow', { hasText: QUESTIONS[1][1] })).toBeVisible();
  const onTickets = epic.getByRole('group', { name: 'Decisions on its tickets' });
  await expect(onTickets.getByRole('group', { name: 'RCP-17' })).toContainText(QUESTIONS[0][1]);
  await expectAxeClean(page, 'epic decisions', { include: 'section[data-section="decisions"]' });
  await shoot(page, 'epic');

  // The project page: the project rule, and every project in a place of its own.
  await page.goto('/projects/RCP/decisions');
  const own = page.locator('section[data-section="decisions"]');
  await expect(own.locator('.decrow', { hasText: QUESTIONS[2][1] })).toBeVisible();
  const every = page.locator('section#every-project');
  await expect(every.getByRole('heading', { name: 'Every project' })).toBeVisible();
  await expect(every.locator('.decrow', { hasText: QUESTIONS[3][1] })).toBeVisible();
  await expect(own.locator('.decrow', { hasText: QUESTIONS[3][1] })).toHaveCount(0);
  await expectAxeClean(page, 'project decisions');
  await shoot(page, 'project');

  // Another project shows it too.
  await page.goto('/projects/DOC/decisions');
  await expect(
    page.locator('section#every-project .decrow', { hasText: QUESTIONS[3][1] }),
  ).toBeVisible();
  await expectAxeClean(page, 'another project');
  await shoot(page, 'another-project');

  // Never in Needs you.
  const needs = JSON.stringify(await (await page.request.get('/api/needs-you')).json());
  for (const [, question] of QUESTIONS) expect(needs).not.toContain(question);
});
