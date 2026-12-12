import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';
import type { Locator, Page } from '@playwright/test';

useSeededContainer();

async function expectStalledFlagFits(page: Page, flag: Locator) {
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

test('a stalled chain is visible on Roadmap, Work tile and node, and epic page in both themes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
  const message =
    'Stalled: holds up 2 epics; waiting on Production smoke, nobody holds or has asked for it';
  await page.route('**/api/work?**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const epic = body.epics?.find((row: { id: string }) => row.id === 'STR-6');
    if (epic) epic.rollup = { ...epic.rollup, stalled: message };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/roadmap?**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.ranked?.rows?.length) body.ranked.rows[0].stalled = message;
    else {
      body.ranked.rows = [
        {
          id: 'STR-6',
          project: 'STR',
          title: 'Stalled epic',
          rank: 1,
          status: 'ready',
          workflow_state: {
            phase: 'build',
            substatus: 'queued',
            next_owner: 'producer',
            next_action: 'Production smoke',
          },
          blockers: { total: 0, items: [] },
          derived_blockers: { total: 0, items: [] },
          progress: { done: 0, total: 0, active: 0, queued: 0, blocked: 0 },
          producer: { state: 'none' },
          paused: false,
          held: false,
          unknown: [],
          stalled: message,
        },
      ];
      body.ranked.total = 1;
    }
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.rollup = { ...body.rollup, stalled: message };
    await route.fulfill({ response, json: body });
  });

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/work');
    await expect(page.locator('a.epiccard[href="/items/STR-6?tab=map"]')).toContainText(
      'Stalled: holds up 2 epics',
    );
    await expectStalledFlagFits(
      page,
      page.locator('a.epiccard[href="/items/STR-6?tab=map"] [data-epic-signal="stalled"]'),
    );
    await expectAxeClean(page, `stalled Work tile ${theme}`, { themes: [theme] });

    await page.goto('/work?layout=map');
    await expect(page.locator('[data-pid="STR-6"] .pm-stalled')).toHaveText(message);
    await expectStalledFlagFits(page, page.locator('[data-pid="STR-6"] .pm-stalled'));
    await expectAxeClean(page, `stalled Work Map ${theme}`, { themes: [theme] });

    await page.goto('/items/STR-6');
    await expect(page.locator('[data-epic-stalled]')).toHaveText(message);
    await expectStalledFlagFits(page, page.locator('[data-epic-stalled]'));
    await expectAxeClean(page, `stalled epic page ${theme}`, { themes: [theme] });

    await page.goto('/roadmap');
    await expect(page.locator('[data-roadmap-stalled]').first()).toHaveText(message);
    await expectStalledFlagFits(page, page.locator('[data-roadmap-stalled]').first());
    await expectAxeClean(page, `stalled Roadmap ${theme}`, { themes: [theme] });
  }
});
