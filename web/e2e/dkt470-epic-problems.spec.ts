import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

const problem = (id: string, acknowledged = false) => ({
  kind: 'radar_conflict',
  id,
  item_id: 'RCP-1',
  title: 'Sample epic',
  reason: 'The branch is out of date with main.',
  related: [],
  link_id: null,
  run_id: null,
  resource_ids: [],
  branches: [],
  reached_you: 'Nobody is working on RCP-1',
  explanation: {
    what: 'The branch is out of date with main.',
    fix: 'Update the branch.',
    who: 'agent',
    who_text: 'An agent',
  },
  acknowledged: acknowledged ? { by: 'owner', at: '2026-12-13T10:00:00Z' } : null,
  resolution: null,
});

test('Needs you opens one epic problem in Status details; acknowledged links focus; cards fit and pass axe', async ({
  ownerPage: page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().addInitScript(() => sessionStorage.setItem('docket.scope', 'RCP'));
  let problems = [problem('rdf_one'), problem('rdf_two'), problem('rdf_three', true)];
  await page.route('**/api/needs-you**', async (route) => {
    try {
      const response = await route.fetch();
      const body = await response.json();
      delete body.owner_actions;
      delete body.handled_by_others;
      body.problems = [problems[0], ...(body.problems ?? [])];
      await route.fulfill({ response, json: body });
    } catch (error) {
      if (
        !/Response has been disposed|Target page, context or browser has been closed|Test ended/.test(
          String(error),
        )
      )
        throw error;
    }
  });
  await page.route('**/api/items/RCP-1', async (route) => {
    try {
      const response = await route.fetch();
      const body = await response.json();
      body.problems = problems;
      body.resolutions = [];
      await route.fulfill({ response, json: body });
    } catch (error) {
      if (
        !/Response has been disposed|Target page, context or browser has been closed|Test ended/.test(
          String(error),
        )
      )
        throw error;
    }
  });

  await page.goto('/');
  await page
    .locator('[data-card="problems"] [data-problem-id="rdf_one"]')
    .getByRole('link', { name: 'Open the item' })
    .click();
  await expect(page).toHaveURL(/\/items\/RCP-1\?tab=details&problem=rdf_one/);
  const status = page.locator('[data-section="status-details"]');
  const cards = status.locator('[data-banner="problems"]');
  await expect(cards.locator('[data-problem-id]')).toHaveCount(2);
  await expect(cards.locator('[data-problem-id="rdf_one"]')).toBeFocused();
  await expect(page.locator('.itempage > [data-banner="problems"]')).toHaveCount(0);
  await expect(cards.getByRole('button', { name: 'You acknowledged 1 problem' })).toBeVisible();

  await page.goto('/items/RCP-1?tab=activity&problem=rdf_three');
  await expect(page.getByRole('tab', { name: /^Details/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page).toHaveURL(/tab=details&problem=rdf_three/);
  await expect(cards.locator('[data-problem-id="rdf_three"]')).toBeFocused();
  await expect(cards.locator('[data-problem-id]')).toHaveCount(3);

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await expectAxeClean(page, `epic problems in Status details, ${theme}`, { themes: [theme] });
  }
  await page.screenshot({ path: testInfo.outputPath('epic-problems.png'), fullPage: true });

  problems = [];
  await page.goto('/items/RCP-1?tab=details');
  await expect(status.locator('[data-banner="problems"]')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});
