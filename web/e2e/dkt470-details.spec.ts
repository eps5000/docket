import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

for (const tab of ['details', 'release'] as const) {
  test(`epic ${tab} fits 1440 by 900 and passes axe in both themes`, async ({
    ownerPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    if (tab === 'details') {
      await page.route('**/api/items/RCP-1', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.epic_shared_changes = {
          parts: [{ part: 'file:web/src/recipe.tsx', tickets: ['RCP-14'] }],
          undeclared: { count: 0, tickets: [] },
        };
        await route.fulfill({ response, json: body });
      });
    }
    await page.goto(`/items/RCP-1?tab=${tab}`);
    await expect(page.locator('[data-section="epic-header"]')).toContainText('RCP-1');
    if (tab === 'details') {
      await expect(page.locator('[data-section="status-details"]')).toBeVisible();
      await expect(page.locator('[data-section="epic-shared-changes"]')).toContainText('RCP-14');
    } else await expect(page.locator('[data-section="release-tab"]')).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      if (tab === 'details')
        await expect(
          page
            .locator('[data-section="epic-shared-changes"]')
            .getByRole('link', { name: 'RCP-14' }),
        ).toHaveCSS('text-decoration-line', 'underline');
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectAxeClean(page, `epic ${tab} at 1440 by 900, ${theme}`, { themes: [theme] });
    }
  });
}

test('epic answer can be withdrawn with a reason and undone before delivery', async ({
  agent,
  ownerPage: page,
}) => {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Answer handoff proof',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  const asked = await agent.call('ask_owner', {
    id,
    question: 'Use the shorter route?',
    context: 'The team must choose a route.',
    why_it_matters: 'The next task depends on this answer.',
    options: [
      {
        label: 'Use it',
        description: 'Take the shorter route.',
        consequences: 'The next task starts sooner.',
        recommended: true,
      },
      {
        label: 'Wait',
        description: 'Keep the current route.',
        consequences: 'The next task starts later.',
      },
    ],
    recommendation_reason: 'The route is ready.',
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: 'Which route the team uses',
      boundary: 'Owner decision on the route',
    },
  });
  expect(asked.isError, asked.text).toBe(false);
  await page.goto(`/items/${id}?tab=details`);
  await page
    .locator('[data-section="epic-header"]')
    .getByRole('button', { name: /^Answer/ })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Send answer' }).click();
  const section = page.locator('[data-section="your-answers"]');
  await expect(section).toContainText('Use it');
  await expect(section).toContainText('The next agent on this epic gets your answer.');
  await section.getByRole('button', { name: 'Withdraw this answer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Withdraw this answer?' });
  await expect(dialog.getByRole('button', { name: 'Withdraw this answer' })).toBeDisabled();
  await dialog.getByLabel('Reason').fill('The route changed.');
  await dialog.getByRole('button', { name: 'Withdraw this answer' }).click();
  const toast = page.locator('.toast').filter({ hasText: 'Withdrew this answer.' });
  await expect(toast).toBeVisible();
  await expect(section).toHaveCount(0);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(section).toContainText('Use it');
});

test('Details acknowledges a creator-readied ticket projection', async ({ ownerPage: page }) => {
  let acknowledged = false;
  let posts = 0;
  const ticket = ((await (await page.request.get('/api/items/RCP-14')).json()) as { item: unknown })
    .item;
  await page.route('**/api/items/RCP-1', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.epic_midflight ??= {
      started_at: '2026-12-01T00:00:00Z',
      untriaged: 0,
      unclassified: 0,
      added: [],
    };
    body.epic_midflight.added = [
      {
        id: 'RCP-14',
        title: 'Late ticket',
        type: 'Implementation',
        status: 'ready',
        added_at: '2026-12-02T00:00:00Z',
        untriaged: false,
        reason: 'planning_miss',
        note: 'Missed in plan',
        ...(acknowledged
          ? {}
          : { self_readied: { label: 'agent', readied_at: '2026-12-02T01:00:00Z' } }),
      },
    ];
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/items/RCP-14/self-ready/acknowledge', async (route) => {
    posts++;
    acknowledged = true;
    await route.fulfill({ json: { mutation_id: 'synthetic-ack', item: ticket } });
  });
  await page.goto('/items/RCP-1?tab=details');
  const section = page.locator('[data-section="status-details"]');
  await section.getByRole('button', { name: 'Acknowledge RCP-14' }).click();
  await expect(section.getByRole('button', { name: 'Acknowledge RCP-14' })).toHaveCount(0);
  expect(posts).toBe(1);
});
