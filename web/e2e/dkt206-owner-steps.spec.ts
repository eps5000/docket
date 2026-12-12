/** DKT-351: the ahead batch remains compact and separate from current Needs You work. */
import type { OverviewResponse } from '@docket/shared';
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test('future owner steps open from one Overview batch and fit with Needs You', async ({ page }) => {
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  const rows: OverviewResponse['owner_steps_ahead']['rows'] = [
    {
      key: 'RCP-17/host_install/tools/docket-sync',
      item_id: 'RCP-17',
      item_title: 'Sync helper',
      project: 'RCP',
      epic: { id: 'RCP-4', title: 'First epic' },
      phase: 'queued',
      kind: 'host_install',
      target: 'tools/docket-sync',
      source: 'shared_change',
      text: 'Install the sync helper on the host.',
      waits_on: 'the reviewed change to merge.',
    },
    {
      key: 'RCP-18/release_review/launch',
      item_id: 'RCP-18',
      item_title: 'Release review',
      project: 'RCP',
      epic: { group: 'no-epic', project: 'RCP' },
      phase: 'in_progress',
      kind: 'release_review',
      target: 'launch',
      source: 'declared',
      text: 'Review the launch.',
      waits_on: 'the agent to send the review packet.',
    },
  ];
  rows.push(
    ...Array.from({ length: 28 }, (_, n) => ({
      ...rows[0]!,
      key: `RCP-${n + 19}/host_install/tools/docket-sync`,
      item_id: `RCP-${n + 19}`,
      item_title: `Sync helper ${n + 19}`,
    })),
  );
  let batch: OverviewResponse['owner_steps_ahead'] = {
    count: 30,
    queued: 29,
    in_progress: 1,
    rows,
  };
  await page.route('**/api/overview?**', async (route) => {
    try {
      const response = await route.fetch();
      const data = (await response.json()) as OverviewResponse;
      await route.fulfill({ response, json: { ...data, owner_steps_ahead: batch } });
    } catch (error) {
      // Reload can dispose a background refresh as the page closes.
      if (
        !/Response has been disposed|Target page, context or browser has been closed|Test ended/.test(
          String(error),
        )
      )
        throw error;
    }
  });
  await page.goto('/');
  const ahead = page.locator('[data-section="owner-steps-ahead"]');
  const toggle = ahead.getByRole('button', {
    name: /Coming up for you.*30 owner steps.*queued and in-progress work/,
  });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#needs-you')).toBeVisible();
  const badgeCount = await page
    .locator('[data-needs-you-count]')
    .first()
    .getAttribute('data-needs-you-count');
  const top = await page.locator('#needs-you').boundingBox();
  expect(top?.y).toBeLessThan(900);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await toggle.click();
  await expect(ahead.getByRole('heading', { name: 'RCP-4 · First epic' })).toBeVisible();
  await expect(ahead.getByRole('heading', { name: 'No epic · RCP' })).toBeVisible();
  const scroller = ahead.getByRole('region', { name: 'Upcoming owner steps' });
  await expect(scroller.locator('li')).toHaveCount(30);
  expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  );
  const openNeedsYou = await page.locator('#needs-you').boundingBox();
  expect(openNeedsYou?.y).toBeLessThan(900);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await expect(ahead.getByRole('link', { name: /RCP-17.*Sync helper/ })).toHaveAttribute(
    'href',
    '/items/RCP-17',
  );
  await expect(ahead).toContainText('Install the sync helper on the host.');
  await expect(ahead).toContainText('Waits for: the reviewed change to merge.');
  expect(
    await page.locator('[data-needs-you-count]').first().getAttribute('data-needs-you-count'),
  ).toBe(badgeCount);
  const axe = await expectAxeClean(page, 'DKT-351 owner steps ahead');
  expect(axe.map((result) => result.theme)).toEqual(['light', 'dark']);

  batch = { count: 0, queued: 0, in_progress: 0, rows: [] };
  await page.reload();
  await expect(ahead).toHaveCount(0);
});
