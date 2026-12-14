import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();
const screenshots = process.env.DOCKET_E2E_SCREENSHOTS;

test('Gameflow-shaped Board fits the first 900 px with No epic and full columns', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
  await page.route('**/api/work?**', async (route) => {
    const response = await route.fetch();
    if (!response.ok() || !route.request().url().includes('level=epics'))
      return route.fulfill({ response });
    const body = await response.json();
    if (!body.epics?.length || !body.no_epic?.length) return route.fulfill({ response });
    const template = body.epics[0];
    const statuses = ['inbox', 'planning', 'ready', 'progress', 'review', 'done'] as const;
    body.epics = Array.from({ length: 61 }, (_, index) => ({
      ...template,
      id: `STR-${1001 + index}`,
      title: `Gameflow epic ${index + 1}: build the creator workspace`,
      headline: {
        verdict: 'waiting',
        verdict_word: 'Waiting',
        text: `The creator workspace release for team ${index + 1} waits for the accessibility review and the data export from its upstream epic before planning can resume.`,
        at_epic: `STR-${2001 + index}`,
      },
      status: statuses[Math.floor(index / 11) % statuses.length],
      children: {
        total: 12,
        done: 5,
        by_status: { inbox: 2, progress: 5, done: 5 },
        for_you: 2,
        queued: 1,
        blocked: 1,
      },
      rollup: {
        rows: [],
        stalled: [11, 22, 23, 24, 33].includes(index)
          ? index === 33
            ? 'Stalled: holds up 4 epics; waiting on the production smoke check with the merged commit and deployed version; finish release checks and the engine closes it, nobody holds or has asked for it'
            : 'Stalled: holds up 2 epics; waiting on dispatch of a claimable Build ticket, nobody holds or has asked for it'
          : null,
        counts: {
          question: 2,
          packet: 0,
          owner_step: 0,
          known_gap: 1,
          problem: 1,
          outside_blocker: 1,
          partial_exit: 0,
        },
      },
    }));
    body.no_epic = [{ ...body.no_epic[0], count: 23 }];
    body.filter_counts.quick.active = 62;
    await route.fulfill({ response, json: body });
  });

  await page.goto('/work');
  const panel = page.locator('[data-card="epics"]');
  const board = panel.locator('[data-layout="board"]');
  await expect(board).toBeVisible();
  await expect(panel.locator('[data-loose-epic="STR"]')).toBeVisible();
  await expect(board.getByRole('button', { name: /Show all/ })).toHaveCount(6);
  const visibleTiles = await board.locator('a.epiccard').count();
  expect(visibleTiles).toBeGreaterThan(0);
  await expect(board.locator('[data-epic-line="title"]')).toHaveCount(visibleTiles);
  await expect(board.locator('[data-epic-line="progress"]')).toHaveCount(visibleTiles);
  await expect(board.locator('[data-size="tile"]')).toHaveCount(visibleTiles);
  await expect(board.locator('[data-epic-sentence]').first()).toContainText(
    'waits for the accessibility review',
  );
  await expect(board.locator('[data-epic-stalled]')).toHaveCount(0);

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    const bottom = await panel.evaluate((element) => element.getBoundingClientRect().bottom);
    expect(bottom, `${theme} Board panel bottom`).toBeLessThanOrEqual(900);
    if (screenshots)
      await page.screenshot({ path: join(screenshots, `dkt494-gameflow-board-${theme}.png`) });
    await expectAxeClean(page, `Gameflow-shaped Board ${theme}`, { themes: [theme] });
  }

  // Expansion is the route to every epic, including the Done column.
  for (const [status, count] of [
    ['Inbox', 11],
    ['Planning', 11],
    ['Ready', 11],
    ['In progress', 11],
    ['Review', 11],
    ['Done', 6],
  ] as const) {
    const column = board.getByRole('region', { name: status });
    await column.getByRole('button', { name: `Show all ${count}` }).click();
    await expect(column.locator('a.epiccard')).toHaveCount(count);
    await column.getByRole('button', { name: 'Show fewer' }).click();
  }

  await page.goto('/work?layout=list');
  const list = page.locator('[data-layout="list"]');
  await expect(list.locator('[data-epic-sentence]').first()).toContainText(
    'waits for the accessibility review',
  );
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    expect(
      await list.evaluate((element) => element.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(1440);
    if (screenshots)
      await page.screenshot({ path: join(screenshots, `dkt494-gameflow-list-${theme}.png`) });
    await expectAxeClean(page, `Gameflow-shaped List ${theme}`, { themes: [theme] });
  }
});
