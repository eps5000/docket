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
    };
    expect(work.items).toEqual([]);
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
    await page.route('**/api/work?**', async (route) => {
      const response = await route.fetch();
      if (!response.ok() || !route.request().url().includes('level=epics'))
        return route.fulfill({ response });
      const body = await response.json();
      if (!body.epics?.length) return route.fulfill({ response });
      const template = body.epics[0];
      body.epics = Array.from({ length: 61 }, (_, n) => ({
        ...template,
        id: `STR-${1001 + n}`,
        title: `Gameflow-sized epic ${n + 1}`,
        status: 'progress',
      }));
      if (body.timeline) {
        const row = body.timeline.rows[0];
        body.timeline.rows = row
          ? body.epics.map((epic: { id: string; title: string }) => ({
              ...row,
              id: epic.id,
              title: epic.title,
              type: 'Epic',
            }))
          : [];
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto(`/work?layout=${layout}`);
    await expect(page.locator(`[data-layout="${layout}"] [data-row]`)).toHaveCount(62);
    await expect(page.locator('[data-tickets-panel], .tcard')).toHaveCount(0);
    await expectAxeClean(page, `Gameflow-sized ${layout}`);
  });
}
