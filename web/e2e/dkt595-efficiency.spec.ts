import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';
import type { EstimateTrendsResponse } from '@docket/shared';

useSeededContainer();
test('Delivery explains project usage and distinguishes unavailable readings', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Delivery report' }).click();
  const title = page.getByRole('heading', { name: /Usage per finished ticket ·/ });
  await expect(title).toBeVisible();
  await expect(page.getByText('Not enough data yet', { exact: true }).first()).toBeVisible();
  await page.route('**/api/reports/estimates?*', async (route) => {
    const response = await route.fetch();
    const body: EstimateTrendsResponse = await response.json();
    body.efficiency = [
      {
        project: body.project!,
        verdict: 'same',
        change: 0.13,
        weeks: [
          {
            week: '2026-12-07',
            finished: 175,
            tokens: 83100000,
            usd: 20.79,
            steps: 511,
            context: 162000,
            outside: 0.15,
          },
          {
            week: '2026-11-30',
            finished: 129,
            tokens: 73500000,
            usd: 18.41,
            steps: 443,
            context: 166000,
            outside: null,
          },
          {
            week: '2026-11-23',
            finished: 22,
            tokens: null,
            usd: null,
            steps: null,
            context: null,
            outside: null,
          },
        ],
      },
    ];
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  const table = page.getByRole('table', { name: 'Usage per finished ticket by week' });
  await expect(page.getByText('About the same', { exact: true }).first()).toBeVisible();
  await expect(table.getByText('73.5M tokens, about $18.41')).toBeVisible();
  await expect(table.getByText('Not measured', { exact: true })).toHaveCount(3);
  await expect(table.getByText('Not counted then', { exact: true })).toHaveCount(1);
  await expect(table.getByText('15%')).toBeVisible();
  await expect(table.getByText('Not available').first()).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    const scans = await expectAxeClean(page, 'project usage ' + theme);
    expect(scans.map((scan) => scan.violations)).toEqual([0, 0]);
    await setTheme(page, theme);
    await expect(page.locator('body')).toHaveAttribute('data-theme', theme);
    expect(
      await table.evaluate(
        (el) =>
          el.getBoundingClientRect().right <= window.innerWidth &&
          el.getBoundingClientRect().bottom <= window.innerHeight &&
          el.scrollWidth <= el.parentElement!.clientWidth,
      ),
    ).toBe(true);
    const dir = process.env.DOCKET_E2E_SCREENSHOTS;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, 'dkt595-' + theme + '.png') });
    }
  }
});
