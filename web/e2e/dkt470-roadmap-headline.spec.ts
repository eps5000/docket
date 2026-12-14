import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';
import type { RoadmapRow } from '@docket/shared';

useSeededContainer();

const cases = (
  [
    ['needs_you', 'Needs you'],
    ['stuck', 'Stuck'],
    ['waiting', 'Waiting'],
    ['agents_on_it', 'Agents on it'],
    ['not_started', 'Not started'],
    ['done', 'Done'],
  ] as const
).flatMap(([verdict, verdict_word], group) =>
  ['Harbor', 'Cedar'].map((name, variant) => ({
    id: `HL-${group * 2 + variant + 1}`,
    verdict,
    verdict_word,
    text: `${name} ${group + 3} is the server's current sentence.`,
  })),
);

test('Roadmap shows both server values for every verdict at 1440 in light and dark', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.route('**/api/roadmap?**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.ranked.rows = cases.map((entry, index): RoadmapRow => ({
      id: entry.id,
      project: 'HL',
      title: `Epic ${entry.id}`,
      rank: index + 1,
      status: 'progress',
      workflow_state: {
        phase: 'build',
        substatus: 'building',
        next_owner: 'implementer',
        next_action: null,
      },
      blockers: { total: 0, items: [] },
      derived_blockers: { total: 0, items: [] },
      progress: { done: 1, total: 7, active: 1, queued: 0, blocked: 0 },
      producer: { state: 'none' },
      paused: false,
      held: false,
      unknown: [],
      stalled: 'Stalled: old duplicate status',
      headline: {
        verdict: entry.verdict,
        verdict_word: entry.verdict_word,
        text: entry.text,
        at_epic: 'HL-1',
      },
    }));
    body.ranked.total = cases.length;
    body.ranked.next_cursor = null;
    await route.fulfill({ response, json: body });
  });

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/roadmap?project=all');
    for (const entry of cases) {
      const row = page.locator(`[data-roadmap-row="${entry.id}"]`);
      await expect(row.locator('[data-epic-headline][data-size="row"]')).toBeVisible();
      await expect(row.locator('.epic-headline-verdict')).toHaveText(entry.verdict_word);
      await expect(row.locator('[data-epic-sentence]')).toHaveText(entry.text);
      await expect(row).not.toContainText('Build · building · implementer next');
      await expect(row).not.toContainText('Stalled: old duplicate status');
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await expectAxeClean(page, `Roadmap headlines ${theme}`, { themes: [theme] });
  }
});
