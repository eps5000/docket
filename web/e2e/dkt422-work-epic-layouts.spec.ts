import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
});

for (const layout of ['list', 'timeline'] as const) {
  test(`stress seed ${layout} has epic rows, one No epic group and no tickets`, async ({
    page,
    request,
  }) => {
    const response = await request.get(`/api/work?scope=STR&level=epics&layout=${layout}`);
    const work = (await response.json()) as {
      items: unknown[];
      epics: { id: string }[];
      no_epic: { project: string }[];
      timeline: { rows: { id: string }[] } | null;
    };
    expect(work.items).toEqual([]);
    if (layout === 'timeline') {
      expect(work.timeline?.rows.map((row) => row.id).sort()).toEqual(
        [
          ...work.epics.map((epic) => epic.id),
          ...work.no_epic.map((g) => `no-epic:${g.project}`),
        ].sort(),
      );
    }
    await page.goto(`/work?layout=${layout}`);
    await expect(page.locator(`[data-layout="${layout}"]`)).toBeVisible();
    for (const epic of work.epics) {
      await expect(page.locator(`[data-layout="${layout}"] [data-row="${epic.id}"]`)).toHaveCount(
        1,
      );
    }
    for (const group of work.no_epic) {
      await expect(
        page.locator(`[data-layout="${layout}"] [data-row="no-epic:${group.project}"]`),
      ).toHaveCount(1);
    }
    await expect(page.locator(`[data-layout="${layout}"] [data-row]`)).toHaveCount(
      work.epics.length + work.no_epic.length,
    );
    await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
    await expectAxeClean(page, `stress ${layout}`);
  });

  test(`Gameflow-sized ${layout} has 61 epic rows and axe passes`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const expectedIds = Array.from({ length: 61 }, (_, n) => `STR-${1001 + n}`);
    await page.route('**/api/work?**', async (route) => {
      const response = await route.fetch();
      if (!response.ok() || !route.request().url().includes('level=epics'))
        return route.fulfill({ response });
      const body = await response.json();
      if (!body.epics?.length) return route.fulfill({ response });
      const template = body.epics[0];
      body.epics = expectedIds.map((id, n) => ({
        ...template,
        id,
        title: `Gameflow-sized epic ${n + 1}`,
        status: n % 3 === 0 ? 'progress' : n % 3 === 1 ? 'done' : 'planning',
        planned_start: n % 2 === 0 ? '2026-12-01' : null,
        planned_end: n % 2 === 0 ? '2026-12-20' : null,
      }));
      if (body.timeline) {
        const row = body.timeline.rows[0];
        body.timeline.rows = body.epics.map(
          (epic: {
            id: string;
            title: string;
            status: string;
            planned_start: string | null;
            planned_end: string | null;
          }) => ({
            ...row,
            id: epic.id,
            title: epic.title,
            type: 'Epic',
            status: epic.status,
            planned_start: epic.planned_start,
            planned_end: epic.planned_end,
            actual_start: epic.id === expectedIds[0] ? '2026-12-03' : null,
            actual_end: null,
            blockers: [],
          }),
        );
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto(`/work?layout=${layout}`);
    const primary = page.locator(`[data-layout="${layout}"]`);
    await expect(primary.locator('[data-row]')).toHaveCount(62);
    const observedIds = await primary
      .locator('[data-row]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-row')));
    expect(observedIds.sort()).toEqual([...expectedIds, 'no-epic:STR'].sort());
    if (layout === 'list') {
      await expect(primary.locator(`[data-row="${expectedIds[0]}"]`)).toContainText('In progress');
      await expect(primary.locator(`[data-row="${expectedIds[1]}"]`)).toContainText('Done');
    } else {
      await expect(
        primary.locator(`[data-row="${expectedIds[0]}"] [data-bar="planned"]`),
      ).toHaveCount(1);
      await expect(
        primary.locator(`[data-row="${expectedIds[0]}"] [data-bar="actual"]`),
      ).toHaveCount(1);
      await expect(
        primary.locator(`[data-row="${expectedIds[1]}"] [data-bar="planned"]`),
      ).toHaveCount(0);
      await expect(primary.locator(`[data-row="${expectedIds[1]}"]`)).toContainText(
        'No planned dates.',
      );
    }
    const bounds = await primary.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(1440);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
    await expectAxeClean(page, `Gameflow-sized ${layout}`);
  });
}
