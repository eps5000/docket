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
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('GF');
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
  const prs = page.getByRole('region', { name: 'Linked pull requests' });
  await expect(prs.getByRole('link', { name: 'acme/gameflow #1' })).toHaveAttribute(
    'href',
    'https://github.com/acme/gameflow/pull/1',
  );
  await expect(prs.getByText('19 min')).toBeVisible();
  await expect(prs.getByText('Open / censored')).toHaveCount(2);
  await expect(prs.getByText('Closed unmerged')).toBeVisible();
  const ci = page.getByRole('region', { name: 'Exact CI attempts' });
  await expect(ci.getByRole('link', { name: 'acme/gameflow run 101 / 2' })).toHaveAttribute(
    'href',
    'https://github.com/acme/gameflow/actions/runs/101/attempts/2',
  );
  await expect(page.getByText('1/2', { exact: true })).toBeVisible();
  await expect(ci.getByText('pending · Not finished')).toBeVisible();
  await expect(page.getByText('Ambiguous exact workflow association')).toBeVisible();
  await expect(page.getByRole('link', { name: 'GF-1' }).first()).toBeVisible();
  await expect(page.getByText('20 min', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-source-state="partial"]').first()).toBeVisible();
  await expectAxeClean(page, 'delivery report');
  const folder = process.env.DOCKET_E2E_SCREENSHOTS;
  if (folder) {
    mkdirSync(folder, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: join(folder, `dkt168-delivery-${theme}.png`), fullPage: true });
    }
  }
});
