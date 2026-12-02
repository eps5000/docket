/** DKT-179: the same quiet lead clock appears beside status on each surface. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { QuietLead } from '@docket/shared';
import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;
const quiet: QuietLead = {
  silent_since: new Date(Date.now() - 42 * 60_000).toISOString(),
  lease_expires_at: new Date(Date.now() + 18 * 60_000).toISOString(),
  holder: 'Codex · quiet-lead',
};
const quietActivity = (activity: Record<string, unknown> | null) => ({
  ...activity,
  kind: 'unknown',
  live: false,
  line1: { text: 'Current activity unknown' },
  line2: [{ text: 'Lead quiet', age: quiet.silent_since }],
  quiet_lead: quiet,
});

async function fixture(page: Page) {
  await page.route(/\/api\/(work(?:\?|$)|items\/RCP-(?:1|17)(?:\?|$))/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/work') {
      for (const item of data.items) {
        if (item.id === 'RCP-17') item.activity = quietActivity(item.activity);
      }
    } else if (path === '/api/items/RCP-1') {
      for (const item of data.children) {
        if (item.id === 'RCP-17') item.activity = quietActivity(item.activity);
      }
    } else {
      data.card_activity = quietActivity(data.card_activity);
    }
    await route.fulfill({ response, json: data });
  });
}

test('quiet lead clock on Work, Map, and item surfaces in both themes', async ({ page, agent }) => {
  await unlock(page.context());
  const claim = await agent.call('claim_lead', { id: 'RCP-17', agent_label: 'e2e-dkt179' });
  expect(claim.isError, claim.text).toBe(false);
  await page.context().addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
  });
  await fixture(page);

  await page.goto('/work?layout=board');
  const card = page.locator('a.tcard[data-item="RCP-17"]');
  const clock = card.locator('[data-quiet-lead]');
  await expect(clock).toHaveCount(1);
  await expect(clock).toHaveAttribute(
    'aria-label',
    /Quiet lead · silent .* · lease expires in .* · holder Codex · quiet-lead/,
  );
  await expect(card).toHaveAccessibleName(/Quiet lead/);
  await clock.hover();
  await expect(clock).toHaveAttribute('title', /Quiet lead · silent/);
  await card.focus();
  await expect
    .poll(() => clock.evaluate((el) => getComputedStyle(el, '::after').content))
    .toContain('Quiet lead');
  await expectAxeClean(page, 'quiet lead on Work', { include: '[data-layout="board"]' });
  if (out) {
    mkdirSync(out, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await card.screenshot({ path: join(out, `dkt179-clock-work-${theme}.png`) });
    }
  }

  await page.goto('/work?layout=list');
  const listRow = page.locator('[data-layout="list"] tr.clickrow').filter({ hasText: 'RCP-17' });
  await expect(listRow.locator('[data-quiet-lead]')).toHaveCount(1);
  await expectAxeClean(page, 'quiet lead on Work List', { include: '[data-layout="list"]' });

  await page.goto('/items/RCP-1?tab=map');
  const map = page.locator('.pm-node[data-pid="RCP-17"]');
  await expect(map.locator('[data-quiet-lead]')).toHaveCount(1);
  await expectAxeClean(page, 'quiet lead on Map', { include: '[data-progress-map]' });

  await page.goto('/items/RCP-1?tab=details');
  const tickets = page.locator('[data-section="tickets"]');
  await expect(tickets.locator('[data-ticket="RCP-17"] [data-quiet-lead]')).toHaveCount(1);
  await expectAxeClean(page, 'quiet lead on epic Tickets', { include: '[data-section="tickets"]' });

  await page.goto('/items/RCP-17');
  const detail = page.locator('[data-quiet-lead]');
  await expect(detail).toHaveCount(1);
  await detail.focus();
  await expect(detail).toHaveAttribute('title', /silent .* · lease expires in .* · holder/);
  await expect
    .poll(() => detail.evaluate((el) => getComputedStyle(el, '::after').content))
    .toContain('Quiet lead');
  await expectAxeClean(page, 'quiet lead on item');
});
