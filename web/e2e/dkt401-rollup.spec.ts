import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('epic and No epic show ticket actions above tabs in both themes at 1440x900', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The sample seed has no open loose asks; inject the same API row shape used
  // by the domain fixture to exercise this page's action navigation.
  await page.route('**/api/projects/RCP/no-epic', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      rollup: { rows: unknown[]; counts: Record<string, number> };
    };
    body.rollup.rows.push({
      kind: 'question',
      item_id: 'RCP-20',
      item_title: 'Offline mode spike',
      text: 'Choose the route?',
      action_label: 'Answer',
      action_href: '/items/RCP-20',
    });
    body.rollup.counts.question = 1;
    await route.fulfill({ response, json: body });
  });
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
    const loose = page.getByRole('region', { name: 'Across its tickets' });
    await expect(loose.getByText('Offline mode spike')).toBeVisible();
    await expectAxeClean(page, 'No epic roll-up', { themes: [theme] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await loose.getByRole('link', { name: 'Answer' }).click();
    await expect(page).toHaveURL(/\/items\/RCP-20$/);
  }
});
