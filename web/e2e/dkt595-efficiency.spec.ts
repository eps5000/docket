import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';
import type { EstimateTrendsResponse } from '@docket/shared';

useSeededContainer();
test('Delivery explains project usage and distinguishes unavailable readings', async ({
  ownerPage: page,
}, testInfo) => {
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
          ...['2026-11-16', '2026-11-09', '2026-11-02'].map((week) => ({
            week,
            finished: 118,
            tokens: 72100000,
            usd: 18.07,
            steps: 439,
            context: 164000,
            outside: 0.12,
          })),
        ],
      },
    ];
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  const table = page.getByRole('table', { name: 'Usage per finished ticket by week' });
  await expect(page.getByText('About the same', { exact: true }).first()).toBeVisible();
  await expect(table.getByText('73.5M tokens, about $18.41')).toBeVisible();
  await expect(table.getByText('Not measured', { exact: true })).toHaveCount(6);
  await expect(table.getByText('Not counted then', { exact: true })).toHaveCount(1);
  await expect(table.getByText('15%')).toBeVisible();
  await expect(table.getByText('Not available').first()).toBeVisible();
  await expect(table.locator('tbody tr')).toHaveCount(6);
  const scans = await expectAxeClean(page, 'project usage');
  expect(scans.map((scan) => scan.violations)).toEqual([0, 0]);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(page.locator('body')).toHaveAttribute('data-theme', theme);
    expect(
      await table.evaluate(
        (el) =>
          el.getBoundingClientRect().top >= 0 &&
          el.getBoundingClientRect().left >= 0 &&
          el.getBoundingClientRect().right <= window.innerWidth &&
          el.getBoundingClientRect().bottom <= window.innerHeight &&
          el.scrollWidth <= el.parentElement!.clientWidth,
      ),
    ).toBe(true);
    const dir = process.env.DOCKET_E2E_SCREENSHOTS || testInfo.outputDir;
    mkdirSync(dir, { recursive: true });
    const name = 'dkt595-' + theme + '.png';
    const capture = await page.screenshot({ path: join(dir, name) });
    console.log(name, createHash('sha256').update(capture).digest('hex'));
  }
});
