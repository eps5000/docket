/**
 * DKT-108 (DKT-100 US5, US6; UI_SPEC §6.7f): the owner updates Docket from
 * its UI. With no updater, *Update…* is disabled with the install steps. A
 * fake updater reports a newer release: the sidebar shows the indicator and
 * Settings → Updates the versions, the updater and the last check. *Update…*
 * opens the confirm dialog with the runs in flight and *Update when quiet* by
 * default; confirming records the request. The progress view follows each
 * stage live, says Docket is restarting during the swap, survives a reload,
 * and ends with the outcome: the runs the restart ended and the parked runs
 * kept. A rollback shows the failing stage, the reason, the restore point and
 * the lost-writes window, and the indicator stays marked until acknowledged. Axe is
 * clean in both themes on each state.
 *
 * Set DOCKET_E2E_SCREENSHOTS to a folder to also capture the evidence.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { request, type Locator, type Page } from '@playwright/test';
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
const indicator = (page: Page) => page.locator('[data-version-indicator]');
const popup = (page: Page) => page.getByRole('dialog', { name: 'Docket installation and updates' });
const progress = (page: Page) => page.getByRole('dialog', { name: `Updating Docket to ${V}` });

async function axeThemes(page: Page, label: string, include?: string) {
  await expectAxeClean(page, label, include ? { include } : {});
  await setTheme(page, 'light');
}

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
  await expect(indicator(page)).toHaveAttribute('data-state', 'current');
  await expect(page.locator('[data-notice="update"]')).toHaveCount(0);
  await expectAxeClean(page, 'Settings → Updates, no updater', {
    include: '[data-card="updates"]',
  });
});

test('a newer release shows the sidebar popup and the Updates card (FR-023)', async ({ page }) => {
  await new FakeUpdater(page.request).found();
  await page.goto('/settings');
  const n = indicator(page);
  await expect(n).toHaveAttribute('data-state', 'available');
  await expect(n.getByRole('button', { name: /Docket .* Update to/ })).toBeVisible();
  await axeThemes(page, 'the version indicator', 'nav.side');
  await shoot(page, 'indicator', n);
  await n.getByRole('button').click();
  const pop = popup(page);
  await expect(pop).toBeVisible();
  await expect(pop).toContainText(`Docket ${V}`);
  await expect(pop.getByRole('link', { name: 'What’s new' })).toHaveAttribute(
    'href',
    FAKE_RELEASE.notes_url,
  );
  await expect(pop.getByText('Connected')).toBeVisible();
  await expect(pop.getByRole('link', { name: 'Settings → Updates' })).toBeVisible();
  await expect(pop.getByRole('button', { name: 'Update…' })).toBeEnabled();
  expect(await pop.evaluate((e) => e.contains(document.activeElement))).toBe(true);
  await axeThemes(page, 'the version popup');
  await shoot(page, 'popup', pop);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(n.getByRole('button', { name: /Docket .* Update to/ })).toBeVisible();
  await axeThemes(page, 'the collapsed version indicator', 'nav.side');
  await n.getByRole('button').click();
  await expect(popup(page)).toBeVisible();
  await axeThemes(page, 'the collapsed version popup');
  await shoot(page, 'popup-collapsed', popup(page));
  await page.keyboard.press('Escape');
  const c = card(page);
  await expect(c.getByText('✓ Connected')).toBeVisible();
  await expect(c.locator('[data-update-newest]')).toContainText(`Docket ${V}`);
  await expect(c.locator('[data-update-running]')).toContainText('Docket ');
  await expect(c.locator('[data-update-check="ok"]')).toBeVisible();
  await expect(c.getByText('None yet')).toBeVisible();
  await expect(c.getByRole('button', { name: 'Update…' })).toBeEnabled();
  await expect(c.locator('[data-updater-steps]')).toHaveCount(0);
  await expectAxeClean(page, 'the Updates card');
  await shoot(page, 'updates-card', c);
});

test('DKT-637 shows the three Update-list states in both themes', async ({ page }) => {
  await new FakeUpdater(page.request).found();
  await page.setViewportSize({ width: 1024, height: 900 });
  const base = (await (await page.request.get('/api/updater')).json()) as Record<string, unknown>;
  const docket = {
    project: 'DKT',
    kind: 'docket',
    total: 2,
    items: [{ id: 'DKT-100', title: 'Done epic with merged PRs on its child tickets' }],
  };
  const recent = {
    project: 'GF',
    kind: 'recent',
    total: 1,
    items: [
      { id: 'GF-201', title: `Investigate why src/engine/renderers/${'longfilename'.repeat(15)}` },
    ],
  };
  let current: Record<string, unknown> = {
    ...base,
    finished_work: [docket, recent],
    finished_work_docket_revision_known: true,
  };
  await page.route('**/api/updater', (route) => route.fulfill({ json: current }));
  const c = card(page);

  await page.goto('/settings');
  await expect(
    c.getByText('Update whenever it suits you. Nothing is waiting for it.'),
  ).toBeVisible();
  await expect(c.getByText('Docket work finished since this version')).toBeVisible();
  await expect(
    c.getByRole('link', { name: 'DKT-100 Done epic with merged PRs on its child tickets' }),
  ).toBeVisible();
  await expect(c.getByText('Other projects: finished in the last 14 days')).toBeVisible();
  const recentLink = c.getByRole('link', { name: /GF-201 Investigate why/ });
  expect(
    await recentLink.evaluate((link) => {
      const row = link.closest('li')!;
      return link.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1;
    }),
  ).toBe(true);
  await shoot(page, 'dkt637-update-available', c);

  current = { ...current, newest: null, available: [] };
  await page.reload();
  await expect(c.getByText('Docket is up to date.')).toBeVisible();
  await expect(c.getByText('Update whenever it suits you. Nothing is waiting for it.')).toHaveCount(
    0,
  );
  await shoot(page, 'dkt637-up-to-date', c);

  current = {
    ...current,
    running: { version: '0.5.0' },
    newest: FAKE_RELEASE,
    available: [FAKE_RELEASE],
    finished_work: [recent],
    finished_work_docket_revision_known: false,
  };
  await page.reload();
  await expect(
    c.getByText('Docket can’t tell which finished work your running version already includes.'),
  ).toBeVisible();
  await expect(c.getByText('Other projects: finished in the last 14 days')).toBeVisible();
  await shoot(page, 'dkt637-running-unknown', c);
});

