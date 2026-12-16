/**
 * Outcomes to confirm say where each applies (DKT-648, epic DKT-306; UI_SPEC §6.3):
 * each outcome with "Applies to this epic only" or "Applies to RCP-… only", a rule the
 * owner answered in its own question apart below them, and the old form, one text,
 * for the epic. When an outcome changed since it was asked, Confirm isn't a choice and
 * Request changes is recommended. Axe in both themes at 1440 x 900. All content is synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  askForm,
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  useSeededContainer,
} from './fixtures/index';
import type { McpAgent } from './fixtures/mcp';
import { ownerAnswer, ownerChangeAnswer } from './fixtures/owner';

useSeededContainer();
// Each test resets the sample data first, which takes a few seconds.
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt648-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const OUTCOMES_QUESTION = 'Do these outcomes say what you want?';
const RULE = 'Anything a person deletes can be restored for 30 days.';

test.beforeEach(async ({ page }) => {
  await resetSeededContainer();
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** A new epic in Planning, led by `agent`: its ID and the planner's run. */
async function plannedEpic(page: Page, agent: McpAgent) {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Synthetic shared lists',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const epic = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${epic}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();
  const claimed = await agent.call('claim_lead', { id: epic, agent_label: 'e2e-648-planner' });
  expect(claimed.isError, claimed.text).toBe(false);
  return { epic, run: claimed.structured.run_id as string };
}

const askOutcomes = (agent: McpAgent, epic: string, run: string, outcomes: unknown) =>
  agent.call('ask_owner', {
    id: epic,
    run_id: run,
    ...askForm(OUTCOMES_QUESTION),
    options: [
      {
        label: 'Confirm outcomes',
        description: 'These are the outcomes of the epic.',
        consequences: 'Planning goes on with them.',
        recommended: true,
      },
      {
        label: 'Request changes',
        description: 'Something is missing or wrong.',
        consequences: 'The planner changes them first.',
      },
    ],
    reach: 'epic',
    form: { kind: 'confirm_outcomes', outcomes },
  });

