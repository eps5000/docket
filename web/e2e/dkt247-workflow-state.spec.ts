/** DKT-263: one disposable seeded browser journey through the engine state surfaces. */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectAxeClean, unlock, useSeededContainer } from './fixtures';
import { setTheme, type ThemeName } from './fixtures/axe';

useSeededContainer();

const screenshotDir = fileURLToPath(new URL('../../docs/screenshots/dkt-263/', import.meta.url));

async function capture(page: Page, name: string) {
  if (process.env.DOCKET_CAPTURE_SCREENSHOTS !== '1') return;
  mkdirSync(screenshotDir, { recursive: true });
  for (const theme of ['light', 'dark'] as ThemeName[]) {
    await setTheme(page, theme);
    await page.screenshot({ path: `${screenshotDir}/${name}-${theme}.png` });
  }
}

test('shows workflow state across item, planning, Work, Needs You and maps', async ({ page }) => {
  test.setTimeout(120_000);
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));

  await page.goto('/items/RCP-14');
  const header = page.locator('[data-section="header"]');
  await expect(header.locator('.workflow-substatus')).toBeVisible();
  await expect(header).toContainText('next:');
  await capture(page, 'item');
  await expectAxeClean(page, 'workflow item');

  await page.goto('/items/RCP-1');
  await expect(page.getByRole('tab', { name: /^Map/ })).toHaveAttribute('aria-selected', 'true');
  await capture(page, 'epic-map');
  await expectAxeClean(page, 'workflow epic map');
  await page.getByRole('tab', { name: /^Planning/ }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Explore');
  await capture(page, 'epic-planning');
  await expectAxeClean(page, 'workflow epic planning');

  await page.goto('/work');
  await expect(page.locator('[data-layout="board"] .workflow-line').first()).toBeVisible();
  await capture(page, 'work-board');
  await expectAxeClean(page, 'workflow Work board');
  await page.goto('/work?layout=list');
  await expect(page.locator('[data-layout="list"] .workflow-line').first()).toBeVisible();
  await capture(page, 'work-list');
  await expectAxeClean(page, 'workflow Work list');
  await page.goto('/work?layout=map');
  const mapCard = page.locator('.pm-node[title*=" · "]').first();
  await expect(mapCard).toBeVisible();
  await capture(page, 'work-map');
  await expectAxeClean(page, 'workflow Work map');

  await page.goto('/');
  await expect(page.locator('#needs-you')).toBeVisible();
  await expect(page.locator('#needs-you .workflow-line').first()).toBeVisible();
  const needsBounds = await page.locator('#needs-you').boundingBox();
  expect(needsBounds).not.toBeNull();
  expect(needsBounds!.y + needsBounds!.height).toBeLessThanOrEqual(900);
  await capture(page, 'needs-you');
  await expectAxeClean(page, 'workflow Needs You');
});
