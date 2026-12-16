/**
 * *Let's discuss* on a review (DKT-657, epic DKT-306; UI_SPEC §6.4): on a
 * ticket review, from the choice to the next packet. The talk decides
 * nothing, holds the ticket and reaches its agent; a new packet is refused
 * without what was agreed, and the list comes first; the owner's decision is
 * what counts. Then a round its agent withdraws, and a release review. Axe in
 * both themes at 1440 x 900. All content is synthetic.
 *
 * The release review reads a stubbed packet: no e2e fixture can bring an epic
 * to its release phase without the database (the server side is proven in
 * server/tests/integration/dkt306-discuss-review.test.ts).
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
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
test.describe.configure({ timeout: 90_000 });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt657-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const TICKET = 'RCP-17';
const ITEMS = [
  'Share a meal plan with a second account. Can it see the week?',
  'Stop sharing it. Does the second account lose it at once?',
];
const WORDS = 'I want to talk about what the second account may change first.';
const AGREED = ['The second account can read the plan but not change it.', 'Nothing else changes.'];
const REASON = 'We agreed to split sharing into its own ticket.';

let codex: McpAgent;
let run: string;

/** The agent claims the ticket, declares its review and hands off a round. */
async function handOff(more: Record<string, unknown> = {}, declare = true) {
  if (declare) {
    const declared = await codex.call('declare_human_review', {
      id: TICKET,
      run_id: run,
      items: ITEMS,
    });
    expect(declared.isError, declared.text).toBe(false);
  }
  return codex.call('submit_packet', {
    id: TICKET,
    run_id: run,
    built_from_commit: '7d21aa3',
    estimate: '5 min',
    how: [
      'Verify target: preview at http://127.0.0.1:5173.',
      'Share the plan with the second account.',
    ],
    checked: [{ text: 'Unit and integration tests pass', provenance: 'ci', evidence: 'CI #88' }],
    gaps: [],
    ...more,
  });
}

test.beforeEach(async ({ page }) => {
  await resetSeededContainer();
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
  codex = await connectAgent('codex');
  const claimed = await codex.call('claim_lead', { id: TICKET, agent_label: 'e2e-657' });
  expect(claimed.isError, claimed.text).toBe(false);
  run = claimed.structured.run_id as string;
});
test.afterEach(async () => {
  await codex.close();
});

const talkField = (page: Page) =>
  page.getByRole('textbox', { name: 'What do you want to talk about? (optional)' });
const decision = (page: Page) => page.locator('[data-column="decision"]');
const queue = (page: Page) => page.locator('[data-column="queue"]');

