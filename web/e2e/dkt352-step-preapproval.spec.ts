/** DKT-352: the future-step batch grants one exact install without making a current ask. */
import type { OverviewResponse } from '@docket/shared';
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test('one-click host preapproval stays compact and leaves Needs You unchanged', async ({
  page,
}) => {
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  const row: OverviewResponse['owner_steps_ahead']['rows'][number] = {
    key: 'DKT-193/host_install/tools/docket-sync',
    item_id: 'DKT-193',
    item_title: 'Sync helper',
    project: 'DKT',
    phase: 'queued',
    kind: 'host_install',
    target: 'tools/docket-sync',
    source: 'declared',
    declared_at: '2026-12-09T12:00:00.000Z',
    text: 'Install the reviewed sync helper on the host.',
    waits_on: 'the reviewed change to merge.',
    preapproval: 'eligible',
  };
  const batch: OverviewResponse['owner_steps_ahead'] = {
    count: 2,
    queued: 2,
    in_progress: 0,
    rows: [
      row,
      {
        ...row,
        key: 'DKT-194/release_review/launch',
        item_id: 'DKT-194',
        item_title: 'Release',
        kind: 'release_review',
        target: 'launch',
        text: 'Accept or defer the release.',
        preapproval: undefined,
      },
    ],
  };
  await page.route('**/api/overview?**', async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as OverviewResponse;
    await route.fulfill({ response, json: { ...data, owner_steps_ahead: batch } });
  });
  const posts: unknown[] = [];
  await page.route('**/api/items/DKT-193/owner-steps/preapprove', async (route) => {
    posts.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ mutation_id: 'mut_1', grant: { id: 'grt_1' } }),
    });
  });
  await page.goto('/');
  const ahead = page.locator('[data-section="owner-steps-ahead"]');
  await ahead.getByRole('button', { name: /Coming up for you.*2 owner steps/ }).click();
  const needsCount = await page
    .locator('[data-needs-you-count]')
    .first()
    .getAttribute('data-needs-you-count');
  await expect(ahead.getByText(/agent may install.*tools\/docket-sync/i)).toBeVisible();
  await expect(ahead.getByText('Grant details')).toBeVisible();
  await expect(ahead.getByText(/Source declaration:/)).toBeHidden();
  await expect(ahead.getByRole('button', { name: 'Approve once' })).toHaveCount(1);
  await expect(ahead.getByText('Accept or defer the release.')).toBeVisible();
  await ahead.getByRole('button', { name: 'Approve once' }).click();
  await expect(ahead.getByText('Preapproved')).toBeVisible();
  await expect(ahead.getByText('Preapproved')).toBeFocused();
  expect(posts).toEqual([
    { kind: 'host_install', target: 'tools/docket-sync', declared_at: row.declared_at },
  ]);
  expect(
    await page.locator('[data-needs-you-count]').first().getAttribute('data-needs-you-count'),
  ).toBe(needsCount);
  expect((await page.locator('#needs-you').boundingBox())?.y).toBeLessThan(900);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const axe = await expectAxeClean(page, 'DKT-352 owner-step preapproval');
  expect(axe.map((result) => result.theme)).toEqual(['light', 'dark']);
});
