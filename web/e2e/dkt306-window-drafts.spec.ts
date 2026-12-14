/**
 * What the owner typed in the questions window stays, and the window works in a
 * narrow page (DKT-667, epic DKT-306; UI_SPEC §6.3): back, skip, close and a
 * reload halfway; a question that closed; a permission; the menu below 820
 * pixels with touch-like and keyboard use; axe in both themes at 375 pixels.
 * All content is synthetic.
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
    await page.screenshot({ path: join(out, `dkt667-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'What happens to a shared plan when its maker leaves?';
const THIRD = 'Which nutrition figure does the summary card show first?';
const PERMISSION = 'May I apply the reviewed change to the shared sample data once?';
const NOTE = 'Add a note (optional)';
const INSTEAD = 'What do you want instead? (optional)';
/** One long word, the widest thing a question can hold. */
const LONG_WORD = `synthetic/${'meal-plan-'.repeat(12)}end`;

let codex: McpAgent;
let runs: Record<string, string>;
let asked: Record<string, string>;
const ask = async (id: string, question: string, more: Record<string, unknown> = {}) => {
  const reply = await codex.call('ask_owner', {
    id,
    run_id: runs[id],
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
const claim = async (id: string) => {
  const claimed = await codex.call('claim_lead', { id, agent_label: 'e2e-667' });
  expect(claimed.isError, claimed.text).toBe(false);
  runs[id] = claimed.structured.run_id as string;
};

test.beforeEach(async () => {
  await resetSeededContainer();
  runs = {};
  asked = {};
  codex = await connectAgent('codex');
  await claim('RCP-1');
  await claim('RCP-17');
});
test.afterEach(async () => {
  await codex.close();
});

async function askThree() {
  await ask('RCP-17', FIRST);
  await ask('RCP-1', SECOND);
  await ask('RCP-1', THIRD);
}
async function askPermission() {
  const grant = {
    project: 'RCP',
    scope: { kind: 'item', id: 'RCP-17' },
    descendants: [],
    operation: 'apply_migration',
    target: LONG_WORD,
    environment: 'dev',
    role: 'agent',
    required_outcome: 'Apply the reviewed change once.',
    red_lines: [{ operation: 'drop_database' }],
    delegated_choices: [],
    owner_only_choices: ['rollback_migration'],
    max_uses: 1,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  };
  await ask('RCP-17', PERMISSION, {
    details: LONG_WORD,
    options: [
      {
        label: 'Approve one use',
        description: 'Allow one bounded change.',
        consequences: 'The agent may do it once.',
        recommended: true,
      },
      {
        label: 'Do not apply',
        description: 'Leave the sample data as it is.',
        consequences: 'No permission is given.',
      },
    ],
    gap: {
      kind: 'action',
      operation: grant.operation,
      target: grant.target,
      environment: grant.environment,
      role: grant.role,
      uncovered_field: 'exact_grant',
    },
    proposed_grant: { approve_option: 'Approve one use', grant },
  });
}

const windowOf = (page: Page) => page.getByRole('dialog', { name: /^Questions on RCP-1 / });
const question = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const inList = (dialog: Locator, name: string) =>
  dialog.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name });
const menuOf = (dialog: Locator) => dialog.getByRole('combobox', { name: 'Go to' });
const kept = (page: Page) =>
  page.evaluate(() =>
    Object.keys(sessionStorage).filter((key) => key.startsWith('docket.question-answer.')),
  );
/** *Answer* on the first question's row in Overview. */
async function open(page: Page) {
  await page.goto('/');
  await page
    .locator('[data-row="question"][data-item="RCP-17"]')
    .getByRole('button', { name: /^Answer/ })
    .click();
  return windowOf(page);
}

/** The window and its buttons are on screen, and nothing in it scrolls sideways. */
async function expectFits(page: Page) {
  const box = (await page.locator('.dlg').boundingBox())!;
  const size = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  for (const button of await page.locator('.dlg > header button, .dlg > footer button').all())
    await expect(button).toBeInViewport({ ratio: 1 });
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

test('going back, skipping, closing and a reload halfway keep what was picked and typed', async ({
  ownerPage: page,
}) => {
  await askThree();
  let dialog = await open(page);
  await expect(question(dialog, FIRST)).toBeFocused();
  await dialog.getByRole('radio', { name: /In this browser/ }).check();
  await dialog.getByLabel(NOTE).fill('Keep it simple.');
  await dialog.getByRole('button', { name: 'Skip for now' }).click();
  await expect(question(dialog, SECOND)).toBeFocused();
  await expect(dialog.getByLabel(NOTE)).toHaveValue('');
  await dialog.getByRole('radio', { name: /None of these/ }).check();
  await dialog.getByLabel(INSTEAD).fill('Ask the others.');
  await dialog.getByRole('button', { name: 'Back' }).click();
  await expect(dialog.getByLabel(NOTE)).toHaveValue('Keep it simple.');
  await expect(dialog.getByRole('radio', { name: /In this browser/ })).toBeChecked();

  // Closing it and a reload.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.reload();
  dialog = await open(page);
  await expect(dialog.getByLabel(NOTE)).toHaveValue('Keep it simple.');
  await expect(dialog.getByRole('radio', { name: /In this browser/ })).toBeChecked();
  await inList(dialog, SECOND).click();
  await expect(dialog.getByLabel(INSTEAD)).toHaveValue('Ask the others.');

  // A reload with the window open, and a question withdrawn meanwhile.
  await inList(dialog, THIRD).click();
  await dialog.getByLabel(NOTE).fill('Calories.');
  expect(await kept(page)).toHaveLength(3);
  const withdrawn = await codex.call('withdraw_decision', {
    run_id: runs['RCP-1'],
    question_id: asked[THIRD],
    reason: 'The card shows no figure any more.',
  });
  expect(withdrawn.isError, withdrawn.text).toBe(false);
  dialog = await open(page);
  await expect(question(dialog, FIRST)).toBeFocused();
  await expect(inList(dialog, THIRD)).toHaveCount(0);
  expect((await kept(page)).sort()).toEqual(
    [asked[FIRST], asked[SECOND]].map((id) => `docket.question-answer.${id}`).sort(),
  );

  // Saving sends what was kept and clears it.
  const body = page.waitForRequest(/\/api\/questions\/[^/]+\/answer$/);
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  expect((await body).postDataJSON()).toMatchObject({
    option: 'In this browser',
    note: 'Keep it simple.',
  });
  await expect(question(dialog, SECOND)).toBeFocused();
  expect(await kept(page)).toEqual([`docket.question-answer.${asked[SECOND]}`]);

  // One question is left, so today's form opens, with the same text.
  await page.keyboard.press('Escape');
  await page.goto('/items/RCP-1');
  await page
    .getByRole('button', { name: /^Answer/ })
    .first()
    .click();
  const form = page.getByRole('dialog', { name: SECOND });
  await expect(form.getByLabel('Your answer', { exact: true })).toHaveValue('Ask the others.');
});

test('a permission keeps its text and limits after a reload, and one press approves nothing', async ({
  ownerPage: page,
}) => {
  await askPermission();
  await ask('RCP-1', SECOND);
  let dialog = await open(page);
  await dialog.getByRole('radio', { name: /Approve one use/ }).check();
  await dialog.getByRole('button', { name: 'Edit details' }).click();
  await dialog.getByRole('textbox', { name: 'Exact target' }).fill('synthetic-sample');
  await dialog.getByLabel(NOTE).fill('Only today.');
  await page.reload();

  dialog = await open(page);
  await expect(dialog.getByLabel(NOTE)).toHaveValue('Only today.');
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'Pick one of the choices first.' }),
  ).toBeVisible();
  await expect(question(dialog, PERMISSION)).toBeVisible();
  await dialog.getByRole('radio', { name: /Approve one use/ }).check();
  await expect(dialog.locator('.q-grant-summary')).toContainText('synthetic-sample');
});