test('a ticket review, from Let’s discuss to the next packet', async ({ ownerPage: page }) => {
  const first = await handOff();
  expect(first.isError, first.text).toBe(false);
  await page.goto(`/review/${TICKET}`);
  const discuss = decision(page).getByRole('button', { name: 'Let’s discuss' });
  await expect(discuss).toHaveAttribute('aria-expanded', 'false');

  // With the keyboard alone: the field takes the focus, Esc gives it back.
  await discuss.focus();
  await page.keyboard.press('Enter');
  await expect(talkField(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(talkField(page)).toHaveCount(0);
  await expect(discuss).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type(WORDS);
  await expect(decision(page)).toContainText(
    'The review stays open and the ticket stays in Review',
  );
  await expectAxeClean(page, 'Let’s discuss on a review', { include: '[data-layout="packet"]' });
  await shoot(page, 'choice');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Start talking' })).toBeFocused();
  await page.keyboard.press('Enter');

  // In discussion: the words, not counted, and still decidable.
  await expect(page.locator('.toast').filter({ hasText: 'In discussion.' })).toBeVisible();
  const held = page.locator('.pkt-discussion');
  await expect(held).toContainText(`“${WORDS}”`);
  await expect(held).toContainText('It isn’t a decision');
  await expect(queue(page).locator(`a[href="/review/${TICKET}"]`)).toContainText('In discussion');
  await expect(discuss).toHaveCount(0);
  await expectAxeClean(page, 'a review in discussion', { include: '[data-layout="packet"]' });
  await shoot(page, 'in-discussion');

  // The agent that leads the ticket is told, with the words, and can't finish it.
  const told = await codex.call('heartbeat', { run_id: run });
  expect(told.isError, told.text).toBe(false);
  expect(told.text).toContain(`They wrote: “${WORDS}”`);
  const done = await codex.call('set_status', { id: TICKET, run_id: run, status: 'done' });
  expect(done.isError).toBe(true);
  expect(done.text).toContain('discussing');

  // A new packet is refused without what was agreed.
  const bare = await handOff({}, false);
  expect(bare.isError).toBe(true);
  expect(bare.text).toContain('agreed');
  const again = await handOff({ agreed: AGREED }, false);
  expect(again.isError, again.text).toBe(false);
  expect(again.structured.round).toBe(2);

  // The owner sees the list first, and decides.
  await page.reload();
  const agreed = page.locator('.pkt-agreed');
  await expect(agreed).toContainText('Sent again after your talk');
  for (const line of AGREED) await expect(agreed).toContainText(line);
  await expect(agreed).toContainText('Your decision here is what counts, not the talk.');
  await expect(page.locator('.pkt-discussion')).toHaveCount(0);
  await expectAxeClean(page, 'what was agreed', { include: '[data-layout="packet"]' });
  await shoot(page, 'agreed');
  for (const n of [1, 2]) {
    await page
      .getByRole('radiogroup', { name: `Decision for item ${n}` })
      .getByRole('radio', { name: 'Looks good' })
      .click();
  }
  await decision(page).locator('[data-action="submit-decision"]').click();
  await expect(page.locator('.toast').first()).toBeVisible();
  // Its decision is what counts: round 2 is decided.
  await expect
    .poll(async () => {
      const res = await page.request.get(`/api/review/${TICKET}?round=2`);
      return ((await res.json()) as { packet: { state: string } }).packet.state;
    })
    .toBe('decided');
});

test('the agent withdraws the discussed round with a reason the owner sees', async ({
  ownerPage: page,
}) => {
  const first = await handOff();
  expect(first.isError, first.text).toBe(false);
  const packetId = first.structured.packet_id as string;
  await page.goto(`/review/${TICKET}`);
  await decision(page).getByRole('button', { name: 'Let’s discuss' }).click();
  await page.getByRole('button', { name: 'Start talking' }).click();
  await expect(page.locator('.pkt-discussion')).toBeVisible();

  const withdrawn = await codex.call('withdraw_decision', {
    packet_id: packetId,
    reason: REASON,
    run_id: run,
  });
  expect(withdrawn.isError, withdrawn.text).toBe(false);
  await page.reload();
  await expect(decision(page)).toContainText(`Withdrawn by the agent after your talk: “${REASON}”`);
  await expect(queue(page)).toContainText('Withdrawn by the agent');
  await expectAxeClean(page, 'a round withdrawn after the talk', {
    include: '[data-layout="packet"]',
  });
  await shoot(page, 'withdrawn');
  const item = await codex.call('get_item', { id: TICKET, run_id: run });
  expect((item.structured.item as { status: string }).status).toBe('progress');
});

test('a release review offers the talk, holds it and shows it', async ({ ownerPage: page }) => {
  let discussed = false;
  const sent: unknown[] = [];
  const release = () => ({
    item: {
      id: 'RCP-1',
      project: 'RCP',
      type: 'Epic',
      title: 'Meal planner',
      status: 'review',
      epic: null,
    },
    queue: [
      {
        item_id: 'RCP-1',
        title: 'Meal planner',
        round: 1,
        estimate: '15 min',
        stale: false,
        ...(discussed ? { discussed: true } : {}),
      },
    ],
    rounds: [{ round: 1, state: 'open', outcome: null }],
    release_engine: true,
    packet: {
      packet_id: 'pkt_release',
      display_id: 'pkt-rel1',
      round: 1,
      state: 'open',
      stale: false,
      built_from_commit: '9c0e7f2aa1b2',
      estimate: '15 min',
      created_by: 'claude · producer',
      created_at: '2026-12-14T09:00:00.000Z',
      version: 2,
      items: [
        {
          hr_item_id: 'hr_accept',
          text: 'Walk through the meal planner on the review environment.',
          state: 'ready',
          kind: 'release_accept',
          decision: null,
        },
      ],
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version 9c0e7f2.'],
      checked: [],
      gaps: [],
      attachments: [],
      ...(discussed
        ? { discussion: { started_at: '2026-12-14T10:00:00.000Z', text: WORDS, chat: true } }
        : {}),
    },
    unblocks: [],
  });
  await page.route('**/api/review/RCP-1', (route) => route.fulfill({ json: release() }));
  await page.route('**/api/questions/discuss', async (route) => {
    sent.push(route.request().postDataJSON());
    discussed = true;
    await route.fulfill({
      json: {
        mutation_id: 'mut_release',
        set: {
          item_id: 'RCP-1',
          title: 'Meal planner',
          project: 'RCP',
          questions: [],
          tickets: [],
          can: { several: true, later: false, discuss: true },
          unsent: 0,
          next_ready_at: null,
        },
      },
    });
  });
  await page.goto('/review/RCP-1');
  await expect(
    page.getByText('This review must pass before this release can finish.'),
  ).toBeVisible();
  await decision(page).getByRole('button', { name: 'Let’s discuss' }).click();
  await talkField(page).fill(WORDS);
  await page.getByRole('button', { name: 'Start talking' }).click();
  await expect(page.locator('.pkt-discussion')).toContainText('The talk is in the epic’s chat.');
  expect(sent).toEqual([
    { request: { kind: 'packet', id: 'pkt_release' }, expected_version: 2, text: WORDS },
  ]);
  await expect(queue(page).getByRole('heading', { name: 'Ready for you · 0' })).toBeVisible();
  await expectAxeClean(page, 'a release review in discussion', {
    include: '[data-layout="packet"]',
  });
  await shoot(page, 'release');
});
