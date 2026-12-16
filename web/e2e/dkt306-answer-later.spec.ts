/**
 * *Answer later* (DKT-655, epic DKT-306; UI_SPEC §6.1, §6.3): with no ticket
 * left that can wait, the window says why; with one, the owner puts a question
 * off with the keyboard alone, it leaves the count and is listed under *Can
 * wait*, the agent reads it as waiting, and when its ticket is next by the
 * epic's graph (its blocker is claimed) it is counted again with the reason.
 * Axe in both themes at 1440 x 900. All content is synthetic.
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
// Each test resets the sample data first, which takes a few seconds.
test.describe.configure({ timeout: 120_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt655-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Which paper sizes must a printed week plan fit?';
const SECOND = 'Who may change a shared meal plan?';
const TICKET = 'Print a week plan';
const NONE_LEFT =
  'Answer later isn’t possible: every ticket of this epic has started or is next already.';

let codex: McpAgent;
let run: string;
const ok = async (agent: McpAgent, tool: string, args: Record<string, unknown>) => {
  const res = await agent.call(tool, args);
  expect(res.isError, `${tool}: ${res.text}`).toBe(false);
  return res.structured;
};
const ask = (question: string) =>
  ok(codex, 'ask_owner', {
    id: 'RCP-1',
    run_id: run,
    ...askForm(question),
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: question,
      boundary: 'Owner decision on the meal planner',
    },
  });

test.beforeEach(async ({ page }) => {
  await resetSeededContainer();
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
  codex = await connectAgent('codex');
  const claimed = await ok(codex, 'claim_lead', { id: 'RCP-1', agent_label: 'e2e-655' });
  run = claimed.run_id as string;
});
test.afterEach(async () => {
  await codex.close();
});

const question = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const entry = (page: Page) => page.locator('[data-row="question-entry"][data-item="RCP-1"]');
async function openWindow(page: Page) {
  await page.goto('/');
  await entry(page).getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
  const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  await expect(question(dialog, FIRST)).toBeFocused();
  return dialog;
}

test('put off until a ticket, not counted, and needed again with the reason when that ticket is next', async ({
  ownerPage: page,
}) => {
  const first = (await ask(FIRST)).question_id as string;
  await ask(SECOND);

  // Every ticket of the sample epic has started or is next: it says why it isn't possible.
  let dialog = await openWindow(page);
  const later = dialog.getByRole('button', { name: 'Answer later…' });
  await later.click();
  await expect(dialog.getByRole('group', { name: 'Answer later' })).toContainText(NONE_LEFT);
  await expectAxeClean(page, 'Answer later, not possible', { include: '.dlg' });
  await page.keyboard.press('Escape');
  await expect(later).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // A ticket that waits for RCP-17, which nobody has started.
  const made = await ok(codex, 'create_item', {
    project: 'RCP',
    type: 'Task',
    title: TICKET,
    epic: 'RCP-1',
    status: 'planning',
  });
  const ticket = (made.item as { id: string }).id;
  await ok(codex, 'link_items', { from: 'RCP-17', to: ticket, type: 'blocks' });

  // With the keyboard alone: pick it, and the window goes on.
  dialog = await openWindow(page);
  await dialog.getByRole('button', { name: 'Answer later…' }).focus();
  await page.keyboard.press('Enter');
  const picker = dialog.getByRole('combobox', { name: 'Ask me again when this ticket is next' });
  await expect(picker).toBeFocused();
  await expect(picker.locator('option')).toHaveText([`${ticket} ${TICKET}`]);
  await expect(dialog).toContainText(
    'That ticket can’t start without your answer. Everything else goes on.',
  );
  await expectAxeClean(page, 'Answer later', { include: '.dlg' });
  await shoot(page, 'pick');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Ask me then' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question(dialog, SECOND)).toBeFocused();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Docket asks you again when ${ticket} ${TICKET} is next.` }),
  ).toBeVisible();
  const list = dialog.getByRole('navigation', { name: 'Questions' });
  await expect(list.locator('h3')).toHaveText(['Needed now', 'Can wait', 'Finish']);
  await expect(list.locator('ol').nth(1)).toContainText(FIRST);
  await expect(dialog.locator('.qw-progress')).toContainText('0 of 1 needed now answered');
  await page.keyboard.press('Escape');

  // The agent reads it as waiting.
  const read = await ok(codex, 'get_item', { id: 'RCP-1', run_id: run });
  const questions = (read.item as { questions?: { id: string; state: string }[] }).questions ?? [];
  expect(questions.find((q) => q.id === first)?.state).toBe('waiting');

  // Needs you: not counted, listed under Can wait with its ticket.
  await page.reload();
  const canWait = page.locator('[data-section="can-wait"]');
  await expect(canWait.locator(`[data-waiting="${first}"]`)).toContainText(
    `Docket asks again when ${ticket} ${TICKET} is next.`,
  );
  await expect(entry(page)).toHaveCount(0);
  await canWait.scrollIntoViewIfNeeded();
  await expectAxeClean(page, 'a question put off', { include: '[data-section="can-wait"]' });
  await shoot(page, 'can-wait');

  // Its blocker is being built: the ticket is next, and the question is counted again.
  const claude = await connectAgent('claude');
  try {
    await ok(claude, 'claim_lead', { id: 'RCP-17', agent_label: 'e2e-655-w' });
  } finally {
    await claude.close();
  }
  await page.reload();
  await expect(entry(page)).toHaveAttribute('data-count', '2');
  await expect(entry(page)).toContainText(
    `This could wait until ${ticket} ${TICKET}. The last thing before that ticket is being built now.`,
  );
  await expect(canWait).toHaveCount(0);
  await entry(page).scrollIntoViewIfNeeded();
  await expectAxeClean(page, 'a question needed again', {
    include: '[data-row="question-entry"]',
  });
  await shoot(page, 'needed-again');

  // It can be answered: the window says why it is needed now.
  dialog = await openWindow(page);
  await expect(dialog).toContainText(
    `This could wait until ${ticket} ${TICKET}. The last thing before that ticket is being built now.`,
  );
  await expectAxeClean(page, 'the step of a question needed again', { include: '.dlg' });
});
