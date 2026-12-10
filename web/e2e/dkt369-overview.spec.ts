/** DKT-369: the Delivery speed card stays accessible in Overview's existing layout. */
import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
});

test('card, Needs you and both themes fit at desktop and phone widths', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => sessionStorage.setItem('docket.scope', 'RCP'));
  await page.reload();
  const card = page.locator('[data-card="delivery-speed"]');
  await expect(card).toBeVisible();
  await expect(card.getByRole('table')).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open report' })).toBeVisible();
  await expect(page.locator('#needs-you')).toBeVisible();
  const needsBox = await page.locator('#needs-you').boundingBox();
  expect(needsBox).not.toBeNull();
  expect(needsBox!.y).toBeLessThan(900);

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAxeClean(page, `DKT-369 Overview ${theme} at 1440x900`);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await expectAxeClean(page, 'DKT-369 Overview at phone width');

  await page.evaluate(() => sessionStorage.setItem('docket.scope', 'all'));
  await page.reload();
  await expect(card.getByRole('heading', { name: 'Delivery speed · All projects' })).toBeVisible();
  await expect(card.getByRole('table')).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open report' })).toHaveAttribute(
    'href',
    '/reports/delivery',
  );
  const allOverflow = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const offenders = Array.from(document.querySelectorAll('body *'))
      .filter((element) => element.getBoundingClientRect().right > width + 0.5)
      .slice(-12)
      .map((element) => ({
        tag: element.tagName,
        className: String(element.className).slice(0, 80),
        right: Math.round(element.getBoundingClientRect().right * 10) / 10,
      }));
    return { pixels: document.documentElement.scrollWidth - width, offenders };
  });
  expect(allOverflow.pixels, JSON.stringify(allOverflow.offenders)).toBeLessThanOrEqual(0);
  const lowerColumns = await page
    .locator('.overview .dash-row.two')
    .evaluate((row) => getComputedStyle(row).gridTemplateColumns.split(' ').length);
  expect(lowerColumns).toBe(1);
  const deferredButton = page.getByRole('button', { name: 'Create test ticket' });
  if (await deferredButton.count()) {
    const buttonBox = await deferredButton.first().boundingBox();
    expect(buttonBox).not.toBeNull();
    expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(390);
  }
  await expectAxeClean(page, 'DKT-369 All projects at phone width');
  await page.setViewportSize({ width: 1440, height: 900 });
  const allNeedsBox = await page.locator('#needs-you').boundingBox();
  expect(allNeedsBox).not.toBeNull();
  expect(allNeedsBox!.y).toBeLessThan(900);
  await expectAxeClean(page, 'DKT-369 All projects at 1440x900');
});
