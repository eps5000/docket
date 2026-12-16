/**
 * DKT-790: Overview's at-risk worktrees line opens `/agents#workspaces`, and
 * Workspaces must be on screen however long the lists above it grow. Agents
 * mounts before its data arrives (an empty query cache), so scrolling only
 * when the hash changes ran while the page was still too short to scroll.
 *
 * Here the agents and workers reads are held until after the first render,
 * and Active now gets 30 extra runs, so Workspaces lands below the 900px fold
 * once they arrive. Agents scrolls to it then, once, and never pulls the page
 * back after the owner has scrolled.
 */
import type { Page } from '@playwright/test';
import type { AgentRow, AgentsResponse } from '@docket/shared';
import { expect, test, useSeededContainer } from './fixtures';

useSeededContainer();

/** Live runs enough to push Workspaces far below the fold. */
const extraRuns = (at: string): AgentRow[] =>
  Array.from({ length: 30 }, (_, i) => ({
    row_kind: 'run',
    run_id: `run_dkt790_${String(i).padStart(2, '0')}`,
    run_state: 'live',
    client: 'claude-code',
    label: `dkt790-filler-${i}`,
    item_id: 'RCP-1',
    item_title: 'A run listed above Workspaces',
    project: 'RCP',
    doing: 'Building',
    last_signal_at: at,
    last_signal_kind: null,
    lease_expires_at: null,
    lease: 'held',
    provenance: null,
    at,
  }));

/** Hold `/api/agents` and `/api/workers` until `release()`; agents gets the extra runs. */
async function holdLists(page: Page) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/agents(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as AgentsResponse;
    await released;
    await route.fulfill({
      response: res,
      json: { ...body, rows: [...extraRuns(new Date().toISOString()), ...body.rows] },
    });
  });
  await page.route(/\/api\/workers(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await released;
    await route.continue();
  });
  return release;
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

test('the link lands on Workspaces after the lists above it load', async ({ ownerPage: page }) => {
  const release = await holdLists(page);
  await page.goto('/agents#workspaces');
  // The first render, before the lists: Workspaces is there and nothing can scroll yet.
  await expect(page.locator('#workspaces')).toBeVisible();
  await expect(page.locator('[data-section="agents-active"]')).toHaveCount(0);

  release();
  const active = page.locator('[data-section="agents-active"]');
  await expect(active.locator('tbody tr').filter({ hasText: 'dkt790-filler-29' })).toHaveCount(1);
  // The lists pushed Workspaces below the fold; Agents still brings it into view.
  await expect
    .poll(() => page.evaluate(() => document.getElementById('workspaces')!.offsetTop))
    .toBeGreaterThan(900);
  await expect(page.locator('#workspaces')).toBeInViewport();
});

test('it never pulls the page back after the owner scrolls', async ({ ownerPage: page }) => {
  const release = await holdLists(page);
  await page.goto('/agents#workspaces');
  await expect(page.locator('#workspaces')).toBeVisible();

  // The owner scrolls before the lists arrive: their place wins. Two frames first, so
  // the page has painted and listens; mouse.wheel returns before Chrome delivers the
  // wheel, so the lists are released only once the page has had it.
  await page.evaluate(() => {
    const w = window as unknown as { dkt790Wheel: Promise<void> };
    w.dkt790Wheel = new Promise((done) => addEventListener('wheel', () => done(), { once: true }));
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -200);
  await page.evaluate(() => (window as unknown as { dkt790Wheel: Promise<void> }).dkt790Wheel);
  release();
  const active = page.locator('[data-section="agents-active"]');
  await expect(active.locator('tbody tr').filter({ hasText: 'dkt790-filler-29' })).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await scrollY(page)).toBe(0);
  await expect(page.locator('#workspaces')).not.toBeInViewport();
});
