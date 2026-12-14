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
  test(`epic titles and sentences fit the tiles at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/work');
    const tiles = page.locator('[data-card="epics"] a.epiccard:not(.work-loose-tile)');
    await expect(tiles.first()).toBeVisible();
    const geometry = await tiles.evaluateAll((nodes) =>
      nodes.map((node) => {
        const card = node as HTMLElement;
        const sentence = card.querySelector<HTMLElement>('[data-epic-sentence]');
        return {
          height: card.getBoundingClientRect().height,
          headline: !!sentence,
          twoLines: sentence
            ? sentence.getBoundingClientRect().height <=
              Number.parseFloat(getComputedStyle(sentence).lineHeight) * 2 + 1
            : false,
        };
      }),
    );
    expect(geometry.length).toBeGreaterThan(2);
    expect(
      geometry.every((g) => g.headline && g.twoLines),
      JSON.stringify(geometry),
    ).toBe(true);
    expect(Math.max(...geometry.map((g) => g.height))).toBeLessThan(180);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await expectAxeClean(page, `Work compact epic tiles at ${width}px`);
  });
}
