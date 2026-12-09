/** DKT-339: one plain grant summary on both owner answer paths. Runs on hosted CI. */
import { connectAgent, expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('GF-354 proposed grant is clear in Needs You and on the item, then approves unchanged', async ({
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
    const row = page.locator('[data-row="question"][data-item="RCP-17"]');
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: /Answer/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('.q-grant-summary')).toContainText('shared-dev:gf-354');
    await expect(dialog.locator('.q-grant-summary')).toContainText('only in dev');
    await expect(dialog.locator('.q-grant-summary')).toContainText('it may never drop database');
    await expect(dialog.locator('.q-grant-summary')).toContainText(
      'you decide: rollback migration',
    );
    await expect(dialog.getByRole('textbox', { name: 'Exact target' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Edit details' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await expectAxeClean(page, 'DKT-339 Needs You grant', { include: '.dlg' });
    await page.keyboard.press('Escape');

    await page.goto('/items/RCP-17');
    await page
      .locator('[data-banner="question"]')
      .getByRole('button', { name: /Answer/ })
      .click();
    await expect(dialog.locator('.q-grant-summary')).toContainText('shared-dev:gf-354');
    await expect(dialog.locator('.q-grant-summary')).toContainText('it may never drop database');
    await expect(dialog.locator('.q-grant-summary')).toContainText(
      'you decide: rollback migration',
    );
    await expect(dialog.getByRole('textbox', { name: 'Exact target' })).toHaveCount(0);
    await expectAxeClean(page, 'DKT-339 item grant', { include: '.dlg' });
    await dialog.getByRole('button', { name: 'Send answer' }).click();
    await expect(dialog).toHaveCount(0);
    const grants = await agent.call('list_grants', { item_id: 'RCP-17' });
    expect(grants.isError, grants.text).toBe(false);
    expect(grants.structured.grants).toMatchObject([
      {
        operation: grant.operation,
        target: grant.target,
        environment: grant.environment,
        max_uses: grant.max_uses,
        source_kind: 'answer',
      },
    ]);
  } finally {
    await agent.close();
  }
});
