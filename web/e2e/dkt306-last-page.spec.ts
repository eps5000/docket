/**
 * The last page of the questions window (DKT-652, epic DKT-306; UI_SPEC §6.3
 * *Your answers*): four plain questions with the recommendation right take one
 * press each (SC-001); the last page lists every answer with its reach and
 * *Change*; *Send* gives them to the agent; *Take the recommendation* answers
 * the plain questions left and never a rule; *Send these now* halfway sends
 * only what is answered; *Change* on an answer the agent has says so first.
 * Axe in both themes at 1440 x 900, and the page at 375 pixels. All content is
 * synthetic.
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
    await page.screenshot({ path: join(out, `dkt652-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'What happens to a shared plan when its maker leaves?';
const THIRD = 'Where does the planner keep the week you were looking at?';
const FOURTH = 'Which nutrition figure does the summary card show first?';
const RULE_QUESTION = 'How long can a deleted meal plan be restored?';
const RULE = 'Anything deleted in Recipe App can be restored for 30 days.';

let codex: McpAgent;
let runs: Record<string, string>;
const claim = async (id: string) => {
  const claimed = await codex.call('claim_lead', { id, agent_label: 'e2e-652' });
  expect(claimed.isError, claimed.text).toBe(false);
  runs[id] = claimed.structured.run_id as string;
};
const ask = async (id: string, question: string, more: Record<string, unknown> = {}) => {
  const asked = await codex.call('ask_owner', {
    id,
    ...(runs[id] ? { run_id: runs[id] } : {}),
    ...askForm(question),
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: question,
      boundary: 'Owner decision on the meal planner',
    },
    ...more,
  });
  expect(asked.isError, asked.text).toBe(false);
};
type Shown = { id: string; answer: string | null };
/** The answers the agent on the epic is given when it reads it now, each once. */
async function agentAnswers(): Promise<string[]> {
  const read = await codex.call('get_item', { id: 'RCP-1', run_id: runs['RCP-1'] });
  expect(read.isError, read.text).toBe(false);
  const item = read.structured.item as { questions?: Shown[]; open_question?: Shown | null };
  const shown = [...(item.questions ?? []), ...(item.open_question ? [item.open_question] : [])];
  return [
    ...new Map(shown.filter((q) => q.answer !== null).map((q) => [q.id, q.answer!])).values(),
  ];
}

test.beforeEach(async ({ ownerPage: page }) => {
  await resetSeededContainer();
  // The current server's routed Needs you, not the older fallback the fixture serves.
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  runs = {};
  codex = await connectAgent('codex');
  await page.setViewportSize({ width: 1440, height: 900 });
});
test.afterEach(async () => {
  await codex.close();
});

/** Four plain questions on the epic RCP-1, asked by its lead. */
async function askFour() {
  await claim('RCP-1');
  for (const text of [FIRST, SECOND, THIRD, FOURTH]) await ask('RCP-1', text);
}

/** The epic's entry in Needs you opens the window on the first question. */
async function openWindow(page: Page) {
  await page.goto('/needs-you');
  await page.getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
  return page.getByRole('dialog', { name: /^Questions on RCP-1 / });
}

const toast = (page: Page, text: string) => page.locator('.toast').filter({ hasText: text });
const heading = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const rows = (dialog: Locator, name: string) =>
  dialog.getByRole('list', { name, exact: true }).getByRole('listitem');

/** The window is on screen, its buttons too, and nothing scrolls sideways. */
async function expectFits(page: Page) {
  const box = (await page.locator('.dlg').boundingBox())!;
  const size = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  for (const button of await page.locator('.dlg > footer button').all())
    await expect(button).toBeInViewport();
  expect(
    await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.dlg, .dlg *')]
        .filter((el) => {
          const scrolls = ['auto', 'scroll'].includes(getComputedStyle(el).overflowX);
          return el.scrollWidth > el.clientWidth && (scrolls || el === document.documentElement);
        })
        .map((el) => el.className || el.tagName),
    ),
  ).toEqual([]);
}

