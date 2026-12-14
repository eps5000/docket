/**
 * DKT-153 (DKT-151 T1; FR-005, FR-006, SC-001; UI_SPEC §6.3 Planning): the
 * epic page's Planning section on the seeded projects, with a synthetic epic an
 * agent creates over MCP. The owner starts planning with a note, withdraws it
 * and starts again; a producer claims the epic, a planner child run puts the
 * spec and plan on it and creates tickets, a verifier child run records
 * readiness, and the page shows the pickup, documents and four computed steps.
 * axe passes in both themes at 1440 x 900 and 1024 px,
 * plus the PR's screenshots (DOCKET_E2E_SCREENSHOTS).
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
import { ownerApprovePlanning, ownerReady } from './fixtures/owner';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;
const SIZES = [
  { name: '1440', width: 1440, height: 900 },
  { name: '1024', width: 1024, height: 768 },
] as const;
const NOTE = 'Start with the synthetic import flow';
const SECTION = '[data-section="epic-planning"]';

async function shots(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt153-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

let producer: McpAgent;
let verifier: McpAgent;
test.beforeAll(async () => {
  producer = await connectAgent('codex');
  verifier = await connectAgent('claude');
});
test.afterAll(async () => {
  await producer.close();
  await verifier.close();
});

const ok = async (agent: McpAgent, tool: string, args: Record<string, unknown>) => {
  const res = await agent.call(tool, args);
  expect(res.isError, res.text).toBe(false);
  return res;
};

test('Start planning on an unplanned epic, then follow it to Ready tickets on the epic page', async ({
  ownerPage: page,
}) => {
  const epic = (
    (
      await ok(producer, 'create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Synthetic planning epic',
        status: 'inbox',
      })
    ).structured.item as { id: string }
  ).id;

  // Unplanned: the notice and Start planning.
  for (const vp of SIZES) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`/items/${epic}?tab=planning`);
    const section = page.locator(SECTION);
    await expect(section).toContainText('This epic hasn’t been planned yet.');
    await expect(section.getByRole('button', { name: 'Start planning' })).toBeVisible();
    await shots(page, `unplanned-${vp.name}`);
    await expectAxeClean(page, `planning unplanned ${vp.name}`, { include: SECTION });
  }

  // Start planning with a note: requested, waiting for a producer, with Withdraw.
  await page.setViewportSize({ width: 1440, height: 900 });
  const section = page.locator(SECTION);
  await section.getByLabel('Note for the producer (optional)').fill(NOTE);
  await section.getByRole('button', { name: 'Start planning' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: `Planning requested for ${epic}.` }),
  ).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Planning' }).click();
  await expect(section).toContainText('Waiting for a producer.');
  await expect(page.locator('[data-epic-sentence]')).toHaveText(
    'You asked for a plan. No agent has picked it up yet.',
  );
  await expect(section).toContainText(`Your note: ${NOTE}`);
  await expect(page.locator('[data-section="epic-header"] .chip.st-planning')).toBeVisible();
  for (const vp of SIZES) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await shots(page, `requested-${vp.name}`);
    await expectAxeClean(page, `planning requested ${vp.name}`, { include: SECTION });
  }
  const digest = await ok(producer, 'get_digest', { project: 'RCP' });
  expect(digest.text).toContain(`${epic} waits for a producer`);

  // Withdraw, then start again.
  await page.setViewportSize({ width: 1440, height: 900 });
  await section.getByRole('button', { name: 'Withdraw' }).click();
  await expect(section.getByRole('button', { name: 'Start planning' })).toBeVisible();
  await section.getByRole('button', { name: 'Start planning' }).click();
  await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Planning' }).click();
  await expect(section).toContainText('Waiting for a producer.');

  // The producer claims the epic; a planner child run writes the plan and tickets.
  const run = (await ok(producer, 'claim_lead', { id: epic, agent_label: 'rcp-producer' }))
    .structured.run_id as string;
  await ok(producer, 'set_plan', {
    id: epic,
    run_id: run,
    steps: [{ text: 'Write the spec and plan' }, { text: 'Readiness check' }],
  });
  const planner = (
    await ok(producer, 'start_run', { id: epic, parent_run_id: run, agent_label: 'rcp-planner' })
  ).structured.run_id as string;
  await ownerApprovePlanning(
    producer,
    epic,
    planner,
    { kind: 'confirm_outcomes', outcomes: 'Ship the synthetic planning epic.' },
    'Confirm outcomes',
  );
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md']) {
    const result = await ok(producer, 'put_document', {
      item_id: epic,
      name,
      kind: 'planning',
      content_text: `# ${name}\n\nSynthetic planning text.`,
      run_id: planner,
    });
    documents.push({ name, document_version_id: result.structured.document_version_id as string });
  }
  await ownerApprovePlanning(
    producer,
    epic,
    planner,
    { kind: 'approve_planning_set', documents },
    'Approve planning set',
  );
  await expect(page.locator('[data-epic-sentence]')).toHaveText(
    'You approved the plan. Agents are turning it into tickets.',
  );
  const tickets: string[] = [];
  for (const title of ['Synthetic slice one', 'Synthetic slice two']) {
    const item = (
      await ok(producer, 'create_item', {
        project: 'RCP',
        type: 'Implementation',
        title,
        epic,
        status: 'planning',
        outcome_md: 'A synthetic outcome.',
        acceptance: ['A synthetic criterion holds.'],
        shared: 'none',
        run_id: planner,
      })
    ).structured.item as { id: string };
    tickets.push(item.id);
  }
  await ok(producer, 'finish_run', { run_id: planner, result: 'finished', summary: 'Planned.' });

  // Ready moves change ticket versions; the verifier checks those final versions.
  await ownerReady(...tickets);

  // A verifier child run in its own session records readiness on the epic.
  const check = (
    await ok(verifier, 'start_run', { id: epic, parent_run_id: run, agent_label: 'rcp-verifier' })
  ).structured.run_id as string;
  await ok(verifier, 'add_note', {
    id: epic,
    run_id: check,
    text: 'Both synthetic slices are shaped and finishable.',
    readiness: 'pass',
    tickets,
  });

  for (const vp of SIZES) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`/items/${epic}?tab=planning`);
    await expect(section).toContainText('Your planning request was picked up by rcp-producer');
    await expect(section).toContainText('rcp-producer leads this epic’s planning.');
    await expect(section.locator('[data-document]')).toHaveCount(2);
    await expect(section.locator('[data-planning-steps] > li')).toHaveCount(4);
    await expect(page.locator('[data-section="epic-header"] .chip.st-ready')).toBeVisible();
    await expect(section.locator('[data-planning-step="verification"]')).toContainText(
      'Passed by rcp-verifier',
    );
    await expect(section.locator('[data-planning-steps]')).not.toContainText(
      'Write the spec and plan',
    );
    await shots(page, `planning-${vp.name}`);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expectAxeClean(page, `planning section ${vp.name} ${theme}`, { include: SECTION });
    }
  }

  await ownerReady(epic);
  for (const vp of SIZES) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`/items/${epic}?tab=planning`);
    await expect(section).toContainText('Planning complete');
    await expect(section).toContainText('Your planning request was picked up by rcp-producer');
    await expect(section.locator('[data-planning-steps] > li')).toHaveCount(4);
    await expect(section).not.toContainText('Current:');
    await expect(section.getByRole('button', { name: 'Approve set' })).toHaveCount(0);
    await shots(page, `post-approved-${vp.name}`);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expectAxeClean(page, `post-approved planning ${vp.name} ${theme}`, {
        include: SECTION,
      });
    }
  }
});
