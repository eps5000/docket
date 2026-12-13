/** A 30-record label page remains accessible and readable at the desktop target. */
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('label decisions page through bounded reads and fit at 1440x900 in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cursors: (string | null)[] = [];
  const decisions = Array.from({ length: 30 }, (_, index) => ({
    id: `dec_dkt457_${index + 1}`,
    project: 'RCP',
    scope: { kind: 'label', id: 'ui-refresh' },
    title: `Label decision ${index + 1}`,
    decision_md: `Use the rule for label decision ${index + 1}.`,
    rationale_md: null,
    authority: 'agent',
    author: 'codex',
    status: index === 25 ? 'withdrawn' : 'active',
    supersedes_id: null,
    superseded_by_id: null,
    created_at: '2026-12-12T10:00:00.000Z',
    confirmed_at: null,
    version: 1,
  }));
  await page.route('**/api/decisions?**', async (route) => {
    const request = new URL(route.request().url());
    if (request.searchParams.get('scope_kind') !== 'label') return route.continue();
    const cursor = request.searchParams.get('cursor');
    cursors.push(cursor);
    await route.fulfill({
      json:
        cursor === 'page_2'
          ? { items: decisions.slice(25), next_cursor: null }
          : { items: decisions.slice(0, 25), next_cursor: 'page_2' },
    });
  });

  await page.goto('/labels/RCP/ui-refresh');
  const decisionsSection = page.locator('section[data-section="decisions"]');
  await expect(decisionsSection.locator('[data-decision="dec_dkt457_25"]')).toBeVisible();
  expect(cursors).toEqual([null]);
  await decisionsSection.getByRole('button', { name: 'Load more decisions' }).focus();
  await page.keyboard.press('Enter');
  await expect(decisionsSection.locator('[data-decision="dec_dkt457_30"]')).toBeVisible();
  await expect(decisionsSection.locator('[data-decision="dec_dkt457_27"]')).toBeFocused();
  expect(cursors).toEqual([null, 'page_2']);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await expectAxeClean(page, '30 label decisions at 1440x900');
});
