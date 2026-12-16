/**
 * DKT-658 (epic DKT-306, FR-030): a request that is out of date is retired and
 * asked again, never answered without effect. With the answer dialog open, the
 * agent changes what the owner was asked about (a ticket's known gaps, a
 * planning document of an epic); Docket withdraws the request with what
 * changed, the agent is told once in its warnings line, and the owner's answer
 * is refused with what changed: nothing is saved and nothing moves. Axe passes
 * on what the owner sees, in both themes. All content is synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  connectAgent,
  expect,
  expectAxeClean,
  setTheme,
  test,
  useSeededContainer,
} from './fixtures/index';
import { ownerApprovePlanning } from './fixtures/owner';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shots(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt658-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const GAPS = ['Which retry limit to use', 'Wording of the empty state'];
const NEW_GAP = 'Whether the banner can be dismissed';
/** What the owner sees when Docket refused the answer or withdrew the request. */
const WITHDREW = /Docket withdrew this (request|question)/;

let agent: McpAgent;
test.beforeAll(async () => {
  agent = await connectAgent('codex');
});
test.afterAll(async () => {
  await agent.close();
});

const ok = async (tool: string, args: Record<string, unknown>) => {
  const res = await agent.call(tool, args);
  expect(res.isError, res.text).toBe(false);
  return res.structured;
};
const versionOf = async (id: string) =>
  ((await ok('get_item', { id, view: 'summary' })).item as { version: number }).version;
const statusOf = async (id: string) =>
  ((await ok('get_item', { id, view: 'summary' })).item as { status: string }).status;
const retiredNotices = (structured: Record<string, unknown>) =>
  ((structured.warnings ?? []) as string[]).filter((w) => w.startsWith('Docket withdrew'));

/** Open the item's question in the answer dialog from its banner. */
async function openAnswer(page: Page, id: string, option: RegExp) {
  await page.goto(`/items/${id}`);
  await page
    .locator('[data-banner="question"]')
    .getByRole('button', { name: /^Answer/ })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: option })).toBeVisible();
  await dialog.getByRole('radio', { name: option }).check();
  return dialog;
}

test('known gaps that change while the owner answers: retired, the agent told once, the answer refused', async ({
  ownerPage: page,
}) => {
  const created = await ok('create_item', {
    project: 'RCP',
    type: 'Task',
    title: 'Synthetic retry banner',
    status: 'planning',
    outcome_md: 'Show the retry setting and its state.',
    acceptance: ['The retry setting is visible.'],
  });
  const id = (created.item as { id: string }).id;
  const run_id = (await ok('claim_lead', { id, agent_label: 'e2e-658-planner' })).run_id as string;
  await ok('update_item', {
    id,
    run_id,
    expected_version: await versionOf(id),
    known_gaps: GAPS.map((gap) => ({ gap })),
  });
  await ok('declare_shared_changes', { id, run_id, none: true });
  // Docket asks the owner about the gaps when the agent proposes Ready.
  const asked = await agent.call('set_status', { id, run_id, status: 'ready' });
  expect(asked.isError).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  const dialog = await openAnswer(page, id, /Approve with these gaps/);
  await expect(dialog.locator('[data-q-gaps] li')).toHaveCount(2);

  // The agent changes the gaps meanwhile; its next call tells it once.
  const changed = await ok('update_item', {
    id,
    run_id,
    expected_version: await versionOf(id),
    known_gaps: [{ gap: GAPS[0] }, { gap: NEW_GAP }],
  });
  const told = retiredNotices(changed);
  expect(told).toHaveLength(1);
  expect(told[0]).toContain('the known gaps changed after the owner was asked');
  expect(told[0]).toContain('set_status ready');
  expect(retiredNotices(await ok('heartbeat', { run_id }))).toEqual([]);

  // The owner's answer is refused with what changed; nothing moves.
  await dialog.getByRole('button', { name: 'Send answer' }).click();
  const refused = page.getByText(WITHDREW).first();
  await expect(refused).toBeVisible();
  await expect(page.getByText(/the known gaps changed/).first()).toBeVisible();
  await shots(page, 'gaps-refused-1440');
  await expectAxeClean(page, 'retired gaps request');
  expect(await statusOf(id)).toBe('planning');

  // The page no longer asks; the gaps still need the owner's approval.
  await page.keyboard.press('Escape');
  await page.goto(`/items/${id}`);
  await expect(page.locator('[data-banner="question"]')).toHaveCount(0);
  await expect(page.locator('[data-section="known-gaps"]')).toContainText(NEW_GAP);
  await expect(page.locator('[data-section="known-gaps"]')).not.toContainText('approved by you');

  // Asking again asks about the gaps as they are now.
  expect((await agent.call('set_status', { id, run_id, status: 'ready' })).isError).toBe(true);
  const again = await openAnswer(page, id, /Approve with these gaps/);
  await expect(again.locator('[data-q-gaps]')).toContainText(NEW_GAP);
  await again.getByRole('button', { name: 'Send answer' }).click();
  await expect.poll(() => statusOf(id)).toBe('ready');
  await ok('release_lead', { id, run_id, reason: 'Synthetic shaping done.' });
});

