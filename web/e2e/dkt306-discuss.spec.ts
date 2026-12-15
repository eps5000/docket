/**
 * *Let's discuss* (DKT-608, epic DKT-306; UI_SPEC §6.3): on a question in the
 * questions window with the keyboard alone, on a planning approval in the
 * answer dialog, the request in discussion in Needs you, and the question the
 * agent asks again with what was agreed. Axe in both themes at 1440 x 900. All
 * content is synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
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
import { ownerApprovePlanning } from './fixtures/owner';

useSeededContainer();
// Each test resets the sample data first, which takes a few seconds.
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt608-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'Where does the planner keep the week you were looking at?';
const AGAIN = 'Who may hand a shared meal plan on?';
const WORDS = 'I want to talk about who owns a shared plan first.';
const AGREED = ['Nobody becomes the owner without being told.', 'The new owner can pass it on.'];

let codex: McpAgent;
let run: string;
const ask = async (id: string, question: string, more: Record<string, unknown> = {}) => {
  const reply = await codex.call('ask_owner', {
    id,
    ...(id === 'RCP-1' ? { run_id: run } : {}),
    ...askForm(question),
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: question,
      boundary: 'Owner decision on the meal planner',
    },
    ...more,
  });
  return reply;
};

test.beforeEach(async ({ page }) => {
  await resetSeededContainer();
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
  codex = await connectAgent('codex');
  const claimed = await codex.call('claim_lead', { id: 'RCP-1', agent_label: 'e2e-608' });
  expect(claimed.isError, claimed.text).toBe(false);
  run = claimed.structured.run_id as string;
});
test.afterEach(async () => {
  await codex.close();
});

const question = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const talkField = (scope: Locator) =>
  scope.getByRole('textbox', { name: 'What do you want to talk about? (optional)' });
const discussed = (page: Page) => page.locator('[data-section="discussed"]');

test('a question in the window, with the keyboard alone: the agent gets the words, and Needs you lists it apart', async ({
  ownerPage: page,
}) => {
  expect((await ask('RCP-1', FIRST)).isError).toBe(false);
  expect((await ask('RCP-17', SECOND)).isError).toBe(false);
  await page.goto('/');
  const entry = page.locator('[data-row="question-entry"][data-item="RCP-1"]');
  await entry.getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
  const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  await expect(question(dialog, FIRST)).toBeFocused();

  const discuss = dialog.getByRole('button', { name: 'Let’s discuss' });
  await expect(discuss).toHaveAttribute('aria-expanded', 'false');
  await discuss.focus();
  await page.keyboard.press('Enter');
  await expect(talkField(dialog)).toBeFocused();
  await expect(discuss).toHaveAttribute('aria-expanded', 'true');
  // Esc closes the field only, and the focus goes back to its button.
  await page.keyboard.press('Escape');
  await expect(talkField(dialog)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(discuss).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type(WORDS);
  await expect(dialog).toContainText(
    'The question stays open but stops counting in Needs you. The agent asks again or withdraws it.',
  );
  await expectAxeClean(page, 'Let’s discuss on a question', { include: '.dlg' });
  await shoot(page, 'question');

  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Start talking' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question(dialog, SECOND)).toBeFocused();
  await expect(page.locator('.toast').filter({ hasText: 'In discussion.' })).toBeVisible();
  await expect(
    dialog.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name: FIRST }),
  ).toContainText('In discussion');
  await page.keyboard.press('Escape');

  // The agent that asked reads what the owner wrote.
  const read = await codex.call('get_item', { id: 'RCP-1', run_id: run });
  expect(read.isError, read.text).toBe(false);
  const open = (read.structured.item as { open_question: Record<string, unknown> }).open_question;
  expect(open).toMatchObject({ state: 'discussion', discussion: { text: WORDS } });
  expect(read.text).toContain(WORDS);

  // Needs you: not counted, listed apart, and the work still waits.
  await page.reload();
  const talk = discussed(page);
  await expect(talk.getByRole('heading', { name: /^In discussion · / })).toBeVisible();
  await expect(talk).toContainText(FIRST);
  await expect(talk).toContainText('The work that needs the answer still waits.');
  await expect(page.locator('[data-row="question"][data-item="RCP-17"]')).toContainText(SECOND);
  await talk.scrollIntoViewIfNeeded();
  await expectAxeClean(page, 'a question in discussion', { include: '[data-section="discussed"]' });
  await shoot(page, 'needs-you');
});

test('a planning approval: Let’s discuss in the answer dialog approves nothing', async ({
  ownerPage: page,
  agent,
}) => {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Synthetic shared plans',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const epic = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${epic}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();
  const claimed = await agent.call('claim_lead', { id: epic, agent_label: 'e2e-608-planner' });
  expect(claimed.isError, claimed.text).toBe(false);
  const planner = claimed.structured.run_id as string;
  await ownerApprovePlanning(
    agent,
    epic,
    planner,
    { kind: 'confirm_outcomes', outcomes: 'Share a meal plan with someone else.' },
    'Confirm outcomes',
  );
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
    const stored = await agent.call('put_document', {
      item_id: epic,
      name,
      kind: 'planning',
      content_text: name.endsWith('.html')
        ? '<!doctype html><html lang="en"><head><title>Prototype</title></head><body><h1>Prototype</h1></body></html>'
        : `# ${name}\n\nSynthetic planning text.`,
      run_id: planner,
    });
    expect(stored.isError, stored.text).toBe(false);
    documents.push({ name, document_version_id: stored.structured.document_version_id as string });
  }
  const asked = await agent.call('ask_owner', {
    id: epic,
    run_id: planner,
    reach: 'epic',
    question: 'Approve this planning set?',
    context: 'The spec and plan are ready for review.',
    why_it_matters: 'Build follows the approved planning set.',
    options: [
      {
        label: 'Approve planning set',
        description: 'Use these exact document versions.',
        consequences: 'Planning can proceed.',
        recommended: true,
      },
      {
        label: 'Request changes',
        description: 'Revise the planning set.',
        consequences: 'Planning remains open.',
      },
    ],
    recommendation_reason: 'The set matches the confirmed outcome.',
    gap: {
      kind: 'non_action',
      category: 'work_scope',
      choice: 'Approve planning.',
      boundary: 'Only the owner decides.',
    },
    form: { kind: 'approve_planning_set', documents },
  });
  expect(asked.isError, asked.text).toBe(false);

  await page.goto('/');
  const row = page.locator(`[data-row="question"][data-item="${epic}"]`);
  await row.getByRole('button', { name: /^Answer/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this planning set?' });
  await dialog.getByRole('button', { name: 'Let’s discuss' }).click();
  await expect(talkField(dialog)).toBeFocused();
  await expectAxeClean(page, 'Let’s discuss on a planning approval', { include: '.dlg' });
  await shoot(page, 'planning-approval');
  await dialog.getByRole('button', { name: 'Start talking' }).click();
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await expect(discussed(page)).toContainText('Approve this planning set?');
  await expect(row).toHaveCount(0);
  // Nothing was approved: the epic is still in Planning.
  const item = await agent.call('get_item', { id: epic, run_id: planner });
  expect((item.structured.item as { status: string }).status).toBe('planning');
});

test('asked again after the talk: refused without what was agreed, then the list comes first and the answer counts', async ({
  ownerPage: page,
}) => {
  const first = await ask('RCP-1', FIRST);
  expect(first.isError, first.text).toBe(false);
  const id = first.structured.question_id as string;
  await page.goto('/');
  const row = page.locator('[data-row="question"][data-item="RCP-1"]');
  await row.getByRole('button', { name: /^Answer/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Let’s discuss' }).click();
  await talkField(dialog).fill(WORDS);
  await dialog.getByRole('button', { name: 'Start talking' }).click();
  await expect(dialog).toHaveCount(0);

  const refused = await ask('RCP-1', AGAIN, { replaces: id });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('agreed');
  const again = await ask('RCP-1', AGAIN, { replaces: id, agreed: AGREED });
  expect(again.isError, again.text).toBe(false);

  await page.reload();
  await expect(discussed(page)).toHaveCount(0);
  await row.getByRole('button', { name: /^Answer/ }).click();
  const next = page.getByRole('dialog');
  await expect(next).toContainText('Asked again after your talk');
  for (const line of AGREED) await expect(next).toContainText(line);
  await expect(next).toContainText('Your answer here is what counts, not the talk.');
  await expectAxeClean(page, 'what was agreed', { include: '.dlg' });
  await shoot(page, 'agreed');

  // Its answer is what counts: the recommended choice is picked, so Send answer gives it.
  await next.getByRole('button', { name: 'Send answer' }).click();
  await expect(next).toHaveCount(0);
  await expect(row).toHaveCount(0);
  const read = await codex.call('get_item', { id: 'RCP-1', run_id: run });
  expect(read.isError, read.text).toBe(false);
  const open = (read.structured.item as { open_question: Record<string, unknown> | null })
    .open_question;
  expect(open).toMatchObject({ text: AGAIN, answer: expect.stringContaining('Chose:') });
  expect(open).not.toHaveProperty('discussion');
});
