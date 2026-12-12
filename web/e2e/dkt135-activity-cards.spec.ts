/**
 * DKT-135 (UI_SPEC §5 "Activity lines"; DKT-133 status-cards.md v2, variant
 * A): Work, Map and item detail show one server reading as two lines under
 * the card's status, with a Details disclosure beside the card that works by
 * pointer, keyboard and touch. Only a fresh observed agent earns the live
 * mark; holds, queues, blocks, unknowns and owner waits never pulse, and the
 * pulse stops under reduced motion. Axe passes in both themes, and the map
 * card's lines stay two physical lines at its 200px width. With
 * DOCKET_E2E_SCREENSHOTS set it saves the PR's light and dark screenshots.
 */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { CardActivity, ItemDetailResponse, WorkResponse } from '@docket/shared';
import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();
test.use({ hasTouch: true });

const out = process.env.DOCKET_E2E_SCREENSHOTS;

const inScope = async (page: Page, scope: string) => {
  await unlock(page.context());
  await page.context().addInitScript((s) => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', s);
  }, scope);
};

const api = async <T>(page: Page, path: string): Promise<T> =>
  page.evaluate(async (p) => (await fetch(p)).json(), path) as Promise<T>;

const shots = async (page: Page, name: string) => {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `dkt135-${name}-${theme}.png`) });
  }
};

/** The words of a reading, without the ages that tick between two reads. */
const words = (a: CardActivity | null | undefined) =>
  a ? { kind: a.kind, live: a.live, line1: a.line1.text, line2: a.line2.map((p) => p.text) } : null;

test('one reading on Work, Map and item detail; Details works by keyboard, pointer and touch', async ({
  page,
  agent,
}) => {
  await inScope(page, 'RCP');
  const claim = await agent.call('claim_lead', { id: 'RCP-17', agent_label: 'e2e-dkt135' });
  expect(claim.isError, claim.text).toBe(false);
  const run_id = claim.structured.run_id as string;
  // The run's own heartbeat is an observed session signal; its phase is a declaration.
  const beat = await agent.call('heartbeat', { run_id, phase: 'implementing' });
  expect(beat.isError, beat.text).toBe(false);

  // Work → List keeps ticket activity while Board now shows epics.
  await page.goto('/work?layout=list');
  const board = (id: string) =>
    page
      .locator('[data-layout="list"]')
      .getByRole('row')
      .filter({ has: page.getByRole('link', { name: id, exact: true }) })
      .locator('[data-work-activity]');
  await expect(board('RCP-17')).toHaveAttribute('data-work-activity', 'live');
  await expect(board('RCP-17').locator('[data-activity-line="1"]')).toHaveText(
    'Live · Implementing',
  );
  await expect(board('RCP-17').locator('[data-activity-line="2"]')).toHaveText(/^Session \d+[sm]$/);
  // Ready cards behind a blocker fold into "Waiting · n" (decision 48); a Planning one shows.
  await expect(board('RCP-23')).toHaveAttribute('data-work-activity', 'queued');
  await expect(board('RCP-23').locator('[data-activity-line="1"]')).toHaveText(
    'Queued · after RCP-12',
  );
  await expect(board('RCP-23').locator('[data-activity-line="2"]')).toHaveText(
    /^Docket \d+[sm] · RCP-12 next$/,
  );
  // Only live cards carry the mark, and no card says only "reported".
  expect(await page.locator('.wa-dot').count()).toBe(
    await page.locator('[data-work-activity][data-live]').count(),
  );
  await expect(page.locator('[data-activity-line="1"]', { hasText: /reported/i })).toHaveCount(0);
  await expectAxeClean(page, 'Work list with activity lines', {
    include: '[data-layout="list"]',
  });
  await shots(page, 'work');

  // The same words from the server on Work and the item page (FR-010).
  const work = await api<WorkResponse>(page, '/api/work?scope=RCP');
  const detail = await api<ItemDetailResponse>(page, '/api/items/RCP-17');
  expect(words(detail.card_activity)).toEqual(
    words(work.items.find((i) => i.id === 'RCP-17')?.activity),
  );
  const epic = await api<ItemDetailResponse>(page, '/api/items/RCP-1');
  expect(words(epic.children.find((c) => c.id === 'RCP-16')?.activity)).toEqual(
    words(work.items.find((i) => i.id === 'RCP-16')?.activity),
  );

  // Map: at most two activity lines under the status, each one physical line at 200px.
  await page.goto('/items/RCP-1?tab=map');
  const map = page.locator('[data-progress-map]');
  const node = map.locator('.pm-node[data-pid="RCP-17"]');
  await expect(node.locator('[data-activity-line]')).toHaveCount(2);
  await expect(node.locator('[data-activity-line="1"]')).toHaveText('Live · Implementing');
  // Each line is one row, and its plain activity (or source and age) is always whole:
  // the first segment fits inside the line's box; later ones may drop whole into Details.
  const lines = await map.locator('.pm-node [data-activity-line]').evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      const first = el.querySelector('.wa-seg')!.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 15;
      return {
        text: el.textContent,
        oneRow: box.height <= lh * 1.5,
        whole:
          first.top >= box.top - 1 &&
          first.bottom <= box.bottom + 1 &&
          first.right <= box.right + 1,
      };
    }),
  );
  expect(lines.length).toBeGreaterThan(4);
  expect(lines.filter((l) => !l.oneRow || !l.whole)).toEqual([]);
  await expect(node.locator('.pm-status')).not.toContainText('reported');

  // Details: a sibling of the card button, by keyboard…
  const details = map.getByRole('button', { name: 'Details: evidence for RCP-17' });
  await details.focus();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  const panel = map.getByRole('region', { name: 'Activity evidence for RCP-17' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('The agent’s own Docket session signalled');
  await expect(panel).toContainText('implementing by the agent');
  await expectAxeClean(page, 'map with Details open', { include: '[data-progress-map]' });
  await shots(page, 'map');
  await page.keyboard.press('Escape');
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(details).toBeFocused();
  await expect(page).toHaveURL(/\/items\/RCP-1\?tab=map$/);
  // …by Space, by touch, and a click outside closes it.
  await page.keyboard.press('Space');
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await page.mouse.click(5, 5);
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await details.tap();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(/\/items\/RCP-1\?tab=map$/);
  const box = await details.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(24);

  // Item detail: the same lines in the agent bar, the evidence open in place.
  await page.goto('/items/RCP-17');
  const bar = page.getByRole('region', { name: 'Lead agent' });
  await expect(bar.locator('[data-activity-line="1"]')).toHaveText('Live · Implementing');
  await bar.getByRole('button', { name: 'Details: evidence for RCP-17' }).click();
  await expect(bar.getByRole('region', { name: 'Activity evidence for RCP-17' })).toContainText(
    'Docket checked',
  );
  await expectAxeClean(page, 'item detail activity', { include: '[aria-label="Lead agent"]' });
  await shots(page, 'detail');
});

