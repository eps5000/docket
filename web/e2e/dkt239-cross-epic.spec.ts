import type { ItemDetailResponse } from '@docket/shared';
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test('legacy cross-epic blocker is visible on both ticket pages and axe clean in both themes', async ({
  page,
}) => {
  await unlock(page.context());
  const response = await page.request.get('/api/items/RCP-14');
  expect(response.ok()).toBe(true);
  const detail = (await response.json()) as ItemDetailResponse;
  const link = detail.cross_epic_links?.[0];
  expect(link, 'the seeded legacy cross-epic link').toBeDefined();
  if (!link) return;

  for (const id of [link.from, link.to]) {
    await page.goto(`/items/${id}?tab=deps`);
    const problem = page.locator(
      `[data-problem-id="cross_epic_link:${link.link_id}"][data-problem="cross_epic_link"]`,
    );
    await expect(problem).toBeVisible();
    await expect(problem).toContainText('move the tickets into the same epic');
    const dependency = page.locator(`[data-cross-epic-link="${link.link_id}"]`);
    await expect(dependency).toBeVisible();
    await expect(dependency).toContainText('move the tickets into the same epic');
    await expectAxeClean(page, `${id} cross-epic blocker`);
  }
});
