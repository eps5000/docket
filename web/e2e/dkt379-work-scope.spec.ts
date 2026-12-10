import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';
import type { Page } from '@playwright/test';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
  });
});

async function openWork(page: Page, scope: string) {
  await page.addInitScript((value) => sessionStorage.setItem('docket.scope', value), scope);
  await page.goto('/work');
  await expect(page.getByRole('heading', { name: /^Tickets · \d+ open$/ })).toBeVisible();
}

const epics = (page: Page) => page.locator('[data-card="epics"]');
const tickets = (page: Page) => page.locator('[data-tickets-panel]');

test('quick filters change epic tiles while the board keeps every ticket', async ({ page }) => {
  await openWork(page, 'STR');
  await expect(page.locator('[data-layout="board"]')).toHaveAttribute('aria-busy', 'false');
  const panel = epics(page);
  const board = tickets(page);
  const scope = page.getByRole('group', { name: 'Scope for the whole page' });
  await expect(scope.getByLabel('Epic')).toBeVisible();
  await expect(scope.getByLabel('Label')).toBeVisible();
  const group = panel.getByRole('group', { name: 'Filter epics' });
  const boardTotal = async () =>
    (await board.locator('[data-layout="board"] .colh > span').allTextContents()).reduce(
      (sum, count) => sum + Number(count),
      0,
    );
  const total = await boardTotal();
  let looseSeen = 0;
  for (const name of ['Active', 'Startable', 'Waiting', 'Queued', 'Blocked', 'In progress']) {
    const chip = group.getByRole('button', { name: new RegExp(`^${name} \\d+ epics$`) });
    const count = Number.parseInt((await chip.locator('b').textContent()) ?? '', 10);
    await chip.click();
    await expect.poll(boardTotal).toBe(total);
    await expect(
      panel.getByRole('heading', { name: new RegExp(`^Epics · ${count}( of \\d+)?$`) }),
    ).toBeVisible();
    await expect(panel.locator('.epiccard')).toHaveCount(count);
    const target = name === 'In progress' ? 'progress' : name.toLowerCase();
    const response = await page.request.get(
      `/api/work?scope=STR&layout=board&filter_target=epics&quick=${target}`,
    );
    const data = (await response.json()) as { loose_matched?: { count: number } };
    if (data.loose_matched?.count) {
      looseSeen++;
      await expect(panel.getByText('Tickets with no epic')).toBeVisible();
    }
  }
  expect(looseSeen).toBeGreaterThan(0);
  await expect(
    board.getByText("Every ticket in scope. The epic filters don't apply here."),
  ).toBeVisible();
});

test('the first screen fits and epic and done folds expand', async ({ page }) => {
  await openWork(page, 'all');
  const panel = epics(page);
  const heading = await tickets(page)
    .getByRole('heading', { name: /^Tickets ·/ })
    .boundingBox();
  expect(heading).not.toBeNull();
  expect(heading!.y).toBeLessThan(900);
  await panel.getByRole('button', { name: /^Show \d+ done$/ }).click();
  const allEpics = panel.locator('[data-epics-all]');
  await expect(allEpics).toHaveAttribute('aria-expanded', 'false');
  await allEpics.click();
  await expect(allEpics).toHaveAttribute('aria-expanded', 'true');
  await allEpics.click();
  await expect(allEpics).toHaveAttribute('aria-expanded', 'false');
  const done = tickets(page).getByRole('region', { name: 'Done' });
  const showDone = done.locator('[data-done-fold]');
  await expect(showDone).toHaveText(/^Show all \d+ done$/);
  await expect(done.locator('.tcard')).toHaveCount(5);
  await expect(showDone).toHaveAttribute('aria-expanded', 'false');
  await showDone.click();
  await expect(showDone).toHaveAttribute('aria-expanded', 'true');
  expect(await done.locator('.tcard').count()).toBeGreaterThan(5);
});

test('List and Map keep a Done ticket when the Epics panel is blocked', async ({ page }) => {
  await openWork(page, 'STR');
  const response = await page.request.get(
    '/api/work?scope=STR&layout=board&filter_target=epics&quick=blocked',
  );
  const data = (await response.json()) as { items: { id: string; status: string }[] };
  const doneId = data.items.find((item) => item.status === 'done')?.id;
  if (!doneId) throw new Error('The seeded Work board has no Done ticket');

  await page.goto('/work?layout=list&quick=blocked');
  await expect(page.locator('[data-layout="list"]')).toBeVisible();
  await expect(
    tickets(page).locator('table').getByRole('link', { name: doneId, exact: true }),
  ).toBeVisible();
  await expect(epics(page).getByRole('button', { name: /^Blocked/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.goto('/work?layout=map&quick=blocked');
  await expect(page.locator('[data-layout="map"]')).toBeVisible();
  await expect(tickets(page).locator(`[data-pid="${doneId}"]`)).toBeVisible();
  await expect(epics(page).getByRole('button', { name: /^Blocked/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

for (const theme of ['light', 'dark'] as const) {
  test(`Work passes axe in ${theme} with Active and Blocked`, async ({ page }) => {
    await openWork(page, 'STR');
    await page.evaluate((value) => localStorage.setItem('docket.theme', value), theme);
    await page.reload();
    await expectAxeClean(page, `Work ${theme} Active`);
    await epics(page)
      .getByRole('group', { name: 'Filter epics' })
      .getByRole('button', { name: /^Blocked/ })
      .click();
    await expectAxeClean(page, `Work ${theme} Blocked`);
  });
}
