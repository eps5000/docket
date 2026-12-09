/** DKT-334: the GF-354 shaped grant is reviewed in one owner answer. */
import { connectAgent, expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('owner edits a proposed grant in Needs you; answer creates exact authority in both themes', async ({
  ownerPage: page,
}) => {
  const agent = await connectAgent('codex');
  try {
    const claim = await agent.call('claim_lead', {
      id: 'RCP-17',
      agent_label: 'gf354-implementer',
    });
    expect(claim.isError, claim.text).toBe(false);
    const run_id = claim.structured.run_id as string;
    const grant = {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:gf-354',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply the reviewed migration once.',
      red_lines: [{ operation: 'drop_database' }],
      delegated_choices: [],
      owner_only_choices: ['rollback_migration'],
      max_uses: 1,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const asked = await agent.call('ask_owner', {
      id: 'RCP-17',
      run_id,
      question: 'May I apply the reviewed migration to shared Dev once?',
      context: 'The reviewed migration is ready for one shared Dev apply.',
      why_it_matters: 'Shared Dev changes need your exact approval.',
      options: [
        {
          label: 'Approve one Dev apply',
          description: 'Allow one bounded apply.',
          consequences: 'The agent may reserve one use.',
          recommended: true,
        },
        {
          label: 'Do not apply',
          description: 'Leave Dev as it is.',
          consequences: 'No grant is created.',
        },
      ],
      recommendation_reason: 'The reviewed migration is ready.',
      gap: {
        kind: 'action',
        operation: grant.operation,
        target: grant.target,
        environment: grant.environment,
        role: grant.role,
        uncovered_field: 'exact_grant',
      },
      proposed_grant: { approve_option: 'Approve one Dev apply', grant },
    });
    expect(asked.isError, asked.text).toBe(false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('[data-row="question"][data-item="RCP-17"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');
    await page
      .locator('[data-row="question"][data-item="RCP-17"]')
      .getByRole('button', { name: /Answer/ })
      .click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Edit details' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await dialog.getByRole('button', { name: 'Edit details' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Exact target' })).toHaveValue(grant.target);
    await expectAxeClean(page, 'DKT-334 grant answer', { include: '.dlg' });
    await dialog.getByRole('combobox', { name: 'Scope' }).selectOption('project');
    await dialog.getByRole('spinbutton', { name: 'Use limit' }).fill('2');
    await dialog
      .getByRole('textbox', { name: 'Expires (ISO date and time)' })
      .fill(new Date(Date.now() + 31 * 86_400_000).toISOString());
    await expect(dialog.getByRole('alert')).toContainText('scope extends beyond this item');
    await expect(dialog.getByRole('alert')).toContainText('more than one use');
    await expect(dialog.getByRole('alert')).toContainText('expiry is more than 30 days away');
    await expectAxeClean(page, 'DKT-334 widened grant warning', { include: '.dlg' });
    await dialog.getByRole('combobox', { name: 'Scope' }).selectOption('item');
    await dialog.getByRole('textbox', { name: 'Scope ID' }).fill('RCP-17');
    await dialog.getByRole('spinbutton', { name: 'Use limit' }).fill('1');
    await dialog
      .getByRole('textbox', { name: 'Expires (ISO date and time)' })
      .fill(grant.expires_at);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'Exact target' }).fill('shared-dev:gf-354-reviewed');
    await dialog.getByRole('button', { name: 'Send answer' }).click();
    await expect(dialog).toHaveCount(0);
    const grants = await agent.call('list_grants', { item_id: 'RCP-17' });
    expect(grants.structured.grants).toMatchObject([
      { target: 'shared-dev:gf-354-reviewed', source_kind: 'answer' },
    ]);
    await agent.call('get_item', { id: 'RCP-17', run_id });
    const reserved = await agent.call('reserve_grant_action', {
      item_id: 'RCP-17',
      run_id,
      operation: grant.operation,
      target: 'shared-dev:gf-354-reviewed',
      environment: grant.environment,
      role: grant.role,
      action_key: 'gf354-dev-apply',
    });
    expect(reserved.isError, reserved.text).toBe(false);
  } finally {
    await agent.close();
  }
});