test('holds, queues, blocks, unknowns and owner waits never pulse; reduced motion stops it', async ({
  page,
  agent,
}) => {
  await inScope(page, 'all');
  await page.goto('/work?layout=list');
  const row = (id: string) =>
    page
      .locator('[data-layout="list"]')
      .getByRole('row')
      .filter({ has: page.getByRole('link', { name: id, exact: true }) })
      .locator('[data-work-activity]');
  const cases = [
    ['DOC-4', 'on_hold', 'On hold · your answer'],
    ['DOC-7', 'blocked', 'Blocked · blocker loop'],
    ['RCP-16', 'queued', 'Queued · after RCP-19 +1'],
    ['RCP-12', 'waiting', 'Waiting on owner review'],
    ['RCP-15', 'unknown', 'Current activity unknown'],
  ] as const;
  for (const [id, kind, text] of cases) {
    await expect(row(id), id).toHaveAttribute('data-work-activity', kind);
    await expect(row(id).locator('[data-activity-line="1"]'), id).toHaveText(text);
    await expect(row(id).locator('.wa-dot'), id).toHaveCount(0);
  }
  await expectAxeClean(page, 'Work list with activity lines', { include: '[data-layout="list"]' });

  // A live card under reduced motion keeps its mark, still.
  const claim = await agent.call('claim_lead', { id: 'RCP-22', agent_label: 'e2e-dkt135-2' });
  if (!claim.isError) {
    await agent.call('heartbeat', { run_id: claim.structured.run_id, phase: 'checks' });
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/work?layout=list');
  const dot = page.locator('[data-work-activity="live"] .wa-dot').first();
  await expect(dot).toBeVisible();
  expect(await dot.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  expect(
    await page
      .locator('[data-work-activity="live"] .wa-dot')
      .first()
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe('tlpulse');
});

test('narrow width: the List row keeps its lines and Details reachable', async ({ page }) => {
  await inScope(page, 'RCP');
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/work?layout=list');
  const card = page
    .locator('[data-layout="list"]')
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'RCP-23', exact: true }) });
  await expect(card.locator('[data-activity-line="1"]')).toHaveText('Queued · after RCP-12');
  const button = card.getByRole('button', { name: 'Details: evidence for RCP-23' });
  await button.click();
  await expect(card.getByRole('region', { name: 'Activity evidence for RCP-23' })).toContainText(
    'Starts after RCP-12',
  );
  // The card's own link still opens the item; the disclosure never did.
  await expect(page).toHaveURL(/\/work/);
  await expectAxeClean(page, 'narrow list, Details open', { include: '[data-layout="list"]' });
});
