/**
 * How far an answer reaches, and a rule's own step (DKT-653, epic DKT-306;
 * UI_SPEC §6.3, questions window): each reach in the window, a rule for the project and for
 * every project, *Only this epic*, a question from before reaches were
 * recorded, and the rule step with the keyboard alone. Axe in both themes at
 * 1440 x 900. All content is synthetic.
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
test.describe.configure({ timeout: 60_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt653-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const TICKET = 'Where does the planner keep the week you were looking at?';
const EPIC = 'Who may change a shared meal plan?';
const PROJECT = 'Should everything people delete in the recipe app be kept for 30 days?';
const ALL = 'Should every project show amounts per serving?';
const RULE = 'Anything a person deletes can be restored for 30 days.';
const ALL_RULE = 'Amounts are shown per serving in every project.';

let codex: McpAgent;
let runs: Record<string, string>;
const ask = async (id: string, question: string, more: Record<string, unknown> = {}) => {
  const asked = await codex.call('ask_owner', {
    id,
    ...(runs[id] ? { run_id: runs[id] } : {}),
    ...askForm(question),
    ...more,
  });
  expect(asked.isError, asked.text).toBe(false);
  return asked.structured.question_id as string;
};
const claim = async (id: string) => {
  const claimed = await codex.call('claim_lead', { id, agent_label: 'e2e-653' });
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

const question = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
const reachGroup = (dialog: Locator) =>
  dialog.getByRole('group', { name: 'How far should your answer reach?' });

/** The window is on screen with its buttons, and neither the page nor the step scrolls sideways. */
async function expectFits(page: Page) {
  const box = (await page.locator('.dlg').boundingBox())!;
  const size = page.viewportSize()!;
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  for (const button of await page.locator('.dlg > footer button').all())
    await expect(button).toBeInViewport();
  expect(
    await page.evaluate(() => ({
      page: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      step:
        document.querySelector('.qw-page')!.scrollWidth >
        document.querySelector('.qw-page')!.clientWidth,
    })),
  ).toEqual({ page: false, step: false });
}

/** Four questions on the epic RCP-1: one per reach. */
async function askEachReach() {
  await claim('RCP-1');
  await ask('RCP-17', TICKET, { reach: 'ticket' });
  await ask('RCP-1', EPIC, { reach: 'epic' });
  await ask('RCP-1', PROJECT, { reach: 'project', rule: { text: RULE } });
  return ask('RCP-1', ALL, { reach: 'all', rule: { text: ALL_RULE } });
}

async function openWindow(page: Page) {
  await page.goto('/');
  await page
    .locator('[data-row="question"][data-item="RCP-17"]')
    .getByRole('button', { name: /^Answer/ })
    .click();
  return page.getByRole('dialog', { name: /^Questions on RCP-1 / });
}

test('each reach in the window, a rule for the project and for every project, and Only this epic', async ({
  ownerPage: page,
}) => {
  const all = await askEachReach();
  const dialog = await openWindow(page);
  const meta = dialog.locator('.qw-meta');

  await expect(question(dialog, TICKET)).toBeFocused();
  await expect(meta.getByText('Applies to this ticket only')).toBeVisible();
  await expectFits(page);
  await shoot(page, 'reach-ticket');
  await dialog.getByRole('button', { name: 'Save and next' }).click();

  await expect(question(dialog, EPIC)).toBeFocused();
  await expect(meta.getByText('Applies to this epic only')).toBeVisible();
  await shoot(page, 'reach-epic');
  await dialog.getByRole('button', { name: 'Save and next' }).click();

  // A rule for the project: the rule, what it affects and what it replaces come first.
  await expect(question(dialog, PROJECT)).toBeFocused();
  const notice = dialog.locator('.qw-rule');
  await expect(notice).toContainText('This sets a rule for everything in Recipe App');
  await expect(notice).toContainText(`The rule: ${RULE}`);
  await expect(notice.getByRole('listitem')).toHaveText([
    '2 epics being planned or built now: RCP-1 Meal planning MVP, RCP-2 Pantry',
    'Every later ticket in Recipe App',
  ]);
  await expect(notice).toContainText('It replaces: No earlier decision. The rule is new.');
  const above = await notice.evaluate(
    (el, heading) => !!(el.compareDocumentPosition(heading!) & Node.DOCUMENT_POSITION_FOLLOWING),
    await question(dialog, PROJECT).elementHandle(),
  );
  expect(above).toBe(true);
  await expect(meta.getByText('Sets a rule for everything in Recipe App')).toBeVisible();
  // Nothing is picked: Save asks for a choice first.
  const choices = dialog.getByRole('group', { name: 'Your choice' });
  for (const radio of await choices.getByRole('radio').all()) await expect(radio).not.toBeChecked();
  await expect(
    reachGroup(dialog).getByRole('radio', { name: 'Everything in Recipe App' }),
  ).toBeChecked();
  await expectFits(page);
  await expectAxeClean(page, 'a rule step', { include: '.dlg' });
  await shoot(page, 'rule-project');
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'Pick one of the choices first.' }),
  ).toBeVisible();
  await expect(question(dialog, PROJECT)).toBeVisible();
  // Two presses: a choice, then save.
  await choices.getByRole('radio', { name: /In the URL/ }).click();
  await dialog.getByRole('button', { name: 'Save and next' }).click();

  // A rule for every project lists every project's open epics, also DOC-10.
  await expect(question(dialog, ALL)).toBeFocused();
  await expect(dialog.locator('.qw-rule')).toContainText('This sets a rule for every project');
  await expect(dialog.locator('.qw-rule').getByRole('listitem').first()).toHaveText(
    // The seed's other projects have open epics too; those of RCP come first.
    /^\d+ epics being planned or built now: RCP-1 Meal planning MVP, RCP-2 Pantry, DOC-10 API reference/,
  );
  await shoot(page, 'rule-all');
  // Only this epic: no rule, and the step says so.
  await dialog
    .getByRole('group', { name: 'Your choice' })
    .getByRole('radio', { name: /In the URL/ })
    .click();
  await reachGroup(dialog).getByRole('radio', { name: 'Only this epic' }).click();
  await expect(dialog.locator('.qw-rule')).toHaveCount(0);
  await expect(dialog.getByText('You limited this to this epic')).toBeVisible();
  await expect(meta.getByText('Applies to this epic only')).toBeVisible();
  await expect(meta.getByText(/^Sets a rule/)).toBeHidden();
  await expectFits(page);
  await expectAxeClean(page, 'Only this epic', { include: '.dlg' });
  await shoot(page, 'only-this-epic');
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(question(dialog, 'You answered everything that is needed now')).toBeFocused();

  const read = await page.request.get(`/api/items/RCP-1/questions?open=${all}`);
  const { set } = (await read.json()) as {
    set: { questions: { id: string; answer: { reach: string } | null }[] };
  };
  expect(set.questions.find((q) => q.id === all)!.answer!.reach).toBe('epic');
});