test('SC-001: four plain questions take one press each; the last page lists them, Change and Send', async ({
  ownerPage: page,
}) => {
  await askFour();
  const dialog = await openWindow(page);
  await expect(heading(dialog, FIRST)).toBeFocused();

  // One press per question: the recommendation is picked, *Save and next* saves it.
  const saved: unknown[] = [];
  page.on('request', (request) => {
    if (/\/api\/questions\/[^/]+\/answer$/.test(request.url())) saved.push(request.postDataJSON());
  });
  const next = dialog.getByRole('button', { name: 'Save and next' });
  for (const text of [FIRST, SECOND, THIRD, FOURTH]) {
    await expect(heading(dialog, text)).toBeFocused();
    await next.click();
  }
  await expect(heading(dialog, 'You answered everything that is needed now')).toBeFocused();
  expect(saved).toHaveLength(4);
  for (const body of saved) expect(body).toMatchObject({ option: 'In the URL' });

  // Every answer, with its reach and Change; nothing is sent yet.
  await expect(dialog).toContainText(
    'The agent gets your answers when you press Send, or 2 minutes after your last answer.',
  );
  await expect(rows(dialog, 'Your answers')).toHaveText(
    [FIRST, SECOND, THIRD, FOURTH].map(
      (text) => new RegExp(`${text.replace('?', '\\?')}In the URLApplies to this epic onlyChange`),
    ),
  );
  await expect(dialog.getByRole('button', { name: /Take the recommendation/ })).toHaveCount(0);
  expect(await agentAnswers()).toEqual([]);
  await expectFits(page);
  await expectAxeClean(page, 'the last page', { include: '.dlg' });
  await shoot(page, 'all-answered');

  // Change opens that step with the answer in it, and comes back here.
  await dialog.getByRole('button', { name: `Change: ${SECOND}` }).click();
  await expect(heading(dialog, SECOND)).toBeFocused();
  await expect(dialog.getByRole('radio', { name: /In the URL/ })).toBeChecked();
  await expect(dialog).toContainText('You already answered this');
  await dialog.getByRole('radio', { name: /In this browser/ }).check();
  await dialog.getByRole('button', { name: 'Change my answer' }).click();
  await expect(toast(page, 'Answer changed.')).toBeVisible();
  await expect(heading(dialog, 'You answered everything that is needed now')).toBeFocused();
  await expect(rows(dialog, 'Your answers').nth(1)).toContainText('In this browser');

  // Send gives them to the agent at once, in one message.
  await dialog.getByRole('button', { name: 'Send to the agent' }).click();
  await expect(toast(page, 'Sent. The agent has your answers.')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  const given = await agentAnswers();
  expect(given).toHaveLength(4);
  expect(given.filter((a) => a.startsWith('Chose: In the URL'))).toHaveLength(3);
  expect(given.filter((a) => a.startsWith('Chose: In this browser'))).toHaveLength(1);
});

test('Take the recommendation answers the plain questions left, never a rule; Send these now sends only what is answered', async ({
  ownerPage: page,
}) => {
  await claim('RCP-1');
  await ask('RCP-1', FIRST);
  await ask('RCP-1', RULE_QUESTION, { reach: 'project', rule: { text: RULE } });
  await ask('RCP-1', SECOND);
  await ask('RCP-1', THIRD);
  const dialog = await openWindow(page);
  await expect(heading(dialog, FIRST)).toBeFocused();
  await dialog
    .getByRole('navigation', { name: 'Questions' })
    .getByRole('button', { name: /Your answers/ })
    .click();
  await expect(heading(dialog, 'Your answers so far')).toBeFocused();

  // It names the questions it answers first; the rule says why it needs the owner.
  await expect(rows(dialog, 'Still needed')).toHaveText([
    new RegExp(`${FIRST.replace('?', '\\?')}Recommended: In the URLAnswer`),
    new RegExp(
      `${RULE_QUESTION.replace('?', '\\?')}Sets a rule, so it needs your own answerAnswer`,
    ),
    new RegExp(`${SECOND.replace('?', '\\?')}Recommended: In the URLAnswer`),
    new RegExp(`${THIRD.replace('?', '\\?')}Recommended: In the URLAnswer`),
  ]);
  const take = dialog.getByRole('button', { name: 'Take the recommendation for 3 of these' });
  await expect(take).toBeVisible();
  await expectFits(page);
  await expectAxeClean(page, 'the last page with questions left', { include: '.dlg' });
  await shoot(page, 'still-needed');

  const sent = page.waitForRequest(/\/api\/items\/RCP-1\/questions\/recommend$/);
  await take.click();
  const named = ((await sent).postDataJSON() as { questions: { id: string }[] }).questions;
  expect(named).toHaveLength(3);
  await expect(
    toast(page, 'Saved the recommended answers. You can change any of them here.'),
  ).toBeVisible();
  await expect(rows(dialog, 'Your answers')).toHaveCount(3);
  await expect(rows(dialog, 'Still needed')).toHaveText([
    new RegExp(`${RULE_QUESTION.replace('?', '\\?')}Sets a rule`),
  ]);
  await expect(dialog.getByRole('button', { name: /Take the recommendation/ })).toHaveCount(0);
  await expect(heading(dialog, 'Your answers so far')).toBeVisible();
  await expectAxeClean(page, 'after taking the recommendation', { include: '.dlg' });
  await shoot(page, 'taken');

  // Closing halfway: Send these now sends the three answers; the rule stays open.
  await dialog.getByRole('button', { name: 'Send these now' }).click();
  await expect(toast(page, 'Sent. The agent has your answers.')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(await agentAnswers()).toEqual(Array(3).fill('Chose: In the URL (the recommended option)'));
  const set = (await (await page.request.get('/api/items/RCP-1/questions')).json()) as {
    set: { questions: { text: string; answer: unknown }[]; unsent: number };
  };
  expect(set.set.questions.map((q) => [q.text, q.answer])).toEqual([[RULE_QUESTION, null]]);
  expect(set.set.unsent).toBe(0);
});

test('Change on an answer the agent has says so before the change, and that the agent is told', async ({
  ownerPage: page,
}) => {
  await claim('RCP-1');
  await ask('RCP-1', FIRST);
  await ask('RCP-1', SECOND);
  const dialog = await openWindow(page);
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(heading(dialog, SECOND)).toBeFocused();
  await page.keyboard.press('Escape');
  await page.goto('/needs-you');
  await page.getByRole('button', { name: 'Send these now' }).click();
  await expect(toast(page, 'Sent. The agent has your answers.')).toBeVisible();
  expect(await agentAnswers()).toEqual(['Chose: In the URL (the recommended option)']);

  // The epic's answers open the window on it; the step says the agent has it first.
  await page.goto('/items/RCP-1?tab=details');
  await page
    .locator('[data-section="your-answers"]')
    .getByRole('button', { name: `Change: ${FIRST}` })
    .click();
  const window = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  await expect(heading(window, FIRST)).toBeFocused();
  await expect(window).toContainText('The agent already has this answer');
  await expect(window).toContainText(
    'If you change it, the agent is told and the earlier decision is marked as replaced.',
  );
  await expectAxeClean(page, 'a change the agent is told of', { include: '.dlg' });
  await window.getByRole('radio', { name: /In this browser/ }).check();
  await window.getByRole('button', { name: 'Change my answer' }).click();
  await expect(toast(page, 'Changed. The agent is told.')).toBeVisible();
  // Back on the last page, with the changed answer.
  await expect(heading(window, 'Your answers so far')).toBeFocused();
  await expect(rows(window, 'Your answers')).toHaveText([
    new RegExp(`${FIRST.replace('?', '\\?')}In this browser`),
  ]);
});

test('the last page fits 375 pixels', async ({ ownerPage: page }) => {
  await askFour();
  await page.setViewportSize({ width: 375, height: 800 });
  const dialog = await openWindow(page);
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(heading(dialog, SECOND)).toBeFocused();
  await dialog.getByRole('combobox', { name: 'Go to' }).selectOption({ label: 'Your answers' });
  await expect(heading(dialog, 'Your answers so far')).toBeFocused();
  await expect(
    dialog.getByRole('button', { name: 'Take the recommendation for 3 of these' }),
  ).toBeVisible();
  await expectFits(page);
  await expectAxeClean(page, 'the last page at 375 pixels', { include: '.dlg' });
  await shoot(page, 'narrow');
});
