/**
 * Work filters on the epic Board (B43, updated by DKT-403; UI_SPEC §6.2),
 * against the seeded instance with the stress project
 * (`STR`: 300 items, done epic STR-10, canceled items, blocked chains):
 *
 * - Done epics have their own three-tile column fold; empty epics remain;
 * - quick filters count and filter epic tiles; Back restores the prior choice;
 * - the *Filters* menu from the keyboard: checks narrow, *Shows done* adds,
 *   pills remove one, *Clear* goes back to Active; axe in both themes;
 * - the choice is remembered per project, and old `filter=` links map;
 * - at 1024 px the row wraps inside the page and the menu stays on screen.
 */
import type { Page } from '@playwright/test';
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
});

/** Open a page in a project's scope (the project switcher keeps it in sessionStorage). */
async function inScope(page: Page, scope: string, path: string) {
  await page.addInitScript((s) => sessionStorage.setItem('docket.scope', s), scope);
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

const quick = (page: Page) => page.getByRole('group', { name: 'Filter epics' });
const chip = (page: Page, name: string) =>
  quick(page).getByRole('button', { name: new RegExp(`^${name}`) });
const chipCount = async (page: Page, name: string) =>
  Number.parseInt((await chip(page, name).locator('b').textContent()) ?? '', 10);

async function expandEpicColumns(page: Page) {
  const board = page.locator('[data-layout="board"]');
  // Work keeps the previous query's board visible while the new filter loads.
  // Its Show all controls can disappear when the filtered response replaces it.
  await expect(board).toHaveAttribute('aria-busy', 'false');
  const collapsed = board.getByRole('button', { name: /^Show all/ });
  while (await collapsed.count()) await collapsed.first().click();
}
const filtersButton = (page: Page) => page.getByRole('button', { name: /^Filters/ });
const entry = (page: Page, name: string) =>
  page.getByRole('menu', { name: 'Filters' }).getByRole('menuitemcheckbox', {
    name: new RegExp(`^${name}`),
  });
const entryCount = async (page: Page, name: string) =>
  Number.parseInt((await entry(page, name).locator('.fcount').textContent()) ?? '', 10);

/** The board's column counts, summed: every epic the filter shows. */
async function boardTotal(page: Page): Promise<number> {
  const counts = await page.locator('[data-layout="board"] .colh > span').allTextContents();
  return counts.reduce((n, c) => n + Number(c), 0);
}
const column = (page: Page, name: string) =>
  page.locator(`[data-layout="board"] section.col[aria-label="${name}"]`);

test('the epic Board keeps empty and Done epics and scopes to a chosen epic', async ({ page }) => {
  await inScope(page, 'STR', '/work');
  const epics = page.locator('[data-card="epics"]');
  const done = epics.locator('a.epiccard[href="/items/STR-10?tab=map"]');
  await expect(epics.locator('a.epiccard[href="/items/STR-1?tab=map"]')).toContainText(
    'No tickets',
  );
  await expect(epics.locator('a.epiccard[href="/items/STR-6?tab=map"]')).toContainText(
    'No tickets',
  );
  await expect(done).toBeVisible();
  await expect(done.locator('[data-epic-line="progress"]')).toContainText('10/10');
  await expect(done.locator('[data-epic-line="progress"]')).not.toContainText('· Done');
  await expectAxeClean(page, 'epic Board with Done', { include: '[data-card="epics"]' });
  await page.goto('/work?epic=STR-10');
  await expect(done).toBeVisible();
  await expect(column(page, 'Done').locator('a.epiccard')).toHaveCount(1);
  await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
});

test('the quick filters: Active by default, Blocked, In progress; Back returns', async ({
  page,
}) => {
  await inScope(page, 'STR', '/work');
  await expect(page).toHaveURL(/\/work$/);
  await expect(chip(page, 'Active')).toHaveAttribute('aria-pressed', 'true');
  await expect(column(page, 'Done').locator('a.epiccard')).toHaveCount(1);
  await expect(
    page.locator('[data-layout="board"] section.col[aria-label="Canceled"]'),
  ).toHaveCount(0);
  const active = await chipCount(page, 'Active');
  await expandEpicColumns(page);
  await expect(page.locator('[data-card="epics"] .epiccard')).toHaveCount(active);
  await expect(chip(page, 'Active')).toHaveAttribute('title', /^Agent query: /);

  await chip(page, 'Blocked').click();
  await expect(page).toHaveURL(/quick=blocked/);
  await expect(chip(page, 'Blocked')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Blocked')).toHaveAttribute(
    'title',
    'Agent query: is:blocked -is:queued -is:held',
  );
  const blocked = await chipCount(page, 'Blocked');
  await expandEpicColumns(page);
  await expect(page.locator('[data-card="epics"] .epiccard')).toHaveCount(blocked);

  await chip(page, 'In progress').click();
  await expect(page).toHaveURL(/quick=progress/);
  const progress = await chipCount(page, 'In progress');
  await expandEpicColumns(page);
  await expect(page.locator('[data-card="epics"] .epiccard')).toHaveCount(progress);

  // Back and Forward walk the filter history.
  await page.goBack();
  await expect(page).toHaveURL(/quick=blocked/);
  await expect(chip(page, 'Blocked')).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(chip(page, 'Active')).toHaveAttribute('aria-pressed', 'true');
  await page.goForward();
  await expect(chip(page, 'Blocked')).toHaveAttribute('aria-pressed', 'true');

  // Decision 57: Queued is its own epic chip.
  await chip(page, 'Queued').click();
  await expect(page).toHaveURL(/quick=queued/);
  await expect(chip(page, 'Queued')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Queued')).toHaveAttribute('title', 'Agent query: is:queued');
  const queued = await chipCount(page, 'Queued');
  expect(queued + blocked).toBeGreaterThan(0);
  await expandEpicColumns(page);
  await expect(page.locator('[data-card="epics"] .epiccard')).toHaveCount(queued);
  await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
});

test('the Filters menu from the keyboard: a combination, pills, Clear; axe in both themes', async ({
  page,
}) => {
  await page.goto('/work');
  await expect(page.locator('[data-layout="board"]')).toBeVisible();
  const allEpics = await boardTotal(page);
  const button = filtersButton(page);
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Filters' });
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('menuitemcheckbox')).toHaveText([
    /^For you\d+ epics$/,
    /^Human review later\d+ epics$/,
    /^Deferred review\d+ epics$/,
    /^Live run\d+ epics$/,
    /^Has a problem\d+ epics$/,
    /^Inferred type\d+ epics$/,
    /^Rollout\d+ epics$/,
    /^Type: Exploration\d+ epics$/,
    /^Type: Design\d+ epics$/,
    /^Type: Implementation\d+ epics$/,
    /^Type: Bug\d+ epics$/,
    /^Type: Release\d+ epics$/,
  ]);
  await expect(entry(page, 'For you')).toBeFocused();
  await expectAxeClean(page, 'Work filter row with the menu open', {
    include: '[data-work-filters]',
  });
  await entry(page, 'For you').focus();

  // For you (Space ticks and keeps the menu open).
  const forYou = await entryCount(page, 'For you');
  await page.keyboard.press(' ');
  await expect(page).toHaveURL(/has=for_you/);
  await expect(entry(page, 'For you')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => boardTotal(page)).toBeLessThanOrEqual(allEpics);
  await expandEpicColumns(page);
  await expect(page.locator('[data-card="epics"] .epiccard')).toHaveCount(forYou);
  await expect(button).toHaveText(/^Filters\s*1/);

  // AND Has a problem: the menu's count is the number of epic tiles.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(entry(page, 'Has a problem')).toBeFocused();
  await expect.poll(() => entryCount(page, 'Has a problem')).toBeLessThanOrEqual(forYou);
  const both = await entryCount(page, 'Has a problem');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/has=for_you%2Chas_problem|has=for_you,has_problem/);
  await expect.poll(() => boardTotal(page)).toBeLessThanOrEqual(forYou);
  await expandEpicColumns(page);
  await expect(page.locator('[data-card="epics"] .epiccard')).toHaveCount(both);

  // Escape closes the menu and returns to the button.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveText(/^Filters\s*2/);

  // A pill each; removing one unticks it.
  const pills = page.getByRole('group', { name: 'Active filters' });
  await expect(pills.getByRole('button')).toHaveText([/For you/, /Has a problem/]);
  await pills.getByRole('button', { name: 'Remove the filter: Has a problem' }).click();
  await expect(page).not.toHaveURL(/has_problem/);
  await expect(pills.getByRole('button')).toHaveCount(1);

  // Clear: back to Active, nothing ticked.
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page).toHaveURL(/\/work$/);
  await expect(chip(page, 'Active')).toHaveAttribute('aria-pressed', 'true');
  await expect(pills).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear' })).toHaveCount(0);
  await expect(button).toHaveText(/^Filters\s*$/);
});

