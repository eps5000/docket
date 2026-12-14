/** DKT-37: owner grant review and answered question, keyboard and axe in both themes. */
import { connectAgent, expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('owner reviews a source-pinned grant and sees delivery pending without claiming a read', async ({
  ownerPage: page,
}) => {
  const source = await page.request.post('/api/decisions', {
    data: {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-12' },
      title: 'Bounded dev deployment',
      decision: 'The owner allows one dev service deployment within the reviewed bounds.',
    },
  });
  expect(source.ok()).toBe(true);
  const sourceId = ((await source.json()) as { decision: { id: string } }).decision.id;

  await page.goto('/items/RCP-12');
  const row = page.locator(`[data-decision="${sourceId}"]`);
  await expect(row).toContainText('Source event');
  const prepare = row.getByRole('button', { name: 'Prepare grant' });
  await prepare.focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('form', { name: 'Prepare a typed grant' });
  await expect(form).toBeVisible();
  await expectAxeClean(page, 'proposed grant form', { include: 'form.decform' });
  const review = form.getByRole('button', { name: 'Review typed grant' });
  await review.focus();
  await page.keyboard.press('Enter');
  await expect(form.getByRole('alert')).toContainText('Complete every exact field');

  await form.getByLabel('Exact operation').focus();
  await page.keyboard.type('deploy');
  await form.getByLabel('Exact target').fill('service');
  await form.getByLabel('Environment', { exact: true }).fill('dev');
  await form.getByRole('combobox', { name: 'Role' }).selectOption('agent');
  await form.getByLabel('Required outcome').fill('Healthy service');
  await form
    .getByLabel('Red lines (one per line: operation | target | environment)')
    .fill('delete');
  await form.getByLabel('Delegated routine choices (one per line)').fill('rerun local check');
  await form.getByLabel('Owner-only choices (one per line)').fill('change host');
  await form.getByLabel('Expiry').fill('2099-01-01T00:00');
  await review.focus();
  await page.keyboard.press('Enter');
  const reviewed = form.getByRole('group', { name: 'Review typed grant' });
  await expect(reviewed).toContainText('Source event');
  await expect(reviewed).toContainText('Owner-only choices: change host');
  await expectAxeClean(page, 'grant confirmation', { include: 'form.decform' });
  await form.getByRole('button', { name: 'Confirm typed grant' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: 'Grant history' })).toContainText(
    'version 1 · active',
  );
  await expectAxeClean(page, 'active typed grant', { include: '[aria-label="Typed grants"]' });
  await expectAxeClean(page, 'grant history', { include: '[aria-label="Grant history"]' });
  const grantId = await page.locator('[data-grant]').getAttribute('data-grant');
  expect(grantId).toBeTruthy();
  await page.route('**/api/items/RCP-12', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { activity: unknown[] };
    body.activity.unshift({
      cursor: 'synthetic-grant-choice',
      at: '2026-12-02T10:00:00.000Z',
      actor: 'claude',
      actor_kind: 'agent',
      item_id: 'RCP-12',
      project: 'RCP',
      type: 'grant.choice_recorded',
      summary: 'claude recorded a routine choice',
      grant_choice: { grant_id: grantId, grant_version: 1, reason_code: 'reversibility' },
    });
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await page.getByRole('tab', { name: /^Activity/ }).click();
  await expect(page.locator('[data-grant-choice]')).toContainText(
    `Routine choice under grant ${grantId} v1 · Reason: reversibility`,
  );
  await expectAxeClean(page, 'delegated choice activity', { include: '[data-grant-choice]' });

  const agent = await connectAgent('codex');
  try {
    const claim = await agent.call('claim_lead', { id: 'RCP-17', agent_label: 'dkt37-browser' });
    expect(claim.isError, claim.text).toBe(false);
    const run_id = claim.structured.run_id as string;
    const asked = await agent.call('ask_owner', {
      id: 'RCP-17',
      run_id,
      question: 'Which provider should handle the transfer?',
      context: 'The current provider does not support the requested transfer.',
      why_it_matters: 'The provider choice changes cost and delivery timing.',
      options: [
        {
          label: 'Use provider B',
          description: 'Move the transfer.',
          consequences: 'The transfer works, with a migration cost.',
          recommended: true,
        },
        {
          label: 'Wait',
          description: 'Keep provider A.',
          consequences: 'No migration, but the transfer remains unavailable.',
        },
      ],
      recommendation_reason: 'Provider B supports the exact operation.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Which provider handles the transfer',
        boundary: 'The recorded plan does not choose a provider.',
      },
    });
    expect(asked.isError, asked.text).toBe(false);
    await page.goto('/items/RCP-17');
    const banner = page.locator('[data-banner="question"]');
    await expect(banner).toContainText('Which provider should handle the transfer?');
    // The old plain gap is accepted and ignored (DKT-647).
    await expect(banner).not.toContainText('Uncovered choice');
    await expectAxeClean(page, 'typed question banner', { include: '[data-banner="question"]' });
    await banner.getByRole('button', { name: /^Answer/ }).focus();
    await page.keyboard.press('Enter');
    // The form opens after Docket read which questions are open (DKT-651).
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectAxeClean(page, 'typed question dialog', { include: '.dlg' });
    await page.keyboard.press('Enter');
    const answered = page.locator('.callout.answered');
    await expect(answered).toContainText('Answer not yet delivered.');
    await expect(answered).toContainText('No action is needed', { ignoreCase: true });
    await expect(answered).not.toContainText('Answer delivered to the asking agent');
    await expectAxeClean(page, 'answer delivery pending', { include: '.callout.answered' });
  } finally {
    await agent.close();
  }
});
