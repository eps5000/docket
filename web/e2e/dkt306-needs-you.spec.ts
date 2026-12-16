/**
 * One entry per epic for its questions (DKT-659, epic DKT-306; UI_SPEC §6.1,
 * §6.3): Needs you counts each question needed now and lists what can wait and
 * what is discussed apart; a partly answered entry offers *Send these now* and
 * *Continue*; Needs you, the epic header and the ticket page open the same
 * window with the same words. Axe in both themes at 1440 x 900. All content is
 * synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { execFileSync } from 'node:child_process';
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
import { assertDisposable, CONTAINER } from './fixtures/container';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();
// Each test resets the sample data first, which takes a few seconds.
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt659-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'Where does the planner keep the week you were looking at?';
const LATER = 'Which paper sizes must a printed plan fit?';
const TALK = 'Should the week stay after a sign-out?';

let codex: McpAgent;
let run: string;
const asked: Record<string, string> = {};
const ask = async (id: string, question: string) => {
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
  });
  expect(reply.isError, reply.text).toBe(false);
  asked[question] = reply.structured.question_id as string;
};

/** Stores what no screen starts yet (a discussion), as the server tests do. */
function sql(statements: string[]) {
  assertDisposable();
  const script =
    "const D=require('better-sqlite3');const db=new D('/data/docket.db');" +
    statements.map((s) => `db.prepare(${JSON.stringify(s)}).run();`).join('') +
    'db.close();';
  execFileSync('docker', ['exec', '-w', '/app/server', CONTAINER, 'node', '-e', script]);
}

test.beforeEach(async ({ page }) => {
  await resetSeededContainer();
  // The current server's routed Needs you, not the older fallback the fixture serves.
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
  codex = await connectAgent('codex');
  const claimed = await codex.call('claim_lead', { id: 'RCP-1', agent_label: 'e2e-659' });
  expect(claimed.isError, claimed.text).toBe(false);
  run = claimed.structured.run_id as string;
});
test.afterEach(async () => {
  await codex.close();
});

/** Two questions needed now (the epic and its ticket RCP-17), one that can wait and one in discussion. */
async function askFour() {
  await ask('RCP-1', FIRST);
  await ask('RCP-17', SECOND);
  await ask('RCP-1', LATER);
  await ask('RCP-17', TALK);
  const at = new Date().toISOString();
  sql([
    // RCP-22 can wait while RCP-12, which blocks it, hasn't started.
    "UPDATE items SET status = 'ready' WHERE id = 'RCP-12'",
    `UPDATE questions SET waits_for = 'RCP-22' WHERE id = '${asked[LATER]}'`,
    `UPDATE questions SET discussion_at = '${at}', discussion_text = 'Sign-outs first.' WHERE id = '${asked[TALK]}'`,
    `UPDATE packets SET discussion_at = '${at}' WHERE item_id = 'RCP-12' AND state = 'open'`,
  ]);
}

const entryOf = (page: Page) => page.locator('[data-row="question-entry"][data-item="RCP-1"]');
const windowOf = (page: Page) => page.getByRole('dialog', { name: /^Questions on RCP-1 / });
const question = (dialog: Locator, name: string) =>
  dialog.getByRole('heading', { level: 3, name, exact: true });
/** "N things to act on" in Overview: the same number as the badge and the tab title. */
const counted = async (page: Page) =>
  Number((await page.locator('[data-needs-you-count]').getAttribute('data-needs-you-count')) ?? 0);

