/** DKT-263: one disposable seeded browser journey through the engine state surfaces. */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectAxeClean, unlock, useSeededContainer } from './fixtures';
import { setTheme, type ThemeName } from './fixtures/axe';
import { FACT_NAMES } from '../../shared/src/workflow/facts';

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
  const epicHeader = page.locator('[data-section="epic-header"]');
  await expect(epicHeader.locator('[data-epic-sentence]')).toHaveText(
    'Ready to build. No agent has started yet.',
  );
  for (const fact of FACT_NAMES) await expect(epicHeader).not.toContainText(fact);
  await expect(page.getByRole('tab', { name: /^Map/ })).toHaveAttribute('aria-selected', 'true');
  await capture(page, 'epic-map');
  await expectAxeClean(page, 'workflow epic map');
  await page.getByRole('tab', { name: /^Planning/ }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Planned before the workflow model');
  await expect(page.getByRole('tabpanel')).not.toContainText('Current:');
  await expect(page.getByRole('tabpanel')).not.toContainText('No planning set submitted yet');
  await capture(page, 'epic-planning');
  await expectAxeClean(page, 'workflow epic planning');
  await page.setViewportSize({ width: 1024, height: 768 });
  await capture(page, 'epic-planning-narrow');
  await expectAxeClean(page, 'workflow epic planning narrow');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto('/work');
  await expect(page.locator('[data-layout="board"] .epiccard').first()).toBeVisible();
  await capture(page, 'work-board');
  await expectAxeClean(page, 'workflow Work board');
  await page.goto('/work?layout=list');
  await expect(page.locator('[data-layout="list"] [data-row]').first()).toBeVisible();
  await capture(page, 'work-list');
  await expectAxeClean(page, 'workflow Work list');
  await page.goto('/work?layout=map');
  const mapCard = page.locator(
    '.pm-node[data-pid="RCP-1"][data-map-target="/items/RCP-1?tab=map"]',
  );
  await expect(mapCard).toBeVisible();
  await expect(page.locator('.pm-node[data-pid="RCP-14"]')).toHaveCount(0);
  await capture(page, 'work-map');
  await expectAxeClean(page, 'workflow Work map');

  await page.goto('/');
  await expect(page.locator('#needs-you')).toBeVisible();
  await expect(page.locator('#needs-you .workflow-line').first()).toBeVisible();
  await expect(
    page.locator('#needs-you [data-owner-actions] .workflow-next').first(),
  ).toContainText('next: you');
  await expect(page.locator('#needs-you [data-owner-actions]')).not.toContainText(
    'next: implementer',
  );
  const needsBounds = await page.locator('#needs-you').boundingBox();
  expect(needsBounds).not.toBeNull();
  expect(needsBounds!.y + needsBounds!.height).toBeLessThanOrEqual(900);
  await capture(page, 'needs-you');
  await expectAxeClean(page, 'workflow Needs You');
  await page.setViewportSize({ width: 1024, height: 768 });
  await capture(page, 'needs-you-narrow');
  await expectAxeClean(page, 'workflow Needs You narrow');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
});
