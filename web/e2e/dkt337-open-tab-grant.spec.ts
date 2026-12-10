/** DKT-337: both owner entry points send the typed grant; an old tab asks for reload. */
import { connectAgent, expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('an old web bundle sees a reload prompt before answering', async ({ ownerPage: page }) => {
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, web_bundle_id: 'newer-build' } });
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Docket was updated');
  await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
  await expect(page.locator('fieldset.livefs')).toHaveAttribute('disabled', '');
  await expect(page.getByRole('button', { name: 'Move to Ready (RCP-2)' })).toBeDisabled();
  await expectAxeClean(page, 'DKT-337 stale build banner');
});

test('a server-only deploy keeps the open page writable', async ({ ownerPage: page }) => {
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, server_version: 'newer-server' } });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Reload page' })).toHaveCount(0);
  await expect(page.locator('fieldset.livefs')).not.toHaveAttribute('disabled', '');
  await expectAxeClean(page, 'DKT-361 server-only deploy');
});

test('the item banner reviews and sends a proposed grant', async ({ ownerPage: page }) => {
  const agent = await connectAgent('codex');
  try {
    const claim = await agent.call('claim_lead', {
      id: 'RCP-17',
      agent_label: 'dkt337-implementer',
    });
    expect(claim.isError, claim.text).toBe(false);
    const run_id = claim.structured.run_id as string;
    const grant = {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:dkt-337',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply the reviewed migration once.',
      red_lines: [{ operation: 'drop_database' }],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const asked = await agent.call('ask_owner', {
      id: 'RCP-17',
      run_id,
      question: 'May I apply the reviewed migration once?',
      context: 'The migration is ready.',
      why_it_matters: 'Shared Dev needs exact owner authority.',
      options: [
        {
          label: 'Approve one apply',
          description: 'Approve.',
          consequences: 'One use.',
          recommended: true,
        },
        { label: 'Do not apply', description: 'Decline.', consequences: 'No grant.' },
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
      proposed_grant: { approve_option: 'Approve one apply', grant },
    });
    expect(asked.isError, asked.text).toBe(false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/items/RCP-17');
    await page.getByRole('button', { name: /Answer .* on RCP-17/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('.q-grant-summary')).toContainText(grant.target);
    await expect(dialog.getByRole('textbox', { name: 'Exact target' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Edit details' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Exact target' })).toHaveValue(grant.target);
    await expectAxeClean(page, 'DKT-337 item grant answer', { include: '.dlg' });
    await dialog.getByRole('button', { name: 'Send answer' }).click();
    await expect(dialog).toHaveCount(0);
    const grants = await agent.call('list_grants', { item_id: 'RCP-17' });
    expect(grants.structured.grants).toMatchObject([
      { target: grant.target, source_kind: 'answer' },
    ]);
  } finally {
    await agent.close();
  }
});
