/**
 * Changing an answer (DKT-668, epic DKT-306; UI_SPEC §6.3 *Changing an
 * answer*): from a decision that came from an answer, after the agent had it;
 * from an epic's *Your answers*, with the keyboard; and the refusal when the
 * answer was changed elsewhere meanwhile. Axe in both themes at 1440 x 900.
 * All content is synthetic.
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
import { ownerAnswer, ownerChangeAnswer } from './fixtures/owner';

useSeededContainer();
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt668-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const QUESTION = 'Where does the planner keep the week you were looking at?';
const toast = (page: Page, text: string) => page.locator('.toast').filter({ hasText: text });

let codex: McpAgent;
let run_id: string;

test.beforeEach(async ({ ownerPage: page }) => {
  await resetSeededContainer();
  codex = await connectAgent('codex');
  await page.setViewportSize({ width: 1440, height: 900 });
});
test.afterEach(async () => {
  await codex.close();
});

/** The agent asks on `id` and the owner answers "In the URL". */
async function askAndAnswer(id: string): Promise<string> {
  const claimed = await codex.call('claim_lead', { id, agent_label: 'e2e-668' });
  expect(claimed.isError, claimed.text).toBe(false);
  run_id = claimed.structured.run_id as string;
  const asked = await codex.call('ask_owner', { id, run_id, ...askForm(QUESTION) });
  expect(asked.isError, asked.text).toBe(false);
  const questionId = asked.structured.question_id as string;
  await ownerAnswer(id, questionId, 'In the URL');
  return questionId;
}

test('Change on a decision, after the agent had the answer: the agent is told once', async ({
  ownerPage: page,
}) => {
  await askAndAnswer('RCP-17');
  // The agent reads it, so it has the answer.
  const first = await codex.call('get_item', { id: 'RCP-17', run_id });
  expect(first.text).toContain('In the URL');

  await page.goto('/items/RCP-17?tab=details');
  const row = page.locator('section[data-section="decisions"] .decrow', { hasText: QUESTION });
  const change = row.getByRole('button', { name: `Change: ${QUESTION}` });
  await expect(change).toBeVisible();
  await expectAxeClean(page, 'decision with Change', {
    include: 'section[data-section="decisions"]',
  });
  await row.scrollIntoViewIfNeeded();
  await shoot(page, 'decision');

  await change.click();
  const dialog = page.getByRole('dialog', { name: /^Questions? on RCP-1 / });
  await expect(dialog.getByRole('heading', { level: 3, name: QUESTION })).toBeFocused();
  await expect(dialog).toContainText('The agent already has this answer');
  await expect(dialog).toContainText(
    'If you change it, the agent is told and the earlier decision is marked as replaced.',
  );
  await expectAxeClean(page, 'change after the agent had it', { include: '.dlg' });
  await shoot(page, 'decision-window');

  await dialog.getByRole('radio', { name: /In this browser/ }).check();
  await dialog.getByRole('button', { name: 'Change my answer' }).click();
  await expect(toast(page, 'Changed. The agent is told.')).toBeVisible();
  await expect(dialog).toBeHidden();

  // Told once, with both answers; the old decision is replaced and still readable.
  const told = await codex.call('get_item', { id: 'RCP-17', run_id });
  expect(told.text).toContain('In this browser');
  expect(told.text).toContain('The owner changed this answer after you had it. Before:');
  const again = await codex.call('get_item', { id: 'RCP-17', run_id });
  expect(again.text).not.toContain('The owner changed this answer after you had it.');
  await page.reload();
  const decisions = page.locator('section[data-section="decisions"]');
  await expect(
    decisions.locator('.decrow:not(.inactive)', { hasText: 'In this browser' }),
  ).toBeVisible();
  await decisions.getByRole('button', { name: /Show .*superseded/ }).click();
  await expect(decisions.locator('.decrow.inactive', { hasText: 'In the URL' })).toContainText(
    'Superseded',
  );
});

test('Change on an epic’s answers, with the keyboard alone', async ({ ownerPage: page }) => {
  await askAndAnswer('RCP-1');
  await page.goto('/items/RCP-1?tab=details');
  const section = page.locator('[data-section="your-answers"]');
  const change = section.getByRole('button', { name: `Change: ${QUESTION}` });
  await expect(section).toContainText(QUESTION);
  await expectAxeClean(page, 'your answers with Change', {
    include: '[data-section="your-answers"]',
  });
  await section.scrollIntoViewIfNeeded();
  await shoot(page, 'your-answers');

  await change.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /^Questions? on RCP-1 / });
  await expect(dialog.getByRole('heading', { level: 3, name: QUESTION })).toBeFocused();
  await expect(dialog).toContainText('You already answered this');
  await expect(dialog).toContainText('Pick something else below to change it.');
  await expect(dialog.getByRole('radio', { name: /In the URL/ })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(change).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: /In this browser/ }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await expect(toast(page, 'Answer changed.')).toBeVisible();
  await expect(section).toContainText('In this browser');
});

test('a change saved elsewhere meanwhile: this one is refused and the answer shows as it is now', async ({
  ownerPage: page,
}) => {
  const questionId = await askAndAnswer('RCP-1');
  await page.goto('/items/RCP-1?tab=details');
  await page
    .locator('[data-section="your-answers"]')
    .getByRole('button', { name: `Change: ${QUESTION}` })
    .click();
  const dialog = page.getByRole('dialog', { name: /^Questions? on RCP-1 / });
  await expect(dialog).toContainText('You already answered this');
  await dialog.getByRole('textbox').first().fill('Keep the week for a day.');

  // Another tab changes it first, and this one can't read the change (DKT-656 shows it when it can).
  const reads = /\/api\/items\/RCP-1\/questions/;
  await page.route(reads, (route) => route.abort());
  const blocked = page.waitForEvent('requestfailed', (request) => reads.test(request.url()));
  await ownerChangeAnswer('RCP-1', questionId, 'In this browser');
  await blocked;
  await page.unroute(reads);
  await dialog.getByRole('radio', { name: /In the URL/ }).check();
  await dialog.getByRole('button', { name: 'Change my answer' }).click();
  await expect(dialog).toContainText(
    'An answer was saved elsewhere after you opened this, so yours isn’t saved',
  );
  await expect(dialog).toContainText(
    'This is the answer as it is now. To change it, choose again. What you wrote is still here.',
  );
  await expect(dialog).toContainText('Your answer: Chose: In this browser');
  await expect(dialog.getByRole('textbox').first()).toHaveValue('Keep the week for a day.');
  await expectAxeClean(page, 'older version refused', { include: '.dlg' });
  await shoot(page, 'older-version');
});

test('a change saved in another window while the owner looks: shown at once, and said (DKT-656)', async ({
  ownerPage: page,
}) => {
  const questionId = await askAndAnswer('RCP-1');
  await page.goto('/items/RCP-1?tab=details');
  await page
    .locator('[data-section="your-answers"]')
    .getByRole('button', { name: `Change: ${QUESTION}` })
    .click();
  const dialog = page.getByRole('dialog', { name: /^Questions? on RCP-1 / });
  await expect(dialog).toContainText('Your answer: Chose: In the URL');

  await ownerChangeAnswer('RCP-1', questionId, 'In this browser');
  await expect(dialog).toContainText('This was answered in another window');
  await expect(dialog).toContainText('Your answer: Chose: In this browser');
  await expect(dialog.getByRole('heading', { level: 3, name: QUESTION })).toBeVisible();
  await expectAxeClean(page, 'answered in another window', { include: '.dlg' });
  await shoot(page, 'answered-in-another-window');
});
