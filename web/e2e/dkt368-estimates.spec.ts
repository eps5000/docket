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
  const inspectWidth = () =>
    page.evaluate(() => {
      const viewport = document.documentElement.clientWidth;
      const offenders = [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((element) => {
          if (element.getBoundingClientRect().right <= viewport + 1) return false;
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (/^(auto|scroll|hidden|clip)$/.test(getComputedStyle(parent).overflowX))
              return false;
          }
          return true;
        })
        .slice(0, 8)
        .map((element) => ({
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === 'string' ? element.className.slice(0, 80) : '',
          right: Math.round(element.getBoundingClientRect().right),
        }));
      return { document: document.documentElement.scrollWidth, viewport, offenders };
    });
  const before = await inspectWidth();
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
  const after = await inspectWidth();
  expect(before.document, JSON.stringify({ before, after })).toBeLessThanOrEqual(
    before.viewport + 1,
  );
  expect(after.document, JSON.stringify({ before, after })).toBeLessThanOrEqual(after.viewport + 1);
});
