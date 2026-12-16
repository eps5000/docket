/**
 * DKT-658 (epic DKT-306, FR-030): a request that is out of date is retired and
 * asked again, never answered without effect. The agent changes what the
 * owner was asked about (a ticket's known gaps, a planning document of an
 * epic): Docket withdraws the request with what changed, the agent is told
 * once in its warnings line, the open answer dialog says Docket withdrew it and
 * why (DKT-656's notice), the question leaves Overview, the item's Activity
 * says who withdrew it and why, and an answer from a page opened before the
 * change is refused with what changed: nothing is saved and nothing moves.
 * Axe passes on what the owner sees, in both themes. All content is synthetic.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to capture the PR's evidence.
 */
import { join } from 'node:path';
import { request, type Page } from '@playwright/test';
import { baseURL } from './container';
import {
  connectAgent,
  expect,
  expectAxeClean,
  setTheme,
  test,
  useSeededContainer,
} from './fixtures/index';
import { ownerKey } from './fixtures/container';
import { ownerApprovePlanning } from './fixtures/owner';
import { PROTECTED } from './fixtures/unlock';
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
const questionRow = (page: Page, id: string) =>
  page.locator('[data-row="question"]').filter({ hasText: id });

/** The owner's open question on `id`, as the item page reads it. */
async function openQuestionOf(page: Page, id: string): Promise<string> {
  const got = await page.request.get(`/api/items/${id}`);
  expect(got.status(), await got.text()).toBe(200);
  const { item } = (await got.json()) as { item: { open_question: { id: string } | null } };
  expect(item.open_question).not.toBeNull();
  return item.open_question!.id;
}

/** An answer sent from a page opened before the change, through the owner's route. */
async function staleAnswer(itemId: string, questionId: string, option: string) {
  const api = await request.newContext({ baseURL });
  try {
    if (PROTECTED) {
      const unlock = await api.post('/api/session/unlock', { data: { key: ownerKey() } });
      expect(unlock.status(), await unlock.text()).toBe(200);
    }
    const boot = await api.get('/api/bootstrap');
    const name = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
    const csrf = (await api.storageState()).cookies.find((cookie) => cookie.name === name)?.value;
    const res = await api.post(`/api/items/${itemId}/answer`, {
      data: { question_id: questionId, option },
      headers: { 'x-docket-csrf': csrf ?? '', origin: baseURL },
    });
    return { status: res.status(), text: await res.text() };
  } finally {
    await api.dispose();
  }
}

/** The item's Activity shows Docket's withdrawal with what changed. */
async function expectWithdrawalInActivity(page: Page, id: string, changed: string, name: string) {
  await page.goto(`/items/${id}?tab=activity`);
  const entry = page
    .locator('.act')
    .filter({ hasText: 'Docket withdrew an out-of-date question' })
    .first();
  await expect(entry).toBeVisible();
  await expect(entry).toContainText(changed);
  await entry.scrollIntoViewIfNeeded();
  await shots(page, name);
  await expectAxeClean(page, `retired request ${name}`, { include: '.act' });
}

test('known gaps that change after the owner was asked: retired, the agent told once, the answer refused', async ({
  ownerPage: page,
}) => {
  const created = await ok('create_item', {
    project: 'RCP',
    type: 'Task',
    title: 'Synthetic retry banner',
    status: 'planning',
  });
  const id = (created.item as { id: string }).id;
  await ok('declare_shared_changes', { id, none: true });
  const run_id = (await ok('claim_lead', { id, agent_label: 'e2e-658-planner' })).run_id as string;
  await ok('update_item', {
    id,
    run_id,
    expected_version: await versionOf(id),
    known_gaps: GAPS.map((gap) => ({ gap })),
  });
  // Docket asks the owner about the gaps when the agent proposes Ready.
  const asked = await agent.call('set_status', { id, run_id, status: 'ready' });
  expect(asked.isError, asked.text).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(questionRow(page, id)).toBeVisible();
  const q = await openQuestionOf(page, id);
  // The owner has the question open in the answer dialog.
  await questionRow(page, id)
    .getByRole('button', { name: /^Answer/ })
    .click();
  await expect(page.getByRole('dialog').locator('[data-q-gaps] li')).toHaveCount(2);

  // The agent changes the gaps; its next call tells it once.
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

  // The open dialog (or, once the page takes the row away, a toast) says Docket withdrew it and why.
  await expect(page.getByText(/Docket withdrew/).first()).toBeVisible();
  await expect(page.getByText(/the known gaps changed/).first()).toBeVisible();
  await shots(page, 'gaps-withdrawn-1440');
  await expectAxeClean(page, 'retired request while answering');
  await page.keyboard.press('Escape');

  // Overview no longer asks; an answer from the page as it was is refused, and nothing moves.
  await expect(questionRow(page, id)).toHaveCount(0);
  const refused = await staleAnswer(id, q, 'Approve with these gaps');
  expect(refused.status, refused.text).toBe(409);
  expect(refused.text).toContain('Docket withdrew this request');
  expect(refused.text).toContain('the known gaps changed');
  expect(refused.text).toContain(NEW_GAP);
  expect(await statusOf(id)).toBe('planning');
  await expectWithdrawalInActivity(page, id, 'the known gaps changed', 'gaps-activity-1440');

  // Asking again asks about the gaps as they are now, and approving them works.
  expect((await agent.call('set_status', { id, run_id, status: 'ready' })).isError).toBe(true);
  await page.goto('/');
  await questionRow(page, id)
    .getByRole('button', { name: /^Answer/ })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-q-gaps]')).toContainText(NEW_GAP);
  await dialog.getByRole('radio', { name: /Approve with these gaps/ }).check();
  await dialog.getByRole('button', { name: 'Send answer' }).click();
  await expect.poll(() => statusOf(id)).toBe('ready');
});

test('a planning document with a new version after the owner was asked: retired and the answer refused', async ({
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
  const asked = await ok('ask_owner', {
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
  const q = asked.question_id as string;

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(questionRow(page, epic)).toBeVisible();

  // The planner revises the spec; its next call tells it once.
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

  await expect(questionRow(page, epic)).toHaveCount(0);
  const refused = await staleAnswer(epic, q, 'Approve planning set');
  expect(refused.status, refused.text).toBe(409);
  expect(refused.text).toContain('Docket withdrew this request');
  expect(refused.text).toContain('spec.md has a new version');
  await expectWithdrawalInActivity(
    page,
    epic,
    'spec.md has a new version',
    'planning-activity-1440',
  );
  expect(await statusOf(epic)).toBe('planning');
  await ok('release_lead', { id: epic, run_id, reason: 'Synthetic planning paused.' });
});
