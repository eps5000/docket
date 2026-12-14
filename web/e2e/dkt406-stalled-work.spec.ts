import {
  expect,
  expectAxeClean,
  passNonSuccess,
  setTheme,
  test,
  unlock,
  useSeededContainer,
} from './fixtures';
import type { Locator, Page } from '@playwright/test';

useSeededContainer();

async function expectHeadlineFits(page: Page, flag: Locator) {
  await flag.scrollIntoViewIfNeeded();
  await expect(flag).toBeInViewport({ ratio: 0.95 });
  const bounds = await flag.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.width);
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.height);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test('a stalled chain uses the server headline on the Work tile in both themes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
  const message = 'The release check is waiting for an agent to pick it up.';
  await page.route('**/api/work?**', async (route) => {
    const response = await route.fetch();
    if (await passNonSuccess(route, response)) return;
    const body = await response.json();
    const epic = body.epics?.find((row: { id: string }) => row.id === 'STR-6');
    if (epic) {
      epic.rollup = { ...epic.rollup, stalled: 'Old stalled detail must stay off the tile' };
      epic.headline = { verdict: 'stuck', verdict_word: 'Stuck', text: message };
    }
    await route.fulfill({ response, json: body });
  });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/work');
    const tile = page.locator('a.epiccard[href="/items/STR-6?tab=map"]');
    await expect(tile.locator('[data-epic-sentence]')).toHaveText(message);
    await expect(tile.locator('[data-epic-stalled]')).toHaveCount(0);
    await expectHeadlineFits(page, tile.locator('[data-epic-headline]'));
    await expectAxeClean(page, `stalled Work tile ${theme}`, { themes: [theme] });
  }
});