test('below 820 pixels the list is a menu, with the pointer and with the keyboard alone', async ({
  ownerPage: page,
}) => {
  await askThree();
  await page.setViewportSize({ width: 820, height: 900 });
  const dialog = await open(page);
  await expect(inList(dialog, SECOND)).toBeVisible();
  await expect(menuOf(dialog)).toBeHidden();
  await expectFits(page);

  // The page gets narrower while the list has the focus: it doesn't end up nowhere.
  await inList(dialog, FIRST).focus();
  await page.setViewportSize({ width: 819, height: 900 });
  await expect(menuOf(dialog)).toBeVisible();
  await expect(dialog.getByRole('navigation', { name: 'Questions' })).toBeHidden();
  await expect(question(dialog, FIRST)).toBeFocused();
  await expectFits(page);

  await dialog.getByRole('button', { name: 'Skip for now' }).click();
  await expect(menuOf(dialog).locator('option')).toHaveText([
    `1. ${FIRST} (Skipped)`,
    `2. ${SECOND}`,
    `3. ${THIRD}`,
    'Your answers',
  ]);
  await menuOf(dialog).selectOption({ label: 'Your answers' });
  await expect(question(dialog, 'Your answers so far')).toBeFocused();

  // With the keyboard: to the menu, through it and on to the question. The focus stays inside.
  const inside = () => dialog.evaluate((el) => el.contains(document.activeElement));
  const tabTo = async (target: Locator, key = 'Tab') => {
    for (let i = 0; i < 25; i += 1) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press(key);
      expect(await inside()).toBe(true);
    }
    await expect(target).toBeFocused();
  };
  await tabTo(menuOf(dialog), 'Shift+Tab');
  await page.keyboard.press('ArrowUp');
  await expect(question(dialog, THIRD)).toBeVisible();
  await expect(menuOf(dialog)).toBeFocused();
  await expect(dialog.getByRole('status')).toHaveText('Question 3 of 3');
  await page.keyboard.press('ArrowUp');
  await expect(question(dialog, SECOND)).toBeVisible();
  await expect(menuOf(dialog)).toBeFocused();
  await tabTo(dialog.getByLabel(NOTE));
  await page.keyboard.type('By keyboard.');
  await page.keyboard.press('Control+Enter');
  await expect(question(dialog, THIRD)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('at 375 pixels nothing scrolls sideways and every button can be reached', async ({
  ownerPage: page,
}) => {
  await askPermission();
  await ask('RCP-1', `${SECOND} ${LONG_WORD}`, { context: `${LONG_WORD}\n`.repeat(5) });
  await ask('RCP-1', THIRD);
  await page.setViewportSize({ width: 375, height: 667 });
  const dialog = await open(page);

  // A permission with its limits open is the widest step.
  await expect(question(dialog, PERMISSION)).toBeFocused();
  await dialog.getByRole('radio', { name: /Approve one use/ }).check();
  await dialog.getByRole('button', { name: 'Edit details' }).click();
  await dialog.getByText('Technical details').click();
  await expectFits(page);
  await expectAxeClean(page, 'a permission at 375 px', { include: '.dlg' });

  await menuOf(dialog).selectOption({ index: 1 });
  await expect(question(dialog, `${SECOND} ${LONG_WORD}`)).toBeFocused();
  await dialog.getByRole('button', { name: 'Show all' }).click();
  await dialog.getByText('Technical details').click();
  await expectFits(page);

  await menuOf(dialog).selectOption({ index: 2 });
  await expectFits(page);
  await expectAxeClean(page, 'a question at 375 px', { include: '.dlg' });
  await shoot(page, 'question-375');
  await dialog.getByRole('radio', { name: /None of these/ }).check();
  await dialog.getByLabel(INSTEAD).fill('Let me choose for each card.');
  await shoot(page, 'none-of-these-375');

  // What the window says about a save never covers its buttons.
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  const saved = page.locator('.toast').filter({ hasText: 'Answer saved.' });
  await expect(saved).toBeVisible();
  await expect(question(dialog, PERMISSION)).toBeFocused();
  await expectFits(page);
  for (const name of ['Back', 'Skip for now', 'Save and next', 'Close'])
    await dialog.getByRole('button', { name, exact: true }).click({ trial: true, timeout: 2_000 });
  await menuOf(dialog).click({ trial: true, timeout: 2_000 });
  await shoot(page, 'after-save-375');
  await menuOf(dialog).selectOption({ label: 'Your answers' });
  await expectFits(page);
  await expectAxeClean(page, 'the last page at 375 px', { include: '.dlg' });

  // Lying down, the question still has room.
  await page.setViewportSize({ width: 667, height: 375 });
  await menuOf(dialog).selectOption({ index: 0 });
  await expectFits(page);
  expect(
    (await dialog.getByRole('region', { name: 'Question' }).boundingBox())!.height,
  ).toBeGreaterThan(100);
});
