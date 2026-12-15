/** DKT-404: grouped owner asks keep the existing question dialog and counts. */
import type { OverviewResponse } from '@docket/shared';
import { connectAgent, expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('a grouped question clears after refetch; Needs you and Coming up fit in both themes', async ({
  ownerPage: page,
}) => {
  await page.unroute('**/api/needs-you**');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  const agent = await connectAgent('codex');
  try {
    const claim = await agent.call('claim_lead', { id: 'RCP-17', agent_label: 'dkt404-e2e' });
    expect(claim.isError, claim.text).toBe(false);
    const run_id = claim.structured.run_id as string;
    const asked = await agent.call('ask_owner', {
      id: 'RCP-17',
      run_id,
      question: 'Which grouped route should this ticket use?',
      context: 'The route choice affects the owner journey.',
      why_it_matters: 'The ticket needs one decision.',
      options: [
        {
          label: 'Use the epic route',
          description: 'Open the epic first.',
          consequences: 'The epic is the entry point.',
          recommended: true,
        },
        {
          label: 'Use the ticket route',
          description: 'Open the ticket first.',
          consequences: 'The ticket is the entry point.',
        },
      ],
      recommendation_reason: 'The epic keeps related work together.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Owner route',
        boundary: 'Owner decision',
      },
    });
    expect(asked.isError, asked.text).toBe(false);

    const batch: OverviewResponse['owner_steps_ahead'] = {
      count: 2,
      queued: 2,
      in_progress: 0,
      rows: [
        {
          key: 'RCP-17/host_install/one',
          item_id: 'RCP-17',
          item_title: 'First',
          project: 'RCP',
          epic: { id: 'RCP-4', title: 'First epic' },
          phase: 'queued',
          kind: 'host_install',
          target: 'one',
          source: 'shared_change',
          text: 'Install first.',
          waits_on: 'the reviewed change to merge.',
        },
        {
          key: 'RCP-18/host_install/two',
          item_id: 'RCP-18',
          item_title: 'Second',
          project: 'RCP',
          epic: { group: 'no-epic', project: 'RCP' },
          phase: 'queued',
          kind: 'host_install',
          target: 'two',
          source: 'shared_change',
          text: 'Install second.',
          waits_on: 'the reviewed change to merge.',
        },
      ],
    };
    await page.route('**/api/overview?**', async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as OverviewResponse;
      await route.fulfill({ response, json: { ...data, owner_steps_ahead: batch } });
    });
    await page.goto('/');
    const row = page.locator('[data-row="question"][data-item="RCP-17"]');
    const group = row.locator('xpath=ancestor::*[@data-needs-epic-group][1]');
    await expect(group).toBeVisible();
    const groupKey = await group.getAttribute('data-epic-key');
    const groupAfter = page.locator(`[data-needs-epic-group][data-epic-key="${groupKey}"]`);
    const countBefore = Number(await group.getAttribute('data-count'));
    const ahead = page.locator('[data-section="owner-steps-ahead"]');
    await ahead.getByRole('button', { name: /Coming up for you/ }).click();
    await expect(ahead.getByRole('heading', { name: 'RCP-4 · First epic' })).toBeVisible();
    await expect(ahead.getByRole('heading', { name: 'No epic · RCP' })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await expectAxeClean(page, 'DKT-404 grouped Needs you and Coming up at 1440x900');

    await row.getByRole('button', { name: /Answer .* on RCP-17/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const refetch = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/needs-you' &&
        response.request().method() === 'GET',
    );
    await dialog.getByRole('button', { name: 'Send answer' }).click();
    await refetch;
    await expect(row).toHaveCount(0);
    if (countBefore === 1) await expect(groupAfter).toHaveCount(0);
    else await expect(groupAfter).toHaveAttribute('data-count', String(countBefore - 1));
  } finally {
    // The answer also writes its decision (DKT-570), so a live refetch of the
    // overview can still be in this route when the test ends.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await agent.close();
  }
});
