import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'STR');
  });
});

for (const width of [1440, 1720]) {
  test(`epic tiles have equal height and three unwrapped lines at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/work');
    const tiles = page.locator('[data-card="epics"] a.epiccard');
    await expect(tiles.first()).toBeVisible();
    const geometry = await tiles.evaluateAll((nodes) =>
      nodes.map((node) => {
        const card = node as HTMLElement;
        const lines = [...card.querySelectorAll<HTMLElement>('[data-epic-line]')];
        return {
          height: card.getBoundingClientRect().height,
          lines: lines.length,
          wrapped: lines.some((line) => line.scrollHeight > line.clientHeight + 1),
        };
      }),
    );
    expect(geometry.length).toBeGreaterThan(2);
    expect(
      Math.max(...geometry.map((g) => g.height)) - Math.min(...geometry.map((g) => g.height)),
    ).toBeLessThanOrEqual(1);
    expect(geometry.every((g) => g.lines === 3 && !g.wrapped)).toBe(true);
    await expectAxeClean(page, `Work compact epic tiles at ${width}px`);
  });
}
