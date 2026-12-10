import { expect, test } from '@playwright/test';
import { expectAxeClean, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

const pending = {
  kind: 'production_smoke',
  label: 'Production smoke',
  satisfied_by:
    'Pass a Production smoke check with evidence naming the merged commit and deployed version or image digest.',
  actor: 'producer',
};

test('pending production step fits Work and passes axe on item and Work in both themes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.route('**/api/items/RCP-1', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.workflow_state = {
      ...body.item.workflow_state,
      phase: 'release',
      status: 'progress',
      substatus: 'release_checks',
      next_owner: 'producer',
      next_action: 'Pass Production smoke with merged commit and deployed version evidence',
      pending_steps: [pending],
    };
    body.item.checklist.checks = Array.from({ length: 4 }, (_, index) => ({
      id: `dkt350-check-${index}`,
      text: `Release check ${index + 1}`,
      state: 'pass',
      evidence: 'Verified in the release build',
      provenance: 'agent',
      after_review: false,
      added_by: 'agent',
    }));
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/work**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const cardItem = body.items.find((item: { id: string }) => item.id === 'RCP-14');
    if (cardItem) {
      cardItem.workflow_state = {
        ...cardItem.workflow_state,
        phase: 'release',
        status: 'progress',
        substatus: 'release_checks',
        next_owner: 'producer',
        next_action: 'Pass Production smoke with merged commit and deployed version evidence',
        pending_steps: [pending],
      };
    }
    const epic = body.epics.find((entry: { id: string }) => entry.id === 'RCP-1');
    if (epic) {
      epic.workflow_state = {
        ...epic.workflow_state,
        phase: 'release',
        status: 'progress',
        substatus: 'release_checks',
        next_owner: 'producer',
        pending_steps: [pending],
      };
    }
    await route.fulfill({ response, json: body });
  });

  await page.goto('/items/RCP-1');
  await page.getByRole('tab', { name: /^Checklist/ }).click();
  await expect(page.getByRole('tabpanel')).toContainText('4/4 passed · 1 release step pending');
  await expect(page.getByRole('tabpanel')).toContainText('Waiting for: Production smoke');
  await expectAxeClean(page, 'pending release item');

  await page.goto('/work');
  const card = page.locator('[data-layout="board"] [data-item="RCP-14"]');
  await expect(card).toContainText('Waiting for: Production smoke');
  await expect(card).toContainText('merged commit and deployed version');
  const epicCard = page.locator('[data-card="epics"] .epiccard').filter({ hasText: 'RCP-1' });
  await expect(epicCard).toContainText('Waiting for: Production smoke');
  await expect(epicCard).toHaveAttribute('title', /merged commit and deployed version/);
  await expectAxeClean(page, 'pending release Work');
  await card.scrollIntoViewIfNeeded();
  const bounds = await card.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(1440);
  // scrollIntoViewIfNeeded can leave a fractional pixel at the viewport edge.
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(901);
  await epicCard.scrollIntoViewIfNeeded();
  const epicBounds = await epicCard.boundingBox();
  expect(epicBounds).not.toBeNull();
  expect(epicBounds!.x + epicBounds!.width).toBeLessThanOrEqual(1440);
  expect(epicBounds!.y + epicBounds!.height).toBeLessThanOrEqual(901);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});
