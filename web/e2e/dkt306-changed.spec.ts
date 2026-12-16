/**
 * A question that changes while the owner reads it says so (DKT-656, epic
 * DKT-306; FR-008, FR-014; UI_SPEC §6.3 *When a question changes while it is
 * open*): an agent withdraws it, asks it again or adds one, and the owner
 * answers it in a second window, while the first is open. A save against an
 * older version is refused, its text stays and nothing shows as saved. Today's
 * single answer dialog says it too. Axe in both themes at 1440 x 900. All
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

useSeededContainer();
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt656-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'What happens to a shared plan when its maker leaves?';
const THIRD = 'Where does the planner keep the week you were looking at?';
const AGAIN = 'Who may change a shared meal plan, and who takes it over?';
const JOINS = 'Which nutrition figure does the summary card show first?';
const NOTE = 'Add a note (optional)';

let codex: McpAgent;
let run: string;
const asked: Record<string, string> = {};
const ask = async (question: string, more: Record<string, unknown> = {}) => {
  const reply = await codex.call('ask_owner', {
    id: 'RCP-1',
    run_id: run,
    ...askForm(question),
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: question,
      boundary: 'Owner decision on the meal planner',
    },
    ...more,
  });
  expect(reply.isError, reply.text).toBe(false);
  asked[question] = reply.structured.question_id as string;
};
const withdraw = async (question: string, reason: string) => {
  const reply = await codex.call('withdraw_decision', {
    run_id: run,
    question_id: asked[question],
    reason,
  });
  expect(reply.isError, reply.text).toBe(false);
};

test.beforeEach(async ({ ownerPage: page }) => {
  await resetSeededContainer();
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  codex = await connectAgent('codex');
  const claimed = await codex.call('claim_lead', { id: 'RCP-1', agent_label: 'e2e-656' });
  expect(claimed.isError, claimed.text).toBe(false);
  run = claimed.structured.run_id as string;
  await page.setViewportSize({ width: 1440, height: 900 });
});
test.afterEach(async () => {
  await codex.close();
});

async function openWindow(page: Page) {
  await page.goto('/needs-you');
  await page.getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
  return page.getByRole('dialog', { name: /^Questions on RCP-1 / });
}
const heading = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const listed = (dialog: Locator) =>
  dialog.getByRole('navigation', { name: 'Questions' }).getByRole('button');
const toast = (page: Page, text: string) => page.locator('.toast').filter({ hasText: text });

test('withdrawn, asked again and joined while the owner reads: each says so, nothing moves', async ({
  ownerPage: page,
}) => {
  for (const text of [FIRST, SECOND, THIRD]) await ask(text);
  const dialog = await openWindow(page);
  await expect(heading(dialog, FIRST)).toBeFocused();

  // Asked again while the owner writes: the new one in its place, the note stays, no choice.
  await dialog.getByRole('radio', { name: /In this browser/ }).check();
  await dialog.getByLabel(NOTE).fill('Tell the others by email.');
  await ask(AGAIN, { replaces: asked[FIRST] });
  await expect(heading(dialog, AGAIN)).toBeFocused();
  await expect(dialog).toContainText('The agent changed this question while you were reading');
  await expect(dialog.getByLabel(NOTE)).toHaveValue('Tell the others by email.');
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(listed(dialog).first()).toContainText(AGAIN);
  await expect(dialog).toContainText('Question 1 of 3');
  await expectAxeClean(page, 'a question asked again', { include: '.dlg' });
  await shoot(page, 'asked-again');

  // A question joins: at the end of the list, the owner stays where they are.
  const note = dialog.getByLabel(NOTE);
  await note.focus();
  await ask(JOINS);
  await expect(listed(dialog).nth(3)).toContainText(JOINS);
  await expect(dialog).toContainText('The agent added a question. It is at the end of the list.');
  await expect(note).toBeFocused();
  await expect(heading(dialog, AGAIN)).toBeVisible();

  // Withdrawn while open: who and why, nothing to answer, and the next one.
  await dialog.getByRole('radio', { name: /In the URL/ }).check();
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(heading(dialog, SECOND)).toBeFocused();
  await withdraw(SECOND, 'A plan now always keeps its maker.');
  await expect(dialog).toContainText('The agent withdrew this question');
  await expect(dialog).toContainText('A plan now always keeps its maker.');
  await expect(dialog).toContainText('There is nothing to answer.');
  await expect(heading(dialog, SECOND)).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Save and next' })).toHaveCount(0);
  await expectAxeClean(page, 'a withdrawn question', { include: '.dlg' });
  await shoot(page, 'withdrawn');
  await dialog.getByRole('button', { name: 'Next question' }).click();
  await expect(heading(dialog, THIRD)).toBeFocused();
});

test('answered in another window: shown with Change; an answer to the older version is refused', async ({
  ownerPage: page,
}) => {
  // Three, so two are still open, and in the window, after the first is answered.
  for (const text of [FIRST, SECOND, THIRD]) await ask(text);
  const dialog = await openWindow(page);
  await expect(heading(dialog, FIRST)).toBeFocused();

  // The second window answers the first question; the first window says so at once.
  const other = await page.context().newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  const second = await openWindow(other);
  await second.getByRole('radio', { name: /In this browser/ }).check();
  await second.getByRole('button', { name: 'Save and next' }).click();
  await expect(heading(second, SECOND)).toBeFocused();
  await expect(dialog).toContainText('This was answered somewhere else while this window was open');
  await expect(dialog).toContainText('Your answer: Chose: In this browser');
  await expect(dialog.getByRole('button', { name: 'Change my answer' })).toBeVisible();
  await expectAxeClean(page, 'an answer from elsewhere', { include: '.dlg' });
  await shoot(page, 'answered-elsewhere');

  // When the change can't be read, the first window saves against the version it read: refused.
  await listed(dialog).nth(1).click();
  await expect(heading(dialog, SECOND)).toBeVisible();
  await dialog.getByLabel(NOTE).fill('Keep the plan.');
  const reads = /\/api\/items\/RCP-1\/questions/;
  await page.route(reads, (route) => route.abort());
  const blocked = page.waitForEvent('requestfailed', (request) => reads.test(request.url()));
  await second.getByRole('radio', { name: /In the URL/ }).check();
  await second.getByRole('button', { name: 'Save and next' }).click();
  await blocked;
  await page.unroute(reads);
  const refused = page.waitForResponse(/\/api\/questions\/[^/]+\/answer$/);
  await dialog.getByRole('radio', { name: /In this browser/ }).check();
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  expect((await refused).status()).toBe(409);
  await expect(dialog).toContainText(
    'An answer was saved elsewhere after you opened this, so yours isn’t saved',
  );
  await expect(dialog.getByLabel(NOTE)).toHaveValue('Keep the plan.');
  await expect(toast(page, 'Answer saved.')).toHaveCount(0);
  await other.close();
});

test('today’s answer dialog that couldn’t read its question offers no Send until it can (DKT-656)', async ({
  ownerPage: page,
}) => {
  await ask(FIRST);
  await page.goto('/needs-you');
  const reads = /\/api\/items\/RCP-1\/questions/;
  await page.route(reads, (route) => route.abort());
  await page.getByRole('button', { name: /^Answer .* on RCP-1$/ }).click();
  const dialog = page.getByRole('dialog', { name: FIRST });
  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('Couldn’t check this question with Docket');
  await expect(alert).toContainText('Check your connection and try again.');
  await expect(dialog.getByRole('button', { name: 'Send answer' })).toHaveCount(0);
  await dialog.getByLabel(NOTE).fill('Tell the others.');
  await expectAxeClean(page, 'question not read', { include: '.dlg' });
  await shoot(page, 'not-read');

  await page.unroute(reads);
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel(NOTE)).toHaveValue('Tell the others.');
  const saved = page.waitForResponse(/\/api\/items\/RCP-1\/answer$/);
  await dialog.getByRole('button', { name: 'Send answer' }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ expected_version: expect.any(Number) });
  await expect(dialog).toHaveCount(0);
});

test('today’s answer dialog says a withdrawal, also when its row goes', async ({
  ownerPage: page,
}) => {
  await ask(FIRST);
  await page.goto('/needs-you');
  await page.getByRole('button', { name: /^Answer .* on RCP-1$/ }).click();
  const dialog = page.getByRole('dialog', { name: FIRST });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(NOTE).fill('Tell the others.');
  await withdraw(FIRST, 'A plan now always keeps its maker.');
  // The dialog says it, or a toast when the row with it went first.
  await expect(
    dialog
      .getByText('The agent withdrew this question')
      .or(toast(page, `The agent withdrew “${FIRST}” while you were answering it`)),
  ).toBeVisible();
});
