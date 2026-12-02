/** DKT-176: the global register stays private, reachable and readable in both themes. */
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

const time = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const resource = (id: string, changes: Record<string, unknown> = {}) => ({
  id,
  request_key: `request_${id}`,
  item_id: 'RCP-14',
  run_id: 'run_sample',
  pending_transfer_key: null,
  dispatch_id: null,
  kind: 'worktree',
  state: 'active',
  custody: 'exact',
  host_id: 'local',
  identity: null,
  receipt_boundary: 'before_use',
  lease_holder: 'run_sample',
  lease_expires_at: time(-60),
  lease_recheck_due: false,
  observed_at: time(1),
  observation_source: 'host_helper',
  measure_bytes: 2_097_152,
  measure_at: time(1),
  hold_reason: null,
  released_at: null,
  created_at: time(60),
  updated_at: time(1),
  version: 1,
  next_action: 'await_pruner',
  ...changes,
});

test('resource register: navigation, coverage, keyboard, themes and narrow layout', async ({
  page,
}) => {
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.route('**/api/resource-register*', async (route) => {
    if (route.request().url().endsWith('/coverage')) {
      await route.fulfill({
        status: 404,
        json: { error: { code: 'not_found', message: 'Not built yet' } },
      });
      return;
    }
    await route.fulfill({
      json: {
        rows: [
          resource('exact'),
          resource('declared', {
            kind: 'dev_server',
            custody: 'declared',
            observation_source: 'agent_declaration',
            measure_bytes: null,
            measure_at: null,
            next_action: 'producer_triage',
          }),
          resource('held', {
            kind: 'worker',
            custody: 'held',
            state: 'unknown',
            observation_source: 'client_claim',
            observed_at: null,
            measure_bytes: null,
            hold_reason: 'C:\\private\\token',
            next_action: 'producer_triage',
          }),
          resource('stale', {
            kind: 'process',
            observed_at: time(120),
            measure_bytes: null,
            measure_at: null,
            lease_recheck_due: true,
            next_action: 'fresh_host_recheck',
          }),
        ],
        next_cursor: null,
      },
    });
  });
  await page.goto('/agents');
  await page.getByRole('link', { name: 'Resource register' }).click();
  await expect(page).toHaveURL(/\/resources$/);
  await expect(page.locator('[data-resource-row]')).toHaveCount(4);
  await expect(page.locator('[data-coverage-row]')).toHaveCount(6);
  await expect(page.locator('[data-coverage-row="worktree-orca"]')).toContainText('Held');
  await expect(page.locator('[data-resource-row="held"]')).toContainText('Held');
  await expect(page.locator('[data-resource-row="stale"]')).toContainText('Stale');
  await expect(page.locator('[data-resource-register]')).not.toContainText('C:\\private\\token');
  await page.getByRole('textbox', { name: 'Ticket' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Run' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: 'Kind' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: 'State' })).toBeFocused();
  await expectAxeClean(page, 'Resource register');
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.locator('[data-resource-row="held"]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectAxeClean(page, 'Resource register narrow');
});

test('host coverage holds remain visible beside an empty register', async ({ page }) => {
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.route('**/api/resource-register/coverage', async (route) => {
    await route.fulfill({
      json: {
        rows: [
          {
            kind: 'worker',
            source: 'orca',
            observed_at: time(12),
            complete: false,
            unmatched_count: 2,
            next_actor: 'coordinator',
            held: true,
          },
        ],
      },
    });
  });
  await page.route('**/api/resource-register*', async (route) => {
    await route.fulfill({ json: { rows: [], next_cursor: null } });
  });
  await page.goto('/resources');
  await expect(page.getByText('No resources match these filters.')).toBeVisible();
  await expect(page.locator('[data-coverage-row="worker-orca"]')).toContainText('Held');
  await expect(page.locator('[data-coverage-row="worker-orca"]')).toContainText('2 unmatched');
  await expect(page.getByText('Unmanaged creation coverage: not reported yet')).toHaveCount(0);
  await expectAxeClean(page, 'Resource register host coverage');
});
