import { expect, test, unlock, useSeededContainer } from './fixtures';
import type { EpicHeadline } from '@docket/shared';

useSeededContainer();

test('an epic shows the server headline and its action in place of repeated status facts', async ({
  page,
}) => {
  await unlock(page.context());
  let current: EpicHeadline = {
    state: 'gf215',
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: "Can't start: STR-19 needs your answer for the northern launch.",
    detail: 'One answer will also clear STR-28.',
    action: { label: 'Answer on STR-19', href: '/items/STR-19', primary: true },
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  };
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = 'Northern launch';
    body.headline = current;
    await route.fulfill({ response, json: body });
  });

  await page.goto('/items/STR-6');
  const header = page.locator('[data-section="epic-header"]');
  await expect(header).toContainText('Northern launch');
  await expect(header.locator('[data-epic-headline]')).toContainText(current.text);
  await expect(header.getByRole('link', { name: 'Answer on STR-19' })).toHaveAttribute(
    'href',
    '/items/STR-19',
  );
  await expect(header).not.toContainText('Open blockers:');
  await expect(header).not.toContainText('next:');

  current = {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Being built: 5 of 12 tickets are done for the southern launch.',
    detail: 'Two agents are working on it.',
    action: { label: 'Open activity', href: '/items/STR-6?tab=activity', primary: false },
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  };
  await page.reload();
  await expect(header.locator('[data-epic-headline]')).toContainText(current.text);
  await expect(header).not.toContainText('northern launch');
});
