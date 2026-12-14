/** Existing epic tile checks, kept on the Work screen for DKT-494. */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { WorkResponse } from '@docket/shared';
import {
  expect,
  expectAxeClean,
  passNonSuccess,
  setTheme,
  test,
  unlock,
  useSeededContainer,
} from './fixtures';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;
const SIZES = [
  { name: '1440', width: 1440, height: 900 },
  { name: '1024', width: 1024, height: 768 },
] as const;

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.context().addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
});

async function shots(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

async function rcpWork(page: Page, change: (epic: WorkResponse['epics'][number]) => void) {
  await page.context().addInitScript(() => sessionStorage.setItem('docket.scope', 'RCP'));
  await page.route('**/api/work?**', async (route) => {
    const response = await route.fetch();
    if (await passNonSuccess(route, response)) return;
    const body = (await response.json()) as WorkResponse;
    const epic = body.epics.find((row) => row.id === 'RCP-1');
    if (!epic) throw new Error('RCP-1 missing from Work fixture');
    change(epic);
    await route.fulfill({ response, json: body });
  });
}

test('an epic tile omits no-dependency copy', async ({ page }) => {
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
});

for (const size of SIZES) {
  test(`epic tiles: axe at ${size.name}`, async ({ page }) => {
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
  });
}

test('an unshaped epic tile says what is not ready', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rcpWork(page, (epic) => {
    epic.headline = {
      verdict: 'agents_on_it',
      verdict_word: 'Agents on it',
      text: 'Three tickets need details before this epic can move on.',
    };
    epic.readiness = {
      state: 'not_ready',
      unshaped: [
        { id: 'RCP-90', title: 'First idea', status: 'inbox' },
        { id: 'RCP-91', title: 'Second idea', status: 'inbox' },
        { id: 'RCP-92', title: 'Planning ticket', status: 'planning' },
      ],
    };
  });
  await page.goto('/work');
  const card = page.locator('a.epiccard[href="/items/RCP-1?tab=map"]');
  await expect(card.locator('[data-epic-sentence]')).toHaveText(
    'Three tickets need details before this epic can move on.',
  );
  await expect(card.locator('[data-epic-signal="readiness"]')).toHaveCount(0);
  await expect(card).not.toContainText('Started with');
  await shots(page, 'b74-cards-1440');
  await expectAxeClean(page, 'epic cards', { include: '.epiccard' });
});

for (const size of SIZES) {
  test(`a mid-flight epic tile shows only the untriaged count at ${size.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await rcpWork(page, (epic) => {
      epic.headline = {
        verdict: 'agents_on_it',
        verdict_word: 'Agents on it',
        text: 'Agents are sorting two new tickets before building carries on.',
      };
      epic.midflight = {
        started_at: '2026-12-01T00:00:00.000Z',
        added: [
          {
            id: 'RCP-90',
            title: 'Queue crash',
            type: 'Bug',
            status: 'inbox',
            added_at: '2026-12-02T00:00:00.000Z',
            untriaged: true,
          },
          {
            id: 'RCP-91',
            title: 'Metered sync',
            type: 'Story',
            status: 'inbox',
            added_at: '2026-12-02T00:00:00.000Z',
            untriaged: true,
          },
        ],
        untriaged: 2,
      };
    });
    await page.goto('/work');
    const showAll = page
      .getByRole('region', { name: 'In progress' })
      .getByRole('button', { name: /^Show all/ });
    if (await showAll.count()) await showAll.click();
    const card = page.locator('a.epiccard[href="/items/RCP-1?tab=map"]');
    await expect(card.locator('[data-epic-sentence]')).toHaveText(
      'Agents are sorting two new tickets before building carries on.',
    );
    await expect(card.locator('[data-epic-signal="untriaged"]')).toHaveCount(0);
    await expect(card).not.toContainText('Added since it started');
    await shots(page, `b79-card-${size.name}`);
    await expectAxeClean(page, `epic card ${size.name}`, {
      include: 'a.epiccard[href="/items/RCP-1?tab=map"]',
    });
  });
}

test('a release tile counts both open bugs', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rcpWork(page, (epic) => {
    epic.headline = {
      verdict: 'stuck',
      verdict_word: 'Stuck',
      text: 'Two release bugs must be fixed before this epic can finish.',
    };
    if (!epic.release) throw new Error('RCP-1 has no release fixture');
    epic.release = { ...epic.release, left: 2, open_bugs: 2 };
  });
  await page.goto('/work');
  const card = page.locator('a.epiccard[href="/items/RCP-1?tab=map"]');
  await expect(card.locator('[data-epic-sentence]')).toHaveText(
    'Two release bugs must be fixed before this epic can finish.',
  );
  await expect(card.locator('[data-epic-signal="release"]')).toHaveCount(0);
  await expectAxeClean(page, 'release tile', { include: '.epiccard' });
});
