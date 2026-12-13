/** DKT-379 scope and filters, carried forward to DKT-403's epic-only Board. */
import type { Page } from '@playwright/test';
import { expect, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
});

async function openWork(page: Page, scope: string, path = '/work') {
  await page.addInitScript((value) => sessionStorage.setItem('docket.scope', value), scope);
  await page.goto(path);
  await expect(page.locator('[data-card="epics"]')).toBeVisible();
}

const panel = (page: Page) => page.locator('[data-card="epics"]');
const tiles = (page: Page) => panel(page).locator('a.epiccard');

async function expandEpicColumns(page: Page) {
  const collapsed = panel(page).getByRole('button', { name: /^Show all/ });
  while (await collapsed.count()) await collapsed.first().click();
}

test('scope selectors and quick chips filter the whole epic Board', async ({ page }) => {
  await openWork(page, 'STR');
  const scope = page.getByRole('group', { name: 'Scope for the whole page' });
  await expect(scope.getByLabel('Epic')).toBeVisible();
  await expect(scope.getByLabel('Label')).toBeVisible();
  const chips = panel(page).getByRole('group', { name: 'Filter epics' });
  for (const name of ['Active', 'Startable', 'Waiting', 'Queued', 'Blocked', 'In progress']) {
    const chip = chips.getByRole('button', { name: new RegExp(`^${name} \\d+ epics$`) });
    const count = Number.parseInt((await chip.locator('b').textContent()) ?? '', 10);
    await chip.click();
    await expandEpicColumns(page);
    await expect(tiles(page)).toHaveCount(count);
    await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
  }
});