test('a question from before reaches were recorded says so', async ({ ownerPage: page }) => {
  await claim('RCP-1');
  await ask('RCP-1', EPIC, { reach: 'epic' });
  await ask('RCP-1', TICKET, { reach: 'epic' });
  // Docket stores no reach on a question asked before DKT-647; the read says null.
  await page.route('**/api/items/*/questions*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      set: { questions: { text: string; reach: string | null }[] };
    };
    for (const q of body.set.questions) if (q.text === EPIC) q.reach = null;
    await route.fulfill({ response, json: body });
  });
  await page.goto('/');
  // Each question has its own row (DKT-659): open the first one's.
  await page
    .locator('[data-row="question"][data-item="RCP-1"]')
    .filter({ hasText: EPIC })
    .getByRole('button', { name: /^Answer/ })
    .click();
  const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  await dialog
    .getByRole('navigation', { name: 'Questions' })
    .getByRole('button', { name: EPIC })
    .click();
  await expect(question(dialog, EPIC)).toBeFocused();
  await expect(dialog.locator('.qw-meta')).toContainText('Reach not recorded');
  await expect(dialog.locator('.qw-meta')).toContainText(
    'The agent asked this before Docket recorded how far an answer reaches. Your answer is kept on RCP-1.',
  );
  await expectAxeClean(page, 'reach not recorded', { include: '.dlg' });
  await shoot(page, 'reach-not-recorded');
});

test('the rule step with the keyboard alone: a choice, then Only this epic, then save', async ({
  ownerPage: page,
}) => {
  await claim('RCP-1');
  await ask('RCP-1', EPIC, { reach: 'epic' });
  const rule = await ask('RCP-1', PROJECT, { reach: 'project', rule: { text: RULE } });
  await page.goto('/');
  const opener = page
    .locator('[data-row="question"][data-item="RCP-1"]')
    .filter({ hasText: EPIC })
    .getByRole('button', { name: /^Answer/ });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  await dialog
    .getByRole('navigation', { name: 'Questions' })
    .getByRole('button', { name: PROJECT })
    .focus();
  await page.keyboard.press('Enter');
  await expect(question(dialog, PROJECT)).toBeFocused();
  await expect(dialog.getByRole('status')).toHaveText('Question 2 of 2');

  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 30; i += 1) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    await expect(target).toBeFocused();
  };
  // Nothing is picked, so Tab reaches the first choice; Space picks it.
  const first = dialog.getByRole('group', { name: 'Your choice' }).getByRole('radio').first();
  await tabTo(first);
  await page.keyboard.press('Space');
  await expect(first).toBeChecked();
  // The reach as asked is picked; the arrow keys move to Only this epic.
  const asked = reachGroup(dialog).getByRole('radio', { name: 'Everything in Recipe App' });
  await tabTo(asked);
  await page.keyboard.press('ArrowDown');
  const epicOnly = reachGroup(dialog).getByRole('radio', { name: 'Only this epic' });
  await expect(epicOnly).toBeChecked();
  await expect(epicOnly).toBeFocused();
  await expect(dialog.getByText('You limited this to this epic')).toBeVisible();
  await tabTo(dialog.getByRole('button', { name: 'Save and next' }));
  await page.keyboard.press('Enter');
  await expect(question(dialog, EPIC)).toBeFocused();

  const read = await page.request.get(`/api/items/RCP-1/questions?open=${rule}`);
  const { set } = (await read.json()) as {
    set: { questions: { id: string; answer: { reach: string } | null }[] };
  };
  expect(set.questions.find((q) => q.id === rule)!.answer!.reach).toBe('epic');
});
