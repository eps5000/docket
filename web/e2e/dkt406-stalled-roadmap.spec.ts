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

test('a stalled chain uses the server headline on the Roadmap in both themes', async ({ page }) => {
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
    if (await passNonSuccess(route, response)) return;
    const body = await response.json();
    const epic = body.epics?.find((row: { id: string }) => row.id === 'STR-6');
    if (epic) epic.rollup = { ...epic.rollup, stalled: message };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/roadmap?**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.ranked?.rows?.length) {
      body.ranked.rows[0].stalled = message;
      body.ranked.rows[0].headline = {
        verdict: 'stuck',
        verdict_word: 'Stuck',
        text: 'Built, but nobody is doing the last production check.',
      };
    } else {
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
          headline: {
            verdict: 'stuck',
            verdict_word: 'Stuck',
            text: 'Built, but nobody is doing the last production check.',
          },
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
    await page.goto('/roadmap');
    const headline = page.locator('[data-roadmap-row] [data-epic-headline]').first();
    await expect(headline.locator('.epic-headline-verdict')).toHaveText('Stuck');
    await expect(headline.locator('[data-epic-sentence]')).toHaveText(
      'Built, but nobody is doing the last production check.',
    );
    await expect(page.locator('[data-roadmap-stalled]')).toHaveCount(0);
    await expectHeadlineFits(page, headline);
    await expectAxeClean(page, `stalled Roadmap ${theme}`, { themes: [theme] });
  }
});
