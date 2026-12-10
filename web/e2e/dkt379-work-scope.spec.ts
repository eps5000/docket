import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
  await page.goto('/work');
  await expect(page.getByRole('heading', { name: /^Tickets · \d+ open$/ })).toBeVisible();
});

const epics = (page: import('@playwright/test').Page) => page.locator('[data-card="epics"]');
const tickets = (page: import('@playwright/test').Page) => page.locator('[data-tickets-panel]');

test('quick filters change epic tiles while the board keeps every ticket', async ({ page }) => {
  const panel = epics(page);
  const board = tickets(page);
  const group = panel.getByRole('group', { name: 'Filter epics' });
  const boardTotal = async () =>
    (await board.locator('[data-layout="board"] .colh > span').allTextContents()).reduce(
      (sum, count) => sum + Number(count),
      0,
    );
  const total = await boardTotal();
  for (const name of ['Active', 'Startable', 'Waiting', 'Queued', 'Blocked', 'In progress']) {
    const chip = group.getByRole('button', { name: new RegExp(`^${name} \\d+ epics$`) });
    const count = Number(await chip.locator('b').textContent());
    await chip.click();
    await expect.poll(boardTotal).toBe(total);
    await expect(
      panel.getByRole('heading', { name: new RegExp(`^Epics · ${count}( of \\d+)?$`) }),
    ).toBeVisible();
    await expect(panel.locator('a.epiccard')).toHaveCount(count);
  }
  await expect(panel.getByText('Tickets with no epic')).toBeVisible();
  await expect(
    board.getByText("Every ticket in scope. The epic filters don't apply here."),
  ).toBeVisible();
});

test('the first screen fits and epic and done folds expand', async ({ page }) => {
  const panel = epics(page);
  const heading = await tickets(page)
    .getByRole('heading', { name: /^Tickets ·/ })
    .boundingBox();
  expect(heading).not.toBeNull();
  expect(heading!.y).toBeLessThan(900);
  const allEpics = panel.getByRole('button', { name: /^Show all \d+ epics$/ });
  await expect(allEpics).toHaveAttribute('aria-expanded', 'false');
  await allEpics.click();
  await expect(allEpics).toHaveAttribute('aria-expanded', 'true');
  await allEpics.click();
  await expect(allEpics).toHaveAttribute('aria-expanded', 'false');
  const done = tickets(page).getByRole('region', { name: 'Done' });
  const showDone = done.getByRole('button', { name: /^Show all \d+ done$/ });
  await expect(done.locator('.tcard')).toHaveCount(5);
  await expect(showDone).toHaveAttribute('aria-expanded', 'false');
  await showDone.click();
  await expect(showDone).toHaveAttribute('aria-expanded', 'true');
  expect(await done.locator('.tcard').count()).toBeGreaterThan(5);
});

for (const theme of ['light', 'dark'] as const) {
  test(`Work passes axe in ${theme} with Active and Blocked`, async ({ page }) => {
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