test('a planning document with a new version while the owner answers: retired and the answer refused', async ({
  ownerPage: page,
}) => {
  const created = await ok('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Synthetic offline sync',
    status: 'planning',
  });
  const epic = (created.item as { id: string }).id;
  const run_id = (await ok('claim_lead', { id: epic, agent_label: 'e2e-658-producer' }))
    .run_id as string;
  await ownerApprovePlanning(
    agent,
    epic,
    run_id,
    { kind: 'confirm_outcomes', outcomes: 'Ship the synthetic sync outcome.' },
    'Confirm outcomes',
  );
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md']) {
    const put = await ok('put_document', {
      item_id: epic,
      kind: 'planning',
      name,
      content_text: `# Synthetic ${name}`,
      run_id,
    });
    documents.push({ name, document_version_id: put.document_version_id as string });
  }
  await ok('ask_owner', {
    id: epic,
    run_id,
    question: 'Do these planning documents match your intent?',
    context: 'The planner prepared the synthetic spec and plan.',
    why_it_matters: 'Build must follow the owner-approved plan.',
    options: [
      {
        label: 'Approve planning set',
        description: 'Approve these versions.',
        consequences: 'Planning can continue.',
        recommended: true,
      },
      {
        label: 'Request changes',
        description: 'Send the planner back.',
        consequences: 'Planning stays open.',
      },
    ],
    recommendation_reason: 'The documents match the confirmed outcome.',
    gap: {
      kind: 'non_action',
      category: 'work_scope',
      choice: 'Approve planning.',
      boundary: 'Only the owner decides.',
    },
    form: { kind: 'approve_planning_set', documents },
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  const dialog = await openAnswer(page, epic, /Approve planning set/);

  // The planner revises the spec meanwhile; its next call tells it once.
  const put = await ok('put_document', {
    item_id: epic,
    kind: 'planning',
    name: 'spec.md',
    content_text: '# Synthetic spec.md\nA revised line.',
    run_id,
  });
  const told = retiredNotices(put);
  expect(told).toHaveLength(1);
  expect(told[0]).toContain('spec.md has a new version after the owner was asked');
  expect(told[0]).toContain('ask_owner');

  await dialog.getByRole('button', { name: 'Send answer' }).click();
  await expect(page.getByText(WITHDREW).first()).toBeVisible();
  await expect(page.getByText(/spec\.md has a new version/).first()).toBeVisible();
  await shots(page, 'planning-refused-1440');
  await expectAxeClean(page, 'retired planning request');

  // Nothing was approved: the epic page asks nothing and the set waits for a new request.
  await page.keyboard.press('Escape');
  await page.goto(`/items/${epic}`);
  await expect(page.locator('[data-banner="question"]')).toHaveCount(0);
  expect(await statusOf(epic)).toBe('planning');
  await ok('release_lead', { id: epic, run_id, reason: 'Synthetic planning paused.' });
});
