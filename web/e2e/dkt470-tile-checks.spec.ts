/** Existing epic tile checks collected here for the Work headline change. */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { WorkResponse } from '@docket/shared';
import { expect, expectAxeClean, setTheme } from './fixtures';

const out = process.env.DOCKET_E2E_SCREENSHOTS;

export async function expectNoDepsTile(page: Page): Promise<string> {
  await page.goto('/work');
  await expect(page.locator('a.epiccard').first()).toBeVisible();
  const work = (await page.evaluate(
    async () =>
      (await (await fetch('/api/work?scope=STR&layout=board&quick=active')).json()) as unknown,
  )) as WorkResponse;
  const epic = work.epics.find((e) => e.waits_on !== undefined);
  expect(epic, 'the stress project has an open epic with open tickets').toBeTruthy();
  expect(epic!.waits_on).toHaveLength(0);
  const card = page.locator(`a.epiccard[href="/items/${epic!.id}?tab=map"]`);
  await expect(card.locator('[data-epic-signal="deps"]')).toHaveCount(0);
  return epic!.id;
}
export async function expectIndicatorTile(
  page: Page,
  size: { name: string; width: number; height: number },
) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto('/work');
  await expect(page.locator('a.epiccard').first()).toBeVisible();
  await expect(page.locator('a.epiccard [data-epic-signal="deps"]')).toHaveCount(0);
  await expectAxeClean(page, `Work with the epic indicator at ${size.name}`, {
    include: '[data-card="epics"]',
  });
  if (out) {
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: join(out, `b70-indicator-${size.name}-${theme}.png`) });
    }
  }
}

export async function expectReadinessTile(
  page: Page,
  epic: string,
  shots: (page: Page, name: string) => Promise<void>,
) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().addInitScript(() => sessionStorage.setItem('docket.scope', 'RCP'));
  await page.goto('/work');
  const card = page.locator(`a.epiccard[href="/items/${epic}?tab=map"]`);
  await expect(card.locator('[data-epic-signal="readiness"]')).toContainText(
    'Not ready: 3 unshaped',
  );
  await expect(page.locator('a.epiccard[href="/items/RCP-1?tab=map"]')).not.toContainText(
    'Started with',
  );
  await shots(page, 'cards-1440');
  await expectAxeClean(page, 'epic cards', { include: '.epiccard' });
}

export async function expectMidflightTile(
  page: Page,
  epic: string,
  viewportName: string,
  shots: (page: Page, name: string) => Promise<void>,
) {
  await page.goto('/work');
  await page
    .getByRole('region', { name: 'In progress' })
    .getByRole('button', { name: /^Show all/ })
    .click();
  const card = page.locator(`a.epiccard[href="/items/${epic}?tab=map"]`);
  await expect(card.locator('[data-epic-signal="untriaged"]')).toContainText('2 untriaged');
  await expect(card).not.toContainText('Added since it started');
  await shots(page, `card-${viewportName}`);
  await expectAxeClean(page, `epic card ${viewportName}`, {
    include: `a.epiccard[href="/items/${epic}?tab=map"]`,
  });
}

export async function expectReleaseTile(page: Page) {
  await page.goto('/work');
  await expect(
    page.locator('a.epiccard[href="/items/RCP-1?tab=map"] [data-epic-signal="release"]'),
  ).toContainText('Release waits on 2 bugs');
}