async function openDialog(page: Page, epic: string) {
  await page.goto('/');
  const row = page.locator(`[data-row="question"][data-item="${epic}"]`);
  await row.getByRole('button', { name: /^Answer/ }).click();
  const dialog = page.getByRole('dialog', { name: OUTCOMES_QUESTION });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('each outcome says where it applies, and a rule agreed on the way is apart below', async ({
  ownerPage: page,
  agent,
}) => {
  const { epic, run } = await plannedEpic(page, agent);
  const ticket = await agent.call('create_item', {
    project: 'RCP',
    type: 'Implementation',
    title: 'Synthetic ticked-off items',
    epic,
    status: 'planning',
    outcome_md: 'A synthetic outcome.',
    acceptance: ['A synthetic criterion holds.'],
    shared: 'none',
    run_id: run,
  });
  expect(ticket.isError, ticket.text).toBe(false);
  const ticketId = (ticket.structured.item as { id: string }).id;

  // The rule is its own question first; the owner answers it and the agent reads the answer.
  const rule = await agent.call('ask_owner', {
    id: epic,
    run_id: run,
    ...askForm('Should deleted things be kept for 30 days?'),
    reach: 'project',
    rule: { text: RULE },
  });
  expect(rule.isError, rule.text).toBe(false);
  const ruleId = rule.structured.question_id as string;
  await ownerAnswer(epic, ruleId, 'In the URL');
  const read = await agent.call('get_item', { id: epic, run_id: run });
  expect(read.isError, read.text).toBe(false);

  // Something wider without that question is refused, and asks for its own question.
  const wider = await askOutcomes(agent, epic, run, [
    { text: 'You can send a list to anyone.', reach: 'epic' },
    { text: 'Deleted things are kept for 30 days everywhere.', reach: 'project' },
  ]);
  expect(wider.isError).toBe(true);
  expect(wider.text).toContain('ask this as its own question');

  const asked = await askOutcomes(agent, epic, run, [
    { text: 'You can send a list to anyone.', reach: 'epic' },
    { text: 'A shared list survives when its maker leaves.', reach: 'epic' },
    { text: 'Ticked-off items move to the bottom.', reach: 'ticket', ticket: ticketId },
    { text: 'Deleted things are kept for 30 days.', reach: 'project', question: ruleId },
  ]);
  expect(asked.isError, asked.text).toBe(false);

  const dialog = await openDialog(page, epic);
  const outcomes = dialog.locator('ol.q-outcomes > li');
  await expect(outcomes).toHaveText([
    'You can send a list to anyone. Applies to this epic only',
    'A shared list survives when its maker leaves. Applies to this epic only',
    `Ticked-off items move to the bottom. Applies to ${ticketId} only`,
  ]);
  const rules = dialog.locator('ul.q-agreed-rules > li');
  await expect(rules).toHaveCount(1);
  await expect(rules).toContainText('Deleted things are kept for 30 days.');
  await expect(rules).toContainText('Rule for everything in');
  await expect(rules).toContainText('You decided this in its own question at');
  await expect(rules).toContainText('Confirming the outcomes doesn’t change it.');
  // Apart, and below the outcomes.
  const heading = dialog.getByText('Rules you already agreed to on the way');
  const [list, apart] = await Promise.all([
    dialog.locator('ol.q-outcomes').boundingBox(),
    heading.boundingBox(),
  ]);
  expect(apart!.y).toBeGreaterThan(list!.y + list!.height - 1);
  await expectAxeClean(page, 'outcomes with their reach', { include: '.dlg' });
  await shoot(page, 'outcomes');

  await dialog.getByRole('button', { name: 'Send answer' }).click();
  await expect(dialog).toHaveCount(0);
  // The record names each outcome with its reach, and the rule apart.
  const decisions = await agent.call('list_decisions', { project: 'RCP', in_scope_of: epic });
  expect(decisions.isError, decisions.text).toBe(false);
  const record = (decisions.structured.items as { title: string; decision_md: string }[]).find(
    (d) => d.title === `Confirmed outcomes for ${epic}`,
  );
  expect(record?.decision_md).toContain(`You can send a list to anyone. (for ${epic})`);
  expect(record?.decision_md).toContain(
    `Ticked-off items move to the bottom. (for ${ticketId} only)`,
  );
  expect(record?.decision_md).toContain(
    `Deleted things are kept for 30 days. (a rule for all of RCP, question ${ruleId})`,
  );
});

test('a changed rule since the outcomes were asked: Confirm is unavailable, Request changes is suggested with why', async ({
  ownerPage: page,
  agent,
}) => {
  const { epic, run } = await plannedEpic(page, agent);
  const rule = await agent.call('ask_owner', {
    id: epic,
    run_id: run,
    ...askForm('Should deleted things be kept for 30 days?'),
    reach: 'project',
    rule: { text: RULE },
  });
  expect(rule.isError, rule.text).toBe(false);
  const ruleId = rule.structured.question_id as string;
  await ownerAnswer(epic, ruleId, 'In the URL');
  expect((await agent.call('get_item', { id: epic, run_id: run })).isError).toBe(false);
  const asked = await askOutcomes(agent, epic, run, [
    { text: 'You can send a list to anyone.', reach: 'epic' },
    { text: 'Deleted things are kept for 30 days.', reach: 'project', question: ruleId },
  ]);
  expect(asked.isError, asked.text).toBe(false);
  // The owner changes the rule's answer after the outcomes were asked.
  await ownerChangeAnswer(epic, ruleId, 'In this browser');

  // The changed answer waits to go with the rest, so Needs you continues the questions
  // in the window, on the outcomes.
  await page.goto('/');
  await page.getByRole('button', { name: `Continue the questions on ${epic}` }).click();
  const answers = page.getByRole('dialog', { name: new RegExp(`^Questions on ${epic} `) });
  await expect(answers.getByRole('heading', { level: 3, name: OUTCOMES_QUESTION })).toBeVisible();
  const changed = 'You changed your answer to its rule question after these outcomes were asked.';
  await expect(answers.locator('ul.q-agreed-rules > li')).toContainText(
    `Changed since you were asked: ${changed}`,
  );
  await expect(answers.getByRole('radio', { name: /^Confirm outcomes/ })).toBeDisabled();
  await expect(answers.locator('.q-option-off')).toContainText(
    'Not available: These outcomes changed since the agent asked. Request changes so the agent asks again.',
  );
  await expect(
    answers.locator('.q-option', { has: page.getByRole('radio', { name: /^Request changes/ }) }),
  ).toContainText('Suggested because the outcomes changed');
  await expect(answers.getByRole('textbox', { name: 'Add a note (optional)' })).toHaveValue(
    `These outcomes changed since the agent asked.\nOutcome 2: ${changed}`,
  );
  await expectAxeClean(page, 'outcomes that changed', { include: '.dlg' });
  await shoot(page, 'changed');
});

test('outcomes in the old form, one text, show as applying to the epic', async ({
  ownerPage: page,
  agent,
}) => {
  const { epic, run } = await plannedEpic(page, agent);
  const asked = await askOutcomes(agent, epic, run, 'Share a list. Keep it when its maker leaves.');
  expect(asked.isError, asked.text).toBe(false);
  const dialog = await openDialog(page, epic);
  await expect(dialog).toContainText('Share a list. Keep it when its maker leaves.');
  await expect(dialog.locator('.q-outcome-reach')).toHaveText('Applies to this epic only');
  await expect(dialog.getByText('Rules you already agreed to on the way')).toHaveCount(0);
  await expectAxeClean(page, 'outcomes in the old form', { include: '.dlg' });
  await shoot(page, 'old-form');
});
