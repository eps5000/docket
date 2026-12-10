import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('estimates section keeps its tables scrollable and axe-clean in both themes', async ({
  ownerPage: page,
}) => {
  await page.route('**/api/reports/estimates?**', async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        project: 'GF',
        start: url.searchParams.get('start'),
        end: url.searchParams.get('end'),
        generated_at: new Date().toISOString(),
        weeks: [],
        projects: [],
        epics: [],
        ticket_rows: [],
        baseline: [],
        verdicts: [],
      }),
    });
  });
  await page.goto('/reports/delivery?project=GF&start=2026-12-09&end=2026-12-11');
  await expect(page.getByRole('heading', { name: 'Estimates and phases' })).toBeVisible();
  await expect(page.getByRole('row', { name: /GF-538.*postmortem baseline/i })).toBeVisible();
  await expectAxeClean(page, 'delivery estimates');

  await page.setViewportSize({ width: 375, height: 812 });
  const byWeek = page.getByRole('region', { name: 'Estimates by week' });
  await expect(byWeek).toBeVisible();
  expect(await byWeek.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page
    .getByRole('row', { name: /GF-538.*postmortem baseline/i })
    .getByRole('button', { name: 'Show tickets for GF-538 baseline' })
    .click();
  const ticketTable = page.getByRole('region', { name: 'GF-538 baseline tickets' });
  await expect(ticketTable).toBeVisible();
  expect(await ticketTable.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expectAxeClean(page, 'expanded delivery estimates');
  const width = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(width.document, JSON.stringify(width)).toBeLessThanOrEqual(width.viewport + 1);
});
