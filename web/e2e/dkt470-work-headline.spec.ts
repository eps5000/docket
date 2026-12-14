import { join } from 'node:path';
import type { WorkResponse } from '@docket/shared';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();
const screenshots = process.env.DOCKET_E2E_SCREENSHOTS;

test('Start planning changes the same epic sentence on its page, Board and List', async ({
  ownerPage: page,
  agent,
  request,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
  });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Harbor creator workspace with a long export and review path',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  const planning = page.locator('[data-section="epic-planning"]');
  await planning.getByRole('button', { name: 'Start planning' }).click();
  const expectedSentence = 'You asked for a plan. No agent has picked it up yet.';
  await expect(page.locator('[data-section="epic-header"] [data-epic-sentence]')).toHaveText(
    expectedSentence,
  );
  const reply = await request.get('/api/work?scope=RCP&level=epics&layout=board');
  expect(reply.ok()).toBe(true);
  const work = (await reply.json()) as WorkResponse;
  const headline = work.epics.find((epic) => epic.id === id)?.headline;
  expect(headline).toBeTruthy();
  expect(headline!.text).toBe(expectedSentence);

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/work');
    const column = page.getByRole('region', { name: 'Planning' });
    const showAll = column.getByRole('button', { name: /^Show all/ });
    if (await showAll.count()) await showAll.click();
    const tile = column.locator(`a.epiccard[href="/items/${id}?tab=map"]`);
    await expect(tile.locator('[data-epic-headline]')).toContainText(headline!.verdict_word);
    await expect(tile.locator('[data-epic-sentence]')).toHaveText(expectedSentence);
    await expect(tile.locator('[data-epic-line="progress"] > span').last()).toHaveText(
      'No tickets',
    );
    expect(
      await tile
        .locator('.epiccard-title .et')
        .evaluate((element) => getComputedStyle(element).whiteSpace),
    ).toBe('nowrap');
    await tile.scrollIntoViewIfNeeded();
    const tileBounds = await tile.boundingBox();
    expect(tileBounds).not.toBeNull();
    expect(tileBounds!.y).toBeGreaterThanOrEqual(0);
    expect(tileBounds!.y + tileBounds!.height).toBeLessThanOrEqual(900);
    expect(await tile.getAttribute('title')).toContain(headline!.text);
    expect(await tile.getAttribute('title')).toContain(
      'Harbor creator workspace with a long export and review path',
    );
    await expect(tile.locator('[data-epic-stalled], [data-epic-signal]')).toHaveCount(0);
    if (screenshots)
      await page.screenshot({ path: join(screenshots, `dkt494-board-${theme}.png`) });
    await tile.locator('[data-epic-sentence]').focus();
    await expect(tile.locator('[data-epic-sentence]')).toBeFocused();
    await expectAxeClean(page, `DKT-494 Board ${theme}`, { themes: [theme] });

    await page.goto('/work?layout=list');
    const row = page.locator(`[data-layout="list"] tr[data-row="${id}"]`);
    await expect(row.locator('[data-epic-headline]')).toContainText(headline!.verdict_word);
    await expect(row.locator('[data-epic-sentence]')).toHaveText(expectedSentence);
    await expect(page.getByRole('columnheader', { name: 'Where it stands' })).toBeVisible();
    const rowHeader = row.locator('th[scope="row"]');
    expect(await rowHeader.evaluate((element) => getComputedStyle(element).textTransform)).toBe(
      'none',
    );
    expect(await rowHeader.evaluate((element) => getComputedStyle(element).letterSpacing)).toBe(
      'normal',
    );
    if (screenshots) await page.screenshot({ path: join(screenshots, `dkt494-list-${theme}.png`) });
    await expectAxeClean(page, `DKT-494 List ${theme}`, { themes: [theme] });

    await page.goto(`/items/${id}`);
    await expect(page.locator('[data-section="epic-header"] [data-epic-sentence]')).toHaveText(
      expectedSentence,
    );
    await page.getByRole('tab', { name: 'Details' }).click();
    await expect(page.getByRole('tab', { name: 'Details' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    if (screenshots) await page.screenshot({ path: join(screenshots, `dkt494-epic-${theme}.png`) });
    await expectAxeClean(page, `DKT-494 epic ${theme}`, { themes: [theme] });
  }
});