test('Update… confirms with the runs in flight, Update when quiet by default (FR-024, FR-028)', async ({
  page,
}) => {
  // An agent at work, so the dialog has a census to show.
  const agent = await connectAgent('claude-agent-sdk');
  try {
    const parent = await agent.call('claim_lead', { id: 'RCP-1' });
    expect(parent.isError, parent.text).toBe(false);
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
  await indicator(page).getByRole('button').click();
  await popup(page).getByRole('button', { name: 'Update…' }).click();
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

  const confirmResponse = page.waitForResponse((r) => r.url().endsWith('/api/updater/request'));
  await dialog.getByRole('button', { name: 'Update' }).click();
  const confirmed = await confirmResponse;
  expect(confirmed.status()).toBe(200);
  expect(confirmed.request().headers()['x-docket-csrf']).toBeTruthy();
  // The progress view follows, waiting for the updater.
  const p = progress(page);
  await expect(p.locator('[data-update-request="pending"]')).toHaveText(
    `Waiting for the updater to start the update to ${V}.`,
  );
  const status = (await (await page.request.get('/api/updater')).json()) as {
    request: { version: string; when: string } | null;
  };
  expect(status.request).toMatchObject({ version: V, when: 'quiet' });
  await expect(indicator(page)).toHaveAttribute('data-state', 'waiting');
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
  await expect(indicator(page)).toHaveAttribute('data-state', 'running');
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

test('a rollback shows the stage, reason, restore point and lost writes; the indicator stays until acknowledged (FR-026)', async ({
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

  // Closed, the indicator keeps the failure, in words, until acknowledged.
  await p.locator('footer').getByRole('button', { name: 'Close' }).click();
  const n = indicator(page);
  await expect(n).toHaveAttribute('data-state', 'failed');
  await expect(n).toContainText(`The update to ${V} failed and Docket rolled back.`);
  await axeThemes(page, 'the failed indicator', 'nav.side');
  await shoot(page, 'indicator-rolled-back', n);
  await page.reload();
  await expect(indicator(page)).toHaveAttribute('data-state', 'failed');
  await indicator(page).getByRole('button').click();
  await popup(page).getByRole('button', { name: 'Details and acknowledge' }).click();
  const acknowledgeResponse = page.waitForResponse((r) =>
    r.url().endsWith('/api/updater/acknowledge'),
  );
  await progress(page).getByRole('button', { name: 'Acknowledge' }).click();
  const acknowledged = await acknowledgeResponse;
  expect(acknowledged.status()).toBe(200);
  expect(acknowledged.request().headers()['x-docket-csrf']).toBeTruthy();
  await expect(progress(page)).toHaveCount(0);
  await expect(indicator(page)).toHaveAttribute('data-state', 'available');
  await expect(card(page).locator('[data-update-last="rolled_back"]')).toContainText('Rolled back');
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No free port');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if ([7420, 7421, 7431, 7432].includes(address.port)) return freePort();
  return address.port;
}

/** A second real Docket image, with disposable data and a distinct signing key. */
async function startSidecar(name: string, port: number, image: string): Promise<void> {
  execFileSync('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '-p',
    `127.0.0.1:${port}:7420`,
    '--tmpfs',
    '/data:rw,uid=10001,gid=10001',
    '-e',
    'DOCKET_SEED=sample',
    '-e',
    `DOCKET_ALLOWED_HOSTS=127.0.0.1:${port},127.0.0.1:7420`,
    image,
  ]);
  try {
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(`http://127.0.0.1:${port}/readyz`)).ok;
          } catch {
            return false;
          }
        },
        { timeout: 60_000 },
      )
      .toBe(true);
  } catch (error) {
    execFileSync('docker', ['stop', name]);
    throw error;
  }
}

