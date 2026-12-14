import { existsSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('clean browser test', async ({ page }) => {
  test.skip(process.env.DKT692_CASE !== 'clean');
  await page.setContent('<main>clean browser test</main>');
  await expect(page.locator('main')).toHaveText('clean browser test');
});

test('repeated first-try browser failure', async ({ page }, testInfo) => {
  test.skip(process.env.DKT692_CASE !== 'repeated');
  await page.setContent('<main>repeated first try</main>');
  await expect(page.locator('main')).toHaveText('repeated first try');
  if (testInfo.retry === 0) expect('first try').toBe('passed');
});

test('one-off first-try browser failure', async ({ page }, testInfo) => {
  test.skip(process.env.DKT692_CASE !== 'one-off');
  await page.setContent('<main>one-off first try</main>');
  await expect(page.locator('main')).toHaveText('one-off first try');
  const marker = process.env.DKT692_ONCE_MARKER;
  if (!marker) throw new Error('Missing one-off marker');
  if (testInfo.retry === 0 && !existsSync(marker)) {
    writeFileSync(marker, 'attempted');
    expect('first try').toBe('passed');
  }
});
