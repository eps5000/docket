import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';
import { ownerApprovePlanning } from './fixtures/owner';

useSeededContainer();

test('planning approval opens rendered spec while keeping the draft answer', async ({
  agent,
  ownerPage: page,
}) => {
  test.setTimeout(90_000);
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Formatted planning documents',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const epic = (created.structured.item as { id: string }).id;

  await page.goto(`/items/${epic}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();
  const claimed = await agent.call('claim_lead', { id: epic, agent_label: 'planning-producer' });
  expect(claimed.isError, claimed.text).toBe(false);
  const leadRun = claimed.structured.run_id as string;
  const started = await agent.call('start_run', {
    id: epic,
    parent_run_id: leadRun,
    agent_label: 'planning-writer',
  });
  expect(started.isError, started.text).toBe(false);
  const plannerRun = started.structured.run_id as string;
  await ownerApprovePlanning(
    agent,
    epic,
    plannerRun,
    { kind: 'confirm_outcomes', outcomes: 'Read formatted planning documents.' },
    'Confirm outcomes',
  );

  const documents: { name: string; document_version_id: string }[] = [];
  const contents: [string, string][] = [
    ['spec.md', '# Planning specification\n\nA **formatted** requirement.'],
    ['plan.md', '# Planning implementation\n\nThe implementation plan.'],
    [
      'prototype.html',
      '<!doctype html><html lang="en"><head><title>Planning prototype</title></head><body><h1>Planning prototype</h1><p>Prototype page.</p></body></html>',
    ],
  ];
  for (const [name, content_text] of contents) {
    const stored = await agent.call('put_document', {
      item_id: epic,
      name,
      kind: 'planning',
      content_text,
      run_id: plannerRun,
    });
    expect(stored.isError, stored.text).toBe(false);
    documents.push({ name, document_version_id: stored.structured.document_version_id as string });
  }
  const asked = await agent.call('ask_owner', {
    id: epic,
    run_id: plannerRun,
    question: 'Approve this planning set?',
    context: 'The spec and plan are ready for review.',
    why_it_matters: 'Build follows the approved planning set.',
    options: [
      {
        label: 'Approve planning set',
        description: 'Use these exact document versions.',
        consequences: 'Planning can proceed.',
        recommended: true,
      },
      {
        label: 'Request changes',
        description: 'Revise the planning set.',
        consequences: 'Planning remains open.',
      },
    ],
    recommendation_reason: 'The set matches the confirmed outcome.',
    gap: {
      kind: 'non_action',
      category: 'work_scope',
      choice: 'Approve planning.',
      boundary: 'Only the owner decides.',
    },
    form: { kind: 'approve_planning_set', documents },
  });
  expect(asked.isError, asked.text).toBe(false);

  await page.goto(`/items/${epic}?tab=planning`);
  const epicHeader = page.locator('[data-section="epic-header"]');
  const firstLinks = epicHeader.getByText('Open first:');
  await expect(firstLinks).toBeVisible();
  await expect(epicHeader.getByRole('link', { name: 'Prototype' })).toBeVisible();
  await expectAxeClean(page, 'planning question on epic', {
    include: '[data-section="epic-header"]',
  });
  await page.goto('/');
  const needsRow = page.locator(`[data-row="question"][data-item="${epic}"]`);
  await expect(needsRow.getByText('Open first:')).toBeVisible();
  await expectAxeClean(page, 'planning question in Needs you', {
    include: '[data-row="question"]',
  });
  const [needsPrototype] = await Promise.all([
    page.waitForEvent('popup'),
    needsRow.getByRole('link', { name: 'Prototype' }).click(),
  ]);
  await expect(
    needsPrototype
      .frameLocator('iframe[title="prototype.html preview"]')
      .getByRole('heading', { name: 'Planning prototype' }),
  ).toBeVisible();
  await needsPrototype.close();
  await page.goto(`/items/${epic}?tab=planning`);
  await page
    .locator('[data-section="epic-header"]')
    .getByRole('button', { name: /Answer|Review the plan/ })
    .click();
  const approval = page.getByRole('dialog', { name: 'Approve this planning set?' });
  await expect(approval.getByText('Open first:')).toBeVisible();
  await expect(approval.getByRole('link', { name: 'Prototype', exact: true })).toBeVisible();
  await expectAxeClean(page, 'planning question answer window', { include: '[role="dialog"]' });
  const draft = approval.getByRole('textbox', { name: 'Add a note (optional)' });
  await draft.fill('Keep the API example in the final spec.');
  const specLink = approval.getByRole('link', { name: 'spec.md' });
  const [documentPage] = await Promise.all([page.waitForEvent('popup'), specLink.click()]);
  await expect(documentPage.getByRole('heading', { name: 'Planning specification' })).toBeVisible();
  await expect(documentPage.getByText('A formatted requirement.')).toBeVisible();
  await documentPage.setViewportSize({ width: 1440, height: 900 });
  await expectAxeClean(documentPage, 'formatted planning document', {
    include: '.planning-document-page',
  });
  expect(
    await documentPage.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(1440);
  await documentPage.getByRole('button', { name: 'Close tab' }).click();
  await expect.poll(() => documentPage.isClosed()).toBe(true);
  await expect(approval).toBeVisible();
  await expect(draft).toHaveValue('Keep the API example in the final spec.');
  await expect(specLink).toBeFocused();

  const [prototypePage] = await Promise.all([
    page.waitForEvent('popup'),
    approval.getByRole('link', { name: 'prototype.html' }).click(),
  ]);
  const prototype = prototypePage.locator('iframe[title="prototype.html preview"]');
  await expect(prototype).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(
    prototypePage.frameLocator('iframe[title="prototype.html preview"]').getByRole('heading', {
      name: 'Planning prototype',
    }),
  ).toBeVisible();
  await prototypePage.close();
  await expect(draft).toHaveValue('Keep the API example in the final spec.');

  await approval.getByRole('button', { name: 'Cancel' }).click();
  const pinnedSpec = page
    .getByRole('list', { name: 'Pinned planning versions' })
    .getByRole('link', { name: /spec\.md/ });
  const [pinnedPage] = await Promise.all([page.waitForEvent('popup'), pinnedSpec.click()]);
  await expect(pinnedPage.getByRole('heading', { name: 'Planning specification' })).toBeVisible();
  await pinnedPage.close();
});
