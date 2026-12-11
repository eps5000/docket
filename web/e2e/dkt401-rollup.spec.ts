import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('epic and No epic show ticket actions above tabs in both themes at 1440x900', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/items/RCP-1');
    const section = page.getByRole('region', { name: 'Across its tickets' });
    await expect(section).toBeVisible();
    await expect(section.getByRole('link', { name: /Open packet/ }).first()).toHaveAttribute(
      'href',
      /review/,
    );
    await expectAxeClean(page, 'Epic roll-up', { themes: [theme] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await section
      .getByRole('link', { name: /Open packet/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/review\/RCP-/);

    await page.goto('/items/RCP-14');
    await expect(page.locator('a.epiclink')).toHaveAttribute('href', '/items/RCP-1#across-tickets');

    await page.goto('/projects/RCP/no-epic');
    await expect(page.getByRole('heading', { name: 'No epic' })).toBeVisible();
    await expectAxeClean(page, 'No epic roll-up', { themes: [theme] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
  }
});