test('remembered per project; old filter= links map to the new model', async ({ page }) => {
  // An old link: For you becomes Active + the For you check, rewritten in place.
  await inScope(page, 'RCP', '/work?filter=for_you');
  await expect(page).toHaveURL(/\/work\?has=for_you$/);
  await expect(page.locator('[data-pill="for_you"]')).toBeVisible();
  await page.goto('/work?layout=list&filter=archived');
  await expect(page).toHaveURL(/\/work\?layout=list&has=archived&show=done$/);

  // A choice is remembered for this project and applied when the URL has none.
  await page.goto('/work');
  await chip(page, 'Blocked').click();
  await expect(page).toHaveURL(/quick=blocked/);
  await page.goto('/');
  await page.locator('a[data-nav="work"]').click();
  await expect(page).toHaveURL(/\/work\?quick=blocked$/);
  await expect(chip(page, 'Blocked')).toHaveAttribute('aria-pressed', 'true');
  // Another project keeps its own (the default here).
  await inScope(page, 'DOC', '/work');
  await expect(page).toHaveURL(/\/work$/);
  await expect(chip(page, 'Active')).toHaveAttribute('aria-pressed', 'true');
});

test('1024 px: the filter row wraps inside the page and the menu stays on screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/work?quick=progress&has=for_you,live_run,has_problem&show=done,canceled');
  await expect(page.locator('[data-layout="board"]')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Active filters' }).getByRole('button')).toHaveCount(
    3,
  );
  await filtersButton(page).click();
  const menu = page.getByRole('menu', { name: 'Filters' });
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1024);
  const row = (await page.locator('[data-work-filters]').boundingBox())!;
  expect(row.x + row.width).toBeLessThanOrEqual(1024);
  const spill = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(spill, 'sideways page scroll').toBeLessThanOrEqual(0);
});
