import type { Page } from '@playwright/test';
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
});

async function openBoard(page: Page) {
  await page.goto('/work');
  await expect(page.locator('[data-layout="board"]')).toBeVisible();
}

test('stress seed Board shows epics only and opens an epic Map tab', async ({ page, request }) => {
  await openBoard(page);
  await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
  await expect(page.locator('[data-loose-epic="STR"]')).toBeVisible();
  for (const layout of ['board', 'list', 'map'] as const) {
    const response = await request.get(`/api/work?scope=STR&level=epics&layout=${layout}`);
    const work = (await response.json()) as { items: unknown[] };
    expect(work.items).toEqual([]);
  }
  const tile = page.locator('a.epiccard[href="/items/STR-6?tab=map"]');
  await expect(tile).toBeVisible();
  await tile.click();
  await expect(page).toHaveURL(/\/items\/STR-6\?tab=map$/);
  await expect(page.getByRole('tab', { name: 'Map' })).toHaveAttribute('aria-selected', 'true');
});

test('a label scope shows only matching epics and counts their No epic groups', async ({
  page,
  request,
}) => {
  await openBoard(page);
  await page.locator('.scopebtn').click();
  await page.getByRole('menuitemradio', { name: 'All projects' }).click();
  await page.getByRole('combobox', { name: 'Label' }).selectOption('ui-refresh');
  await expect(page).toHaveURL(/\/work\?label=ui-refresh$/);
  const board = page.locator('[data-layout="board"]');
  await expect(board.locator('a.epiccard')).toHaveCount(2);
  await expect(board.locator('a.epiccard[href="/items/RCP-1?tab=map"]')).toBeVisible();
  await expect(board.locator('a.epiccard[href="/items/RCP-2?tab=map"]')).toBeVisible();
  const response = await request.get(
    '/api/work?scope=all&label=ui-refresh&level=epics&layout=board',
  );
  const view = (await response.json()) as {
    epics: { id: string }[];
    no_epic: unknown[];
    filter_counts: { quick: { active: number } };
  };
  expect(view.epics.map((epic) => epic.id)).toEqual(['RCP-1', 'RCP-2']);
  expect(view.no_epic).toEqual([]);
  expect(view.filter_counts.quick.active).toBe(2);
});

test('Gameflow-sized epic fixture fits the first 25 Inbox epics and passes axe in both themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/work?**', async (route) => {
    const response = await route.fetch();
    if (!response.ok() || !route.request().url().includes('level=epics'))
      return route.fulfill({ response });
    const body = await response.json();
    if (!body.epics?.length) return route.fulfill({ response });
    const template = body.epics[0];
    body.epics = Array.from({ length: 61 }, (_, n) => ({
      ...template,
      id: `STR-${1001 + n}`,
      title: `Gameflow-sized epic ${n + 1}`,
      status:
        n < 25
          ? 'inbox'
          : n < 35
            ? 'planning'
            : n < 45
              ? 'ready'
              : n < 52
                ? 'progress'
                : n < 57
                  ? 'review'
                  : 'done',
    }));
    body.filter_counts.quick.active = body.epics.length + (body.no_epic?.length ?? 0);
    await route.fulfill({ response, json: body });
  });
  await openBoard(page);
  const inbox = page.getByRole('region', { name: 'Inbox' });
  await expect(inbox.locator('a.epiccard')).toHaveCount(5);
  await expect(inbox.getByRole('button', { name: 'Show all 25' })).toBeVisible();
  const fits = await page
    .locator('[data-layout="board"]')
    .evaluate((board) => board.getBoundingClientRect().bottom <= 900);
  expect(fits).toBe(true);
  await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
  await expectAxeClean(page, 'epic Board with 61 epics at 1440x900');
});
