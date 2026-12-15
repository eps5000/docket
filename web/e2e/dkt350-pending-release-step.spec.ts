import { expect, test } from '@playwright/test';
import { expectAxeClean, passNonSuccess, unlock, useSeededContainer } from './fixtures';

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
  request,
}) => {
  test.setTimeout(120_000);
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.route(/\/api\/items\/RCP-(?:1|14)(?:\?|$)/, async (route) => {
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
  // /api/work only: the ticket page's Worker panel also reads /api/workers (DKT-453).
  await page.route(/\/api\/work(\?|$)/, async (route) => {
    const response = await route.fetch();
    if (await passNonSuccess(route, response)) return;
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

  await page.goto('/items/RCP-14');
  await expect(page.getByRole('main')).toContainText('release checks');
  await expect(page.getByRole('main')).toContainText('merged commit and deployed version');
  await expectAxeClean(page, 'pending release ticket');
  await page.goto('/work');
  const epicCard = page.locator('a.epiccard[href="/items/RCP-1?tab=map"]');
  const work = await request.get('/api/work?scope=RCP&level=epics&layout=board');
  const body = await work.json();
  const sentence = body.epics.find((epic: { id: string }) => epic.id === 'RCP-1')?.headline?.text;
  expect(sentence).toBeTruthy();
  await expect(epicCard.locator('[data-epic-sentence]')).toHaveText(sentence);
  await expect(epicCard.locator('[data-epic-signal="waiting"]')).toHaveCount(0);
  expect(await epicCard.getAttribute('title')).toContain(sentence);
  await expectAxeClean(page, 'pending release Work board');
  await epicCard.scrollIntoViewIfNeeded();
  const epicBounds = await epicCard.boundingBox();
  expect(epicBounds).not.toBeNull();
  expect(epicBounds!.x + epicBounds!.width).toBeLessThanOrEqual(1440);
  expect(epicBounds!.y + epicBounds!.height).toBeLessThanOrEqual(901);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});
