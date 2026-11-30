/**
 * DKT-108 (DKT-100 US5, US6; UI_SPEC §6.7f): the owner updates Docket from
 * its UI. With no updater, *Update…* is disabled with the install steps. A
 * fake updater reports a newer release: the shell shows the notice and
 * Settings → Updates the versions, the updater and the last check. *Update…*
 * opens the confirm dialog with the runs in flight and *Update when quiet* by
 * default; confirming records the request. The progress view follows each
 * stage live, says Docket is restarting during the swap, survives a reload,
 * and ends with the outcome: the runs the restart ended and the parked runs
 * kept. A rollback shows the failing stage, the reason, the restore point and
 * the lost-writes window, and the notice stays until acknowledged. Axe is
 * clean in both themes on each state.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to also capture the evidence.
 */
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  unlock,
  useSeededContainer,
} from './fixtures/index';
import { FAKE_RELEASE, FakeUpdater } from './fixtures/fake-updater';

useSeededContainer();
test.describe.configure({ mode: 'serial' });

const out = process.env.DOCKET_E2E_SCREENSHOTS;
async function shoot(page: Page, name: string, target: Locator) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await target.screenshot({ path: join(out, `b100-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const V = FAKE_RELEASE.version;
const card = (page: Page) => page.locator('[data-card="updates"]');
const notice = (page: Page) => page.getByRole('region', { name: 'Docket update' });
const progress = (page: Page) => page.getByRole('dialog', { name: `Updating Docket to ${V}` });

/** The run this spec opens, so the census has an agent working (FR-028). */
let openRun = '';

test.afterAll(async () => {
  test.setTimeout(120_000);
  await resetSeededContainer();
});

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.context().addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
  });
});

test('with no updater, Update… is disabled with its reason and the install steps', async ({
  page,
}) => {
  await page.goto('/settings');
  const c = card(page);
  await expect(c.getByRole('heading', { name: 'Updates' })).toBeVisible();
  await expect(c.getByText('Not installed', { exact: true })).toBeVisible();
  await expect(c.getByText('Docket is up to date.')).toBeVisible();
  const update = c.getByRole('button', { name: 'Update…' });
  await expect(update).toBeDisabled();
  await expect(c.locator('[data-update-blocker]')).toHaveText('Nothing newer is available.');
  await expect(c.getByRole('heading', { name: 'Install the updater' })).toBeVisible();
  await expect(c.getByText(/docket-deploy\\manage\.ps1 -Action Install/).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expectAxeClean(page, 'Settings → Updates, no updater', {
    include: '[data-card="updates"]',
  });
});

test('a newer release shows the notice and the Updates card (FR-023)', async ({ page }) => {
  await new FakeUpdater(page.request).found();
  await page.goto('/settings');
  const n = notice(page);
  await expect(n).toContainText(`Docket ${V} is available.`);
  await expect(n.getByRole('link', { name: 'What’s new' })).toHaveAttribute(
    'href',
    FAKE_RELEASE.notes_url,
  );
  const c = card(page);
  await expect(c.getByText('✓ Connected')).toBeVisible();
  await expect(c.locator('[data-update-newest]')).toContainText(`Docket ${V}`);
  await expect(c.locator('[data-update-running]')).toContainText('Docket ');
  await expect(c.locator('[data-update-check="ok"]')).toBeVisible();
  await expect(c.getByText('None yet')).toBeVisible();
  await expect(c.getByRole('button', { name: 'Update…' })).toBeEnabled();
  await expect(c.locator('[data-updater-steps]')).toHaveCount(0);
  await expectAxeClean(page, 'the Update notice and the Updates card');
  await shoot(page, 'updates-card', c);
});

test('Update… confirms with the runs in flight, Update when quiet by default (FR-024, FR-028)', async ({
  page,
}) => {
  // An agent at work, so the dialog has a census to show.
  const agent = await connectAgent('claude-agent-sdk');
  try {
    const found = await agent.call('search_items', {
      project: 'RCP',
      filter: 'ready_to_start',
      limit: 1,
    });
    const id = (found.structured.items as { id: string }[])[0]!.id;
    const claim = await agent.call('claim_lead', { id, agent_label: 'b100-worker' });
    expect(claim.isError, claim.text).toBe(false);
    openRun = claim.structured.run_id as string;
  } finally {
    await agent.close();
  }
  const census = (await (await page.request.get('/api/updater')).json()) as {
    census: { open_total: number; parked_total: number };
  };
  expect(census.census.open_total).toBeGreaterThan(0);

  await page.goto('/settings');
  await notice(page).getByRole('button', { name: 'Update…' }).click();
  const dialog = page.getByRole('dialog', { name: `Update Docket to ${V}?` });
  await expect(dialog).toBeVisible();
  // Cancel is focused, and focus stays in the dialog.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  const working =
    census.census.open_total === 1
      ? '1 agent is working'
      : `${census.census.open_total} agents are working`;
  await expect(dialog.getByRole('heading', { name: working })).toBeVisible();
  const quiet = dialog.getByRole('radio', { name: /Update when quiet/ });
  await expect(quiet).toBeChecked();
  await expect(dialog.getByRole('radio', { name: /Update now/ })).not.toBeChecked();
  await expect(dialog.getByText('Wait until no agent is working')).toBeVisible();
  await expect(dialog.getByRole('link', { name: `What’s new in ${V}` })).toBeVisible();
  await expect(dialog).toContainText('Docket restarts during the update.');
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await expectAxeClean(page, 'the confirm dialog', { include: '[role="dialog"]' });

  await dialog.getByRole('button', { name: 'Update' }).click();
  // The progress view follows, waiting for the updater.
  const p = progress(page);
  await expect(p.locator('[data-update-request="pending"]')).toHaveText(
    `Waiting for the updater to start the update to ${V}.`,
  );
  const status = (await (await page.request.get('/api/updater')).json()) as {
    request: { version: string; when: string } | null;
  };
  expect(status.request).toMatchObject({ version: V, when: 'quiet' });
  await expect(notice(page)).toContainText(`Waiting for the updater to start the update to ${V}.`);
});

test('progress shows each stage live, the restart, survives a reload, and the outcome (FR-025, FR-029)', async ({
  page,
}) => {
  const updater = new FakeUpdater(page.request);
  await page.goto('/settings');
  // The view reopens by itself while a request waits.
  const p = progress(page);
  await expect(p).toBeVisible();
  const req = await updater.next();
  await updater.stage(req, 'wait_quiet', 'passed', { detail: 'No agent was working.' });
  await updater.stage(req, 'verify', 'passed');
  await updater.stage(req, 'gates', 'passed');
  await updater.stage(req, 'backup', 'running');
  const backup = p.locator('[data-stage="backup"]');
  await expect(backup).toHaveAttribute('data-state', 'running');
  await expect(backup).toContainText('Running');
  await expect(p.locator('[data-update-live]')).toHaveText('Back up: running');
  await expect(p.locator('[data-stage="swap"]')).toContainText('Waiting');
  await expect(notice(page)).toContainText(`Updating Docket to ${V}…`);
  await expectAxeClean(page, 'the progress view, running', { include: '[role="dialog"]' });

  const restore = { backup: 'docket-e2e-before-99.db', at: new Date().toISOString() };
  await updater.stage(req, 'backup', 'passed', { restore_point: restore });
  await updater.stage(req, 'dev_copy', 'passed');
  await updater.stage(req, 'pull', 'passed');
  await updater.stage(req, 'swap', 'running');
  await expect(p.locator('[data-update-restarting]')).toHaveText(
    'Docket is restarting. This page reconnects when it’s back.',
  );
  // Docket is down mid-swap: the poll fails, and the view still says it's restarting.
  await page.route('**/api/updater', (route) => route.abort());
  await page.waitForTimeout(4_500);
  await expect(p.locator('[data-update-restarting]')).toBeVisible();
  await expect(p.getByRole('alert')).toHaveCount(0);
  await page.unroute('**/api/updater');

  // A reload resumes the view from GET /api/updater.
  await page.reload();
  await expect(progress(page)).toBeVisible();
  await expect(progress(page).locator('[data-stage="swap"]')).toContainText('Running');

  await updater.stage(req, 'swap', 'passed');
  await updater.stage(req, 'readback', 'passed', {
    outcome: 'updated',
    runs_ended: [openRun],
    parked_kept: true,
  });
  const done = progress(page).locator('[data-outcome="updated"]');
  await expect(done).toContainText(`Docket is now ${V}.`);
  await expect(done.locator('[data-update-runs]')).toContainText('The restart ended 1 run:');
  await expect(done.locator('[data-update-runs]')).toContainText(openRun);
  await expect(done.locator('[data-parked-kept="yes"]')).toHaveText('Parked runs were kept.');
  await expectAxeClean(page, 'the progress view, updated', { include: '[role="dialog"]' });
  await shoot(page, 'progress-updated', progress(page));
  await progress(page).locator('footer').getByRole('button', { name: 'Close' }).click();
  await expect(card(page).locator('[data-update-last="updated"]')).toContainText('Updated');
});

test('a rollback shows the stage, reason, restore point and lost writes; the notice stays until acknowledged (FR-026)', async ({
  page,
}) => {
  const updater = new FakeUpdater(page.request);
  await page.goto('/settings');
  await card(page).getByRole('button', { name: 'Update…' }).click();
  const dialog = page.getByRole('dialog', { name: `Update Docket to ${V}?` });
  await dialog.getByRole('radio', { name: /Update now/ }).check();
  await expect(dialog.getByText('Wait until no agent is working')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Update' }).click();
  await expect(progress(page)).toBeVisible();
  const req = await updater.next();
  expect(req.when).toBe('now');
  const restore = { backup: 'docket-e2e-before-99-b.db', at: new Date().toISOString() };
  await updater.stage(req, 'verify', 'passed');
  await updater.stage(req, 'backup', 'passed', { restore_point: restore });
  await updater.stage(req, 'swap', 'passed');
  await updater.stage(req, 'readback', 'failed', { detail: 'not ready within 90 s' });
  await updater.stage(req, 'rollback', 'running');
  await updater.stage(req, 'rollback', 'passed', {
    outcome: 'rolled_back',
    detail: 'not ready within 90 s',
    restore_point: restore,
    runs_ended: [],
    parked_kept: true,
  });
  const p = progress(page);
  const outcome = p.locator('[data-outcome="rolled_back"]');
  await expect(outcome).toContainText(
    /The update failed at Check it’s healthy: not ready within 90 s\. Docket is back on .+ with the backup from .+\. Changes made after .+ were lost\./,
  );
  await expect(outcome).toContainText('Restore point: docket-e2e-before-99-b.db');
  await expect(outcome).toContainText('No run was ended by the restart.');
  await expect(p.locator('[data-stage="readback"]')).toContainText('Failed');
  await expectAxeClean(page, 'the progress view, rolled back', { include: '[role="dialog"]' });
  await shoot(page, 'progress-rolled-back', p);

  // Closed, the notice keeps the failure, in words, until acknowledged.
  await p.locator('footer').getByRole('button', { name: 'Close' }).click();
  const n = notice(page);
  await expect(n).toHaveAttribute('data-state', 'failed');
  await expect(n).toContainText(`The update to ${V} failed and Docket rolled back.`);
  await expectAxeClean(page, 'the notice, rolled back');
  await shoot(page, 'notice-rolled-back', n);
  await page.reload();
  await expect(notice(page)).toHaveAttribute('data-state', 'failed');
  await notice(page).getByRole('button', { name: 'Details' }).click();
  await progress(page).getByRole('button', { name: 'Acknowledge' }).click();
  await expect(progress(page)).toHaveCount(0);
  await expect(notice(page)).toHaveAttribute('data-state', 'available');
  await expect(card(page).locator('[data-update-last="rolled_back"]')).toContainText('Rolled back');
});
