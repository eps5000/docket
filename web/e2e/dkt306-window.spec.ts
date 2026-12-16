/**
 * The questions window (DKT-651, epic DKT-306; UI_SPEC §6.3): four questions of
 * an epic and its tickets, answered one at a time with the mouse and with the
 * keyboard alone; a lost connection; one question; and the switch off. Axe in
 * both themes at 1440 x 900. All content is synthetic.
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
test.describe.configure({ timeout: 60_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt651-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'What happens to a shared plan when its maker leaves?';
const THIRD = 'Where does the planner keep the week you were looking at?';
const FOURTH = 'Which nutrition figure does the summary card show first?';
const LONG_CONTEXT =
  'People can send a meal plan to someone else. Nothing says yet whether the other person can only read it, or also change it. ' +
  'A couple shares one plan and both add to it during the week. A parent sends a plan to a child who shops and should not remove meals. ' +
  'Flatmates keep one plan for the whole flat. Some people send a plan once, to someone they hardly know. ' +
  'The first three need more than reading, and the last one needs reading only.';

let codex: McpAgent;
let runs: Record<string, string>;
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
const claim = async (id: string) => {
  const claimed = await codex.call('claim_lead', { id, agent_label: 'e2e-651' });
  expect(claimed.isError, claimed.text).toBe(false);
  runs[id] = claimed.structured.run_id as string;
};

test.beforeEach(async () => {
  await resetSeededContainer();
  runs = {};
  codex = await connectAgent('codex');
});
test.afterEach(async () => {
  await codex.close();
});

/** Four questions on the ticket RCP-17, its epic RCP-1 (two) and the ticket RCP-16. */
async function askFour() {
  await claim('RCP-1');
  await ask('RCP-17', FIRST, { context: LONG_CONTEXT, details: 'Tickets RCP-14 and RCP-22.' });
  await ask('RCP-1', SECOND);
  await ask('RCP-1', THIRD);
  await ask('RCP-16', FOURTH);
}

/** *Answer* on the row of the first question, where the owner starts. */
async function openOverview(page: Page) {
  await page.goto('/');
  return page
    .locator('[data-row="question"][data-item="RCP-17"]')
    .getByRole('button', { name: /^Answer/ });
}

const toast = (page: Page, text: string) => page.locator('.toast').filter({ hasText: text });
const question = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const inList = (dialog: Locator, name: string) =>
  dialog.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name });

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
    await page.evaluate(() => {
      const wide = (el: Element) => el.scrollWidth > el.clientWidth;
      return {
        page: wide(document.documentElement),
        step: wide(document.querySelector('.qw-page')!),
        list: [...document.querySelectorAll('.qw-list')].some(wide),
      };
    }),
  ).toEqual({ page: false, step: false, list: false });
}

test('four questions with the mouse: the list, Save and next, None of these, Skip, a lost connection, Undo', async ({
  ownerPage: page,
}) => {
  await askFour();
  const opener = await openOverview(page);
  await opener.click();

  const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  await expect(question(dialog, FIRST)).toBeFocused();
  await expect(dialog).toContainText('Question 1 of 4 · 0 of 4 needed now answered');
  for (const text of [FIRST, SECOND, THIRD, FOURTH])
    await expect(inList(dialog, text)).toBeInViewport();
  await expect(dialog.getByText('Why this matters')).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /In the URL/ })).toBeChecked();
  await expectFits(page);
  await expectAxeClean(page, 'questions window', { include: '.dlg' });
  await shoot(page, 'first-question');

  // A long background opens in place.
  const background = dialog.getByText(LONG_CONTEXT);
  const short = (await background.boundingBox())!.height;
  await dialog.getByRole('button', { name: 'Show all' }).click();
  expect((await background.boundingBox())!.height).toBeGreaterThan(short);
  await dialog.getByRole('button', { name: 'Show less' }).click();

  // With no connection the answer stays, and nothing shows as saved.
  await dialog.getByRole('radio', { name: /In this browser/ }).check();
  await dialog.getByLabel('Add a note (optional)').fill('Keep it simple.');
  await page.route('**/api/questions/*/answer', (route) => route.abort('connectionfailed'));
  const save = dialog.getByRole('button', { name: 'Save and next' });
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Docket can’t be reached, so this answer isn’t saved',
  );
  await expect(dialog.getByRole('alert')).toBeInViewport();
  await expect(save).toBeFocused();
  await expect(dialog.getByRole('radio', { name: /In this browser/ })).toBeChecked();
  await expect(dialog.getByLabel('Add a note (optional)')).toHaveValue('Keep it simple.');
  await expect(inList(dialog, FIRST)).not.toContainText('Answered');
  await expectAxeClean(page, 'an answer that is not saved', { include: '.dlg' });
  await page.unroute('**/api/questions/*/answer');

  // A double click saves this answer once, and doesn't answer the next question.
  const saves: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/questions\/[^/]+\/answer$/.test(request.url())) saves.push(request.url());
  });
  await save.dblclick();
  await expect(question(dialog, SECOND)).toBeFocused();
  await expect(inList(dialog, FIRST)).toContainText('Answered');
  await expect(dialog).toContainText('Question 2 of 4 · 1 of 4 needed now answered');
  expect(saves).toHaveLength(1);

  await dialog.getByRole('radio', { name: /None of these/ }).check();
  await dialog
    .getByLabel('What do you want instead? (optional)')
    .fill('Ask the others who takes over.');
  await expectAxeClean(page, 'None of these', { include: '.dlg' });
  await dialog.getByRole('button', { name: 'Skip for now' }).scrollIntoViewIfNeeded();
  await shoot(page, 'none-of-these');
  await save.click();
  await expect(question(dialog, THIRD)).toBeFocused();

  await dialog.getByRole('button', { name: 'Skip for now' }).click();
  await expect(question(dialog, FOURTH)).toBeFocused();
  await expect(inList(dialog, THIRD)).toContainText('Skipped');
  await shoot(page, 'list');
  await save.click();
  await expect(question(dialog, 'Your answers so far')).toBeFocused();
  // DKT-652: the last page lists what is left.
  await expect(dialog.getByRole('list', { name: 'Still needed' })).toContainText(THIRD);
  await expectAxeClean(page, 'the last page', { include: '.dlg' });

  // Undo takes the last answer back, also in the open window.
  await toast(page, 'Answer saved.').last().getByRole('button', { name: 'Undo' }).click();
  await expect(inList(dialog, FOURTH)).not.toContainText('Answered');

  // An answered question shows its answer.
  await inList(dialog, FIRST).click();
  await expect(dialog).toContainText('Chose: In this browser. Note: Keep it simple.');
  await expectAxeClean(page, 'an answered question', { include: '.dlg' });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page, 'Your answers are saved.')).toBeVisible();

  // The agent reads that none of its choices was picked.
  const item = (await (await page.request.get('/api/items/RCP-1/questions')).json()) as {
    set: { questions: { text: string; answer: unknown }[] };
  };
  // DKT-652: the saved answers that wait to be sent are in the set too.
  expect(item.set.questions.filter((q) => !q.answer).map((q) => q.text)).toEqual([THIRD, FOURTH]);
});

