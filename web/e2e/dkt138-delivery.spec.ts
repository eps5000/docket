import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';
import { assertDisposable, CONTAINER } from './fixtures/container';

useSeededContainer();

test('selected UTC report exposes source coverage and links in light and dark', async ({
  ownerPage: page,
}) => {
  assertDisposable();
  execFileSync('docker', [
    'cp',
    fileURLToPath(new URL('./fixtures/dkt138-sample.cjs', import.meta.url)),
    `${CONTAINER}:/tmp/dkt138-sample.cjs`,
  ]);
  execFileSync('docker', ['exec', CONTAINER, 'node', '/tmp/dkt138-sample.cjs']);
  await page.goto('/');
  await page.getByRole('link', { name: 'Delivery report' }).click();
  await expect(page.getByRole('heading', { name: 'Delivery report' })).toBeVisible();
  await page.getByLabel('Project').selectOption('GF');
  await page.getByLabel('From, UTC').fill('2026-11-30');
  await page.getByLabel('Before, UTC').fill('2026-12-01');
  await page.getByRole('button', { name: 'Show report' }).click();
  await expect(page.getByRole('heading', { name: 'Tickets · Ready to Done' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Activity · attempt time in window' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Token use' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pull requests' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'CI runs' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'GF-1' }).first()).toBeVisible();
  await expect(page.getByText('20 min', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-source-state="unavailable"]').first()).toBeVisible();
  await expectAxeClean(page, 'delivery report');
  const folder = process.env.DOCKET_E2E_SCREENSHOTS;
  if (folder) {
    mkdirSync(folder, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: join(folder, `dkt138-delivery-${theme}.png`), fullPage: true });
    }
  }
});
