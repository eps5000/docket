import type { Page } from '@playwright/test';
import { connectAgent, expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }, testInfo) => {
  await unlock(page.context());
  await page.addInitScript(
    (project) => {
      localStorage.setItem('docket.notifications', 'off');
      sessionStorage.setItem('docket.scope', project);
    },
    testInfo.title.includes('real loose-ticket') ? 'RCP' : 'STR',
  );
});

async function openMap(page: Page) {
  await page.goto('/work?layout=map');
  await expect(page.locator('[data-layout="map"]')).toBeVisible();
}

test('Gameflow-sized Work Map shows every epic dependency and opens the epic Map tab', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/work?**', async (route) => {
    const response = await route.fetch();
    if (!response.ok() || !route.request().url().includes('level=epics'))
      return route.fulfill({ response });
    const body = await response.json();
    if (!body.epics?.length) return route.fulfill({ response });
    const template = body.epics[0];
    body.epics = Array.from({ length: 61 }, (_, index) => ({
      ...template,
      id: `STR-${1001 + index}`,
      title: `Gameflow-sized epic ${index + 1}`,
      status: index % 2 ? 'ready' : 'planning',
    }));
    body.items = [];
    body.epic_links = [
      ...Array.from({ length: 22 }, (_, index) => ({
        link_id: `direct-${index}`,
        from: `STR-${1001 + index}`,
        to: `STR-${1002 + index}`,
        derived: false,
        cleared: index === 0,
        ticket_pairs: [],
      })),
      {
        from: 'STR-1040',
        to: 'STR-1050',
        derived: true,
        cleared: false,
        ticket_pairs: [
          { link_id: 'cross-1', from: 'STR-400', to: 'STR-500', cleared: false },
          { link_id: 'cross-2', from: 'STR-401', to: 'STR-501', cleared: false },
        ],
      },
    ];
    await route.fulfill({ response, json: body });
  });
  await openMap(page);
  await expect(page.locator('[data-pid]')).toHaveCount(61);
  await expect(page.locator('[data-tickets-panel], [data-pid="STR-400"]')).toHaveCount(0);
  await expect(page.locator('[data-epic-edge="direct"]')).toHaveCount(22);
  await expect(page.locator('[data-epic-edge="derived"]')).toHaveCount(1);
  await expect(page.locator('.pm-edge[data-derived="true"]')).toHaveCount(1);
  expect(
    await page
      .locator('.pm-edge[data-from="STR-1001"]')
      .evaluate((edge) => getComputedStyle(edge).strokeDasharray),
  ).toBe('none');
  expect(
    await page
      .locator('.pm-edge[data-derived="true"]')
      .evaluate((edge) => getComputedStyle(edge).strokeDasharray),
  ).not.toBe('none');
  const fits = await page
    .locator('[data-layout="map"]')
    .evaluate((element) => element.getBoundingClientRect().bottom <= 900);
  expect(fits).toBe(true);
  await page.getByText('Links · 23').click();
  await expect(page.getByText('STR-400 → STR-500', { exact: true })).toBeVisible();
  await expect(page.getByText('STR-401 → STR-501', { exact: true })).toBeVisible();
  await expectAxeClean(page, 'epic Work Map, 61 epics at 1440x900');
  await page.locator('[data-pid="STR-1001"]').click();
  await expect(page).toHaveURL(/\/items\/STR-1001\?tab=map$/);
});

test('stress seed Work Map has zero ticket nodes, and Roadmap passes axe in both themes', async ({
  page,
}) => {
  await openMap(page);
  await expect(page.locator('[data-tickets-panel]')).toHaveCount(0);
  const response = await page.request.get('/api/work?scope=STR&layout=map&level=epics');
  const work = (await response.json()) as { epics: { id: string }[]; items: unknown[] };
  expect(work.items).toEqual([]);
  await expect(page.locator('[data-pid]')).toHaveCount(work.epics.length);
  expect(work.epics.length).toBeGreaterThan(0);
  await expectAxeClean(page, 'stress seed epic Work Map');
  await page.locator('[data-pid="STR-6"]').click();
  await expect(page).toHaveURL(/\/items\/STR-6\?tab=map$/);
  await expect(page.getByRole('tab', { name: 'Map' })).toHaveAttribute('aria-selected', 'true');
  await page.goto('/roadmap');
  await expect(page.getByRole('heading', { name: 'Roadmap', exact: true })).toBeVisible();
  await expectAxeClean(page, 'Roadmap with epic waits');
});

test('a real loose-ticket API link reaches the No epic node on Work Map', async ({ page }) => {
  const agent = await connectAgent('codex');
  try {
    const linked = await agent.call('link_items', { from: 'RCP-20', to: 'RCP-22', type: 'blocks' });
    expect(linked.isError, linked.text).toBe(false);
  } finally {
    await agent.close();
  }
  const response = await page.request.get('/api/work?scope=RCP&layout=map&level=epics');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    items: unknown[];
    epic_links: {
      from: string;
      to: string;
      derived: boolean;
      ticket_pairs: { from: string; to: string }[];
    }[];
  };
  expect(body.items).toEqual([]);
  const edge = body.epic_links.find(
    (item) =>
      item.from === 'no-epic:RCP' &&
      item.ticket_pairs.some((pair) => pair.from === 'RCP-20' && pair.to === 'RCP-22'),
  );
  expect(edge).toMatchObject({ derived: true });
  await page.goto('/work?layout=map');
  await expect(page.locator('[data-pid="no-epic:RCP"]')).toBeVisible();
  await expect(
    page.locator('[data-epic-edge="derived"]').filter({ hasText: 'no-epic:RCP' }),
  ).toHaveCount(1);
  await expect(page.locator('[data-pid="RCP-20"]')).toHaveCount(0);
  await page.locator('[data-pid="no-epic:RCP"]').click();
  await expect(page).toHaveURL(/\/projects\/RCP\/no-epic$/);
});