test('two local instances keep separate cookies; replacing one asks for a reload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const image = execFileSync(
    'docker',
    ['inspect', '--format', '{{.Image}}', process.env.DOCKET_E2E_CONTAINER ?? 'docket'],
    { encoding: 'utf8' },
  ).trim();
  const portA = await freePort();
  let portB = await freePort();
  while (portB === portA) portB = await freePort();
  const nameA = `docket-b100-a-${randomUUID().slice(0, 8)}`;
  const nameB = `docket-b100-b-${randomUUID().slice(0, 8)}`;
  const nameC = `docket-b100-c-${randomUUID().slice(0, 8)}`;
  const started = new Set<string>();
  const a = `http://127.0.0.1:${portA}`;
  const b = `http://127.0.0.1:${portB}`;
  const apiA = await request.newContext({ baseURL: a });
  const apiC = await request.newContext({ baseURL: a });
  try {
    await startSidecar(nameA, portA, image);
    started.add(nameA);
    await new FakeUpdater(apiA).found();
    await page.goto(`${a}/settings`);
    await card(page).getByRole('button', { name: 'Update…' }).click();

    await startSidecar(nameB, portB, image);
    started.add(nameB);
    const other = await page.context().newPage();
    await other.goto(`${b}/settings`);
    await expect(other.getByRole('heading', { name: 'Updates' })).toBeVisible();
    const firstRequest = page.waitForResponse((r) => r.url() === `${a}/api/updater/request`);
    await page
      .getByRole('dialog', { name: `Update Docket to ${V}?` })
      .getByRole('button', { name: 'Update', exact: true })
      .click();
    const first = await firstRequest;
    expect(first.status(), await first.text()).toBe(200);
    expect(first.request().headers()['x-docket-csrf']).toBeTruthy();
    await expect(progress(page)).toBeVisible();
    const cancel = page.waitForResponse((r) => r.url() === `${a}/api/updater/cancel`);
    await progress(page).getByRole('button', { name: 'Cancel request' }).click();
    const canceled = await cancel;
    expect(canceled.status()).toBe(200);
    expect(canceled.request().headers()['x-docket-csrf']).toBeTruthy();

    await card(page).getByRole('button', { name: 'Update…' }).click();
    execFileSync('docker', ['stop', nameA]);
    started.delete(nameA);
    await startSidecar(nameC, portA, image);
    started.add(nameC);
    await new FakeUpdater(apiC).found();
    const staleRequest = page.waitForResponse((r) => r.url() === `${a}/api/updater/request`);
    await page
      .getByRole('dialog', { name: `Update Docket to ${V}?` })
      .getByRole('button', { name: 'Update', exact: true })
      .click();
    expect((await staleRequest).status()).toBe(403);
    await expect(page.getByRole('alert')).toContainText('Reload Docket');

    await page.reload();
    await card(page).getByRole('button', { name: 'Update…' }).click();
    const refreshedRequest = page.waitForResponse((r) => r.url() === `${a}/api/updater/request`);
    await page
      .getByRole('dialog', { name: `Update Docket to ${V}?` })
      .getByRole('button', { name: 'Update', exact: true })
      .click();
    expect((await refreshedRequest).status()).toBe(200);
    await expect(progress(page)).toBeVisible();
  } finally {
    await Promise.all([apiA.dispose(), apiC.dispose()]);
    for (const name of started) execFileSync('docker', ['stop', name]);
  }
});
