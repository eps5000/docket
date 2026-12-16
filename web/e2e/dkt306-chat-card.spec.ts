/**
 * Questions asked together are one card in the chat (DKT-660, epic DKT-306;
 * UI_SPEC §6.10; FR-032). Three questions asked in one chat turn are one card
 * with *Answer*, which opens the questions window with all three; after the
 * window and a reload the card shows what is answered, withdrawn and in
 * discussion, from the stored questions. Axe in both themes, at 1440 x 900 and
 * 375 px. One question and an old chat keep today's card: the unit tests
 * (server/tests/integration/dkt306-chat-card.test.ts and
 * web/src/routes/chats/ChatCards.several.test.tsx) cover those. Needs
 * DOCKET_E2E_HOST_CAPABILITY, as dkt435-chat-cards does. All content is
 * synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { execFileSync } from 'node:child_process';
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
import { assertDisposable, CONTAINER } from './fixtures/container';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();
test.describe.configure({ timeout: 120_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt660-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const HOST_KEY = process.env.DOCKET_E2E_HOST_CAPABILITY ?? 'docket-e2e-host-capability-only-435';
async function hostPost(page: Page, path: string, data: object, lease?: string) {
  const response = await page.request.post(path, {
    data,
    headers: {
      'x-docket-host-capability': HOST_KEY,
      ...(lease ? { 'x-docket-turn-lease': lease } : {}),
    },
  });
  expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
  return response.json();
}

/** The owner writes in the epic's chat and the turn runs in the agent's MCP session. */
async function startTurn(page: Page, agent: McpAgent, epicId: string, words: string) {
  await hostPost(page, '/agent/chats/runner-heartbeat', {
    version: 'dkt660-e2e',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  await page.goto(`/items/${epicId}?tab=chat`);
  const input = page.getByRole('textbox', { name: 'Message the planner' });
  await expect(input).toBeVisible();
  const sentResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/chats/ch_e_${epicId}/messages`) &&
      response.request().method() === 'POST',
  );
  await input.fill(words);
  await input.press('Enter');
  const turnId = String((await (await sentResponse).json()).turn.id);
  const claimed = await hostPost(page, `/agent/chats/turns/${turnId}/claim`, {
    idempotency_key: `dkt660-claim-${turnId}`,
  });
  await hostPost(
    page,
    `/agent/chats/turns/${turnId}/session`,
    { mcp_session_id: agent.sessionId, agent_session_id: `dkt660-${turnId}`, agent: 'codex' },
    String(claimed.lease_token),
  );
}

/** Stores what no screen starts here (a discussion), as the server tests do. */
function sql(statements: string[]) {
  assertDisposable();
  const script =
    "const D=require('better-sqlite3');const db=new D('/data/docket.db');" +
    statements.map((s) => `db.prepare(${JSON.stringify(s)}).run();`).join('') +
    'db.close();';
  execFileSync('docker', ['exec', '-w', '/app/server', CONTAINER, 'node', '-e', script]);
}

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'Where does the planner keep the week you were looking at?';
const THIRD = 'Which paper sizes must a printed plan fit?';

let codex: McpAgent;
let run: string;
let epicId: string;
const asked: Record<string, string> = {};
const ask = async (question: string) => {
  const reply = await codex.call('ask_owner', {
    id: epicId,
    run_id: run,
    reach: 'epic',
    ...askForm(question),
  });
  expect(reply.isError, reply.text).toBe(false);
  asked[question] = reply.structured.question_id as string;
};

test.beforeEach(async ({ ownerPage: page }) => {
  await resetSeededContainer();
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
  codex = await connectAgent('codex');
  const created = await codex.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Shared meal plans',
    status: 'planning',
  });
  expect(created.isError, created.text).toBe(false);
  epicId = (created.structured.item as { id: string }).id;
  const claimed = await codex.call('claim_lead', { id: epicId, agent_label: 'e2e-660' });
  expect(claimed.isError, claimed.text).toBe(false);
  run = claimed.structured.run_id as string;
});
test.afterEach(async () => {
  await codex.close();
});

const cardOf = (page: Page) =>
  page.getByRole('region', { name: 'Chat messages' }).locator('[data-card-kind="questions"]');
const windowOf = (page: Page) =>
  page.getByRole('dialog', { name: new RegExp(`^Questions on ${epicId} `) });

test('three questions in one turn are one card; Answer opens the window with all three, and the card follows after a reload', async ({
  ownerPage: page,
}) => {
  await startTurn(page, codex, epicId, 'What do you need from me to write the spec?');
  for (const question of [FIRST, SECOND, THIRD]) await ask(question);

  await page.goto(`/items/${epicId}?tab=chat`);
  const card = cardOf(page);
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('3 questions for you');
  await expect(card.getByRole('listitem')).toHaveText([
    `Needed now${FIRST}`,
    `Needed now${SECOND}`,
    `Needed now${THIRD}`,
  ]);
  // No card of its own for any of the three.
  await expect(
    page.getByRole('region', { name: 'Chat messages' }).locator('[data-card-kind="question"]'),
  ).toHaveCount(0);
  await expectAxeClean(page, 'three questions on one chat card', {
    include: '[data-card-kind="questions"]',
  });
  await shoot(page, 'card');

  // Answer, by keyboard: the window with all three, on the first.
  await card.getByRole('button', { name: `Answer the questions on ${epicId}` }).focus();
  await page.keyboard.press('Enter');
  const dialog = windowOf(page);
  await expect(dialog.getByRole('heading', { level: 3, name: FIRST, exact: true })).toBeFocused();
  await expect(dialog).toContainText('Question 1 of 3');
  for (const question of [FIRST, SECOND, THIRD])
    await expect(dialog.getByText(question, { exact: true }).first()).toBeAttached();
  // The recommendation is picked: save the first, then close.
  await dialog.getByRole('button', { name: 'Save and next' }).click();
  await expect(dialog.getByRole('heading', { level: 3, name: SECOND, exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // The card reads the chat again when the window closes.
  await expect(card.getByRole('listitem').first()).toHaveText(`Answered${FIRST} In the URL`);
  await expect(card).toContainText('2 questions for you');

  // The agent withdraws the second; the owner discusses the third.
  const withdrawn = await codex.call('withdraw_decision', {
    run_id: run,
    question_id: asked[SECOND],
    reason: 'A plan now always keeps its week in the URL.',
  });
  expect(withdrawn.isError, withdrawn.text).toBe(false);
  sql([
    `UPDATE questions SET discussion_at = '${new Date().toISOString()}', discussion_text = 'Paper sizes first.' WHERE id = '${asked[THIRD]}'`,
  ]);

  // A reload shows what is stored.
  await page.reload();
  await expect(card.getByRole('listitem')).toHaveText([
    `Answered${FIRST} In the URL`,
    `Withdrawn${SECOND}`,
    `In discussion${THIRD}`,
  ]);
  await expect(card).toContainText('No answer needed now');
  await expect(
    card.getByRole('button', { name: `Answer the questions on ${epicId}` }),
  ).toBeVisible();
  await expectAxeClean(page, 'a chat card with answered, withdrawn and discussed questions', {
    include: '[data-card-kind="questions"]',
  });
  await shoot(page, 'states');

  // 375 px: nothing in the card is wider than the card, the card fits the
  // screen, and Answer is in reach.
  await page.setViewportSize({ width: 375, height: 800 });
  await card.scrollIntoViewIfNeeded();
  const fit = await card.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const wide = [...el.querySelectorAll('*')]
      .filter((child) => child.getBoundingClientRect().right > box.right + 1)
      .map((child) => child.className || child.tagName);
    const page = [...document.querySelectorAll('body *')]
      .filter((child) => child.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 8)
      .map((child) => `${child.tagName}.${String(child.className).slice(0, 60)}`);
    return { wide, left: box.left, right: box.right, width: innerWidth, page };
  });
  console.log(`dkt660 at 375 px: ${JSON.stringify(fit)}`);
  expect(fit.wide).toEqual([]);
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(fit.width);
  await expect(
    card.getByRole('button', { name: `Answer the questions on ${epicId}` }),
  ).toBeInViewport();
  await expectAxeClean(page, 'the chat card at 375 px', {
    include: '[data-card-kind="questions"]',
  });
  await shoot(page, 'narrow');
});

test('from the card to three answers and back: the card says all are answered, also after a reload', async ({
  ownerPage: page,
}) => {
  await startTurn(page, codex, epicId, 'What do you need from me to write the spec?');
  for (const question of [FIRST, SECOND, THIRD]) await ask(question);
  await page.goto(`/items/${epicId}?tab=chat`);
  const card = cardOf(page);
  await card.getByRole('button', { name: `Answer the questions on ${epicId}` }).click();
  const dialog = windowOf(page);
  // One press per question: the recommendation is picked.
  for (const question of [FIRST, SECOND, THIRD]) {
    await expect(
      dialog.getByRole('heading', { level: 3, name: question, exact: true }),
    ).toBeFocused();
    await dialog.getByRole('button', { name: 'Save and next' }).click();
  }
  await dialog.getByRole('button', { name: 'Send to the agent' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'Sent. The agent has your answers.' }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);

  const answered = [FIRST, SECOND, THIRD].map((q) => `Answered${q} In the URL`);
  await expect(card.getByRole('listitem')).toHaveText(answered);
  await expect(card).toContainText('All questions answered');
  await expect(card.getByRole('button')).toHaveCount(0);
  await page.reload();
  await expect(card.getByRole('listitem')).toHaveText(answered);
  await expectAxeClean(page, 'an answered chat card', {
    include: '[data-card-kind="questions"]',
  });
  await shoot(page, 'answered');
});

test('one question in a turn keeps today’s card', async ({ ownerPage: page }) => {
  await startTurn(page, codex, epicId, 'Anything else?');
  await ask(FIRST);
  await page.goto(`/items/${epicId}?tab=chat`);
  const log = page.getByRole('region', { name: 'Chat messages' });
  await expect(log.locator('[data-card-kind="questions"]')).toHaveCount(0);
  await expect(
    log.locator(`[data-card-kind="question"][data-record-id="${asked[FIRST]}"]`),
  ).toContainText('Needs your answer');
});