test('four questions with the keyboard alone: each step moves the focus to the question and says so', async ({
  ownerPage: page,
}) => {
  await askFour();
  const opener = await openOverview(page);
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  const status = dialog.getByRole('status');
  await expect(question(dialog, FIRST)).toBeFocused();
  await expect(status).toHaveText('Question 1 of 4');

  /** Tab until `target` has the focus; the focus never leaves the window. */
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 25; i += 1) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    await expect(target).toBeFocused();
  };

  // Another choice, with a note; Ctrl+Enter saves.
  await tabTo(dialog.getByRole('radio', { name: /In the URL/ }));
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('radio', { name: /In this browser/ })).toBeChecked();
  await tabTo(dialog.getByLabel('Add a note (optional)'));
  await page.keyboard.type('Keep it simple.');
  await page.keyboard.press('Control+Enter');
  await expect(question(dialog, SECOND)).toBeFocused();
  await expect(status).toHaveText('Question 2 of 4');

  // Enter on the recommendation saves too.
  await tabTo(dialog.getByRole('radio', { name: /In the URL/ }));
  await page.keyboard.press('Enter');
  await expect(question(dialog, THIRD)).toBeFocused();
  await expect(status).toHaveText('Question 3 of 4');

  await tabTo(dialog.getByRole('button', { name: 'Back' }));
  await page.keyboard.press('Enter');
  await expect(question(dialog, SECOND)).toBeFocused();
  await expect(dialog).toContainText('You already answered this');
  await tabTo(dialog.getByRole('button', { name: 'Next question' }));
  await page.keyboard.press('Enter');
  await expect(question(dialog, THIRD)).toBeFocused();

  await tabTo(dialog.getByRole('button', { name: 'Skip for now' }));
  await page.keyboard.press('Enter');
  await expect(question(dialog, FOURTH)).toBeFocused();
  await tabTo(dialog.getByRole('button', { name: 'Save and next' }));
  await page.keyboard.press('Enter');
  await expect(question(dialog, 'Your answers so far')).toBeFocused();
  await expect(status).toHaveText('Your answers');

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // The button is gone with its question, so the page has the focus, a frame after the
  // window closes (QuestionWindowHost).
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test('one question looks as it does today', async ({ ownerPage: page }) => {
  await claim('DOC-5');
  await ask('DOC-5', THIRD);
  await page.goto('/items/DOC-5');
  const opener = page.locator('[data-banner="question"]').getByRole('button', { name: /^Answer/ });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: THIRD });
  await expect(dialog.getByRole('radio', { name: /In the URL/ })).toBeFocused();
  await expect(dialog.getByRole('radio', { name: /Something else/ })).toBeVisible();
  // DKT-608 adds Let's discuss to the footer; nothing else changes.
  await expect(dialog.getByRole('button')).toHaveText([
    '',
    '',
    'Let’s discuss',
    'Cancel',
    'Send answer',
  ]);
  await shoot(page, 'one-question');
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await opener.click();
  await dialog.getByRole('button', { name: 'Send answer' }).click();
  await expect(toast(page, 'Answer posted to DOC-5. Delivery is pending.')).toBeVisible();
});

test('with several questions switched off, Answer opens today’s form without an error', async ({
  ownerPage: page,
}) => {
  await askFour();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  // What the server answers while the switch is off (server/src/domain/questions/set.ts):
  // the questions, which can't be answered together. DKT-668 opened the read to it.
  await page.route('**/api/items/*/questions*', async (route) => {
    const response = await route.fetch();
    const { set } = await response.json();
    await route.fulfill({
      response,
      json: { set: { ...set, can: { ...set.can, several: false, discuss: false }, unsent: 0 } },
    });
  });
  await (await openOverview(page)).click();
  const dialog = page.getByRole('dialog', { name: FIRST });
  await expect(dialog.getByRole('button', { name: 'Send answer' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Something else/ })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /None of these/ })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Questions' })).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});