test('Needs you: one entry counts the two questions needed now; what can wait and what is discussed are listed apart', async ({
  ownerPage: page,
}) => {
  await page.goto('/');
  await expect(page.locator('[data-card="for-you"]')).toBeVisible();
  const before = (await page.locator('[data-needs-you-count]').count()) ? await counted(page) : 0;
  await askFour();
  await page.reload();

  const entry = entryOf(page);
  await expect(entry).toHaveAttribute('data-count', '2');
  await expect(entry).toContainText('2 questions for you');
  await expect(entry.getByRole('listitem')).toHaveText([FIRST, SECOND]);
  await expect(entry).not.toContainText(LATER);
  await expect(entry).not.toContainText(TALK);
  await expect(page.locator('[data-row="question"][data-item="RCP-17"]')).toHaveCount(0);

  const later = page.locator('[data-section="can-wait"]');
  await expect(later.getByRole('heading', { name: 'Can wait · 1' })).toBeVisible();
  await expect(later).toContainText(LATER);
  await expect(later).toContainText(
    'Docket asks again when RCP-22 Share weekly plan link is next.',
  );
  const talk = page.locator('[data-section="discussed"]');
  await expect(talk.getByRole('heading', { name: 'In discussion · 2' })).toBeVisible();
  await expect(talk).toContainText(TALK);
  await expect(talk).toContainText('The work that needs the answer still waits.');
  await expect(talk.getByRole('link', { name: 'Open review' })).toBeVisible();
  await expect(talk.getByRole('button', { name: 'Answer after all' })).toBeVisible();

  // Two more things to act on, and the sample's RCP-12 review, now discussed, one
  // less: the same number in the heading, the badge and the tab title.
  await expect.poll(() => counted(page)).toBe(before + 2 - 1);
  await expect(page).toHaveTitle(`(${before + 1}) Docket`);

  // 1440 x 900: nothing scrolls sideways and the entry's buttons are in reach.
  await entry.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(entry.getByRole('button', { name: 'Answer the questions on RCP-1' })).toBeInViewport(
    { ratio: 1 },
  );
  expect((await entry.boundingBox())!.height).toBeLessThan(900);
  await expectAxeClean(page, 'one entry and the lists apart', {
    include: '[data-card="for-you"]',
  });
  await expectAxeClean(page, 'what can wait and what is discussed', {
    include: '[data-section="can-wait"]',
  });
  await expectAxeClean(page, 'what is discussed', { include: '[data-section="discussed"]' });
  await shoot(page, 'needs-you');

  // With the keyboard alone, Answer opens the window on the first question.
  await entry.getByRole('button', { name: 'Answer the questions on RCP-1' }).focus();
  await page.keyboard.press('Enter');
  const dialog = windowOf(page);
  await expect(question(dialog, FIRST)).toBeFocused();
  await expect(dialog).toContainText('Question 1 of');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // A question that can wait can still be answered now, in the same window.
  await later.getByRole('button', { name: 'Answer now' }).click();
  await expect(question(windowOf(page), LATER)).toBeFocused();
  await page.keyboard.press('Escape');
});

test('partly answered: the entry says how many are left and offers Send these now and Continue', async ({
  ownerPage: page,
}) => {
  await ask('RCP-1', FIRST);
  await ask('RCP-17', SECOND);
  await page.goto('/');
  const entry = entryOf(page);
  await entry.getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
  let dialog = windowOf(page);
  await expect(question(dialog, FIRST)).toBeFocused();
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(question(dialog, SECOND)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await expect(entry).toContainText('1 question left, 1 answered');
  await expect(entry).toContainText(
    'Your 1 answer is saved. The agent gets it together with the rest.',
  );
  await expect(entry.getByRole('listitem')).toHaveText([SECOND]);
  await expect(entry.getByRole('button', { name: 'Send these now' })).toBeVisible();
  await expectAxeClean(page, 'a partly answered entry', { include: '[data-card="for-you"]' });
  await shoot(page, 'partly-answered');

  // Continue opens the question that is left. Beside an answer that waits to be sent that
  // is the window, whose last page lists the answer and sends it (DKT-652).
  await entry.getByRole('button', { name: 'Continue the questions on RCP-1' }).click();
  dialog = windowOf(page);
  await expect(question(dialog, SECOND)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Send these now: the agent has the answer, and the one question left is today's row.
  await entry.getByRole('button', { name: 'Send these now' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'Sent. The agent has your answers.' }),
  ).toBeVisible();
  await expect(entry).toHaveCount(0);
  await expect(page.locator('[data-row="question"][data-item="RCP-17"]')).toContainText(SECOND);
});

test('the epic header and the ticket page show the entry in the same words and open the same window', async ({
  ownerPage: page,
}) => {
  await askFour();

  // The epic header: one row for the questions of the epic, which opens the window.
  await page.goto('/items/RCP-1');
  const header = page.locator('.epic-headline-page');
  const more = header.getByRole('button', { name: 'Show all' });
  if (await more.isVisible()) await more.click();
  const row = header.getByTestId('epic-owner-row').filter({ hasText: '2 questions for you' });
  await expect(row).toHaveCount(1);
  await expect(header.getByTestId('epic-owner-row').filter({ hasText: FIRST })).toHaveCount(0);
  await expectAxeClean(page, 'the epic header with one entry', { include: '.epic-headline-page' });
  await shoot(page, 'epic-header');
  await row.getByRole('button', { name: 'Answer' }).click();
  let dialog = windowOf(page);
  await expect(question(dialog, FIRST)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // The ticket page: the entry of its epic, with the same words and the same window.
  await page.goto('/items/RCP-17');
  const banner = page.locator('[data-banner="question-entry"]');
  await expect(banner).toContainText('2 questions for you');
  await expect(banner).toContainText('RCP-1');
  // A question asked on another ticket names it.
  await expect(banner.getByRole('listitem')).toHaveText([FIRST, `RCP-17 ${SECOND}`]);
  await expect(page.locator('[data-banner="question"]')).toHaveCount(0);
  await expectAxeClean(page, 'the ticket banner with the entry', {
    include: '[data-banner="question-entry"]',
  });
  await shoot(page, 'ticket-banner');
  await banner.getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
  dialog = windowOf(page);
  await expect(question(dialog, FIRST)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
