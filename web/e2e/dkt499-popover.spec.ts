import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test('the update popup covers the Completed per hour panel at 1440x900', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.context().addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page
    .getByRole('group', { name: 'Time window' })
    .getByRole('button', { name: '24h' })
    .click();
  const chart = page.locator('[data-card="completed-chart"]');
  await expect(chart.getByRole('heading', { name: 'Completed per hour' })).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  await page.locator('[data-version-indicator] button').click();
  const popup = page.getByRole('dialog', { name: 'Docket installation and updates' });
  await expect(popup).toBeVisible();
  await chart.scrollIntoViewIfNeeded();

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    const layout = await popup.evaluate((node, chartSelector) => {
      const rect = node.getBoundingClientRect();
      const chartRect = document.querySelector(chartSelector)!.getBoundingClientRect();
      const firstRow = node.querySelector('.version-popup-head')!.getBoundingClientRect();
      const inset = 8;
      const points = {
        firstRow: [firstRow.left + firstRow.width / 2, firstRow.top + firstRow.height / 2],
        center: [rect.left + rect.width / 2, rect.top + rect.height / 2],
        topLeft: [rect.left + inset, rect.top + inset],
        topRight: [rect.right - inset, rect.top + inset],
        bottomLeft: [rect.left + inset, rect.bottom - inset],
        bottomRight: [rect.right - inset, rect.bottom - inset],
      };
      return {
        overlapsChart:
          rect.left < chartRect.right &&
          rect.right > chartRect.left &&
          rect.top < chartRect.bottom &&
          rect.bottom > chartRect.top,
        topmost: Object.fromEntries(
          Object.entries(points).map(([name, [x, y]]) => [
            name,
            node.contains(document.elementFromPoint(x!, y!)),
          ]),
        ),
      };
    }, '[data-card="completed-chart"]');
    expect(layout.overlapsChart, `${theme}: popup must overlap the chart to test layering`).toBe(
      true,
    );
    expect(
      layout.topmost,
      `${theme}: popup must be topmost at its first row, centre and corners`,
    ).toEqual({
      firstRow: true,
      center: true,
      topLeft: true,
      topRight: true,
      bottomLeft: true,
      bottomRight: true,
    });
  }
  await expectAxeClean(page, 'update popup over Completed per hour');
});
