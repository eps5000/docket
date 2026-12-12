import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('a failed item load offers the complete error and code for copying', async ({
  ownerPage: page,
}) => {
  const message =
    'The decision record could not be saved. Keep this complete explanation when asking an agent for help.';
  const code = 'decision_records_decision_md';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/items/RCP-14', (route) =>
    route.fulfill({ status: 422, json: { error: { code, message } } }),
  );

  await page.goto('/items/RCP-14');
  const alert = page.getByRole('alert').filter({ hasText: message });
  await expect(alert).toContainText(code);
  const copy = alert.getByRole('button', { name: 'Copy error' });
  await expect(copy).toBeVisible();
  await copy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${message} (${code})`);
  await expect(alert).toContainText('Copied');

  await copy.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${message} (${code})`);
  await expectAxeClean(page, 'error copy control');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
