import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';
import type { RoadmapCandidate, RoadmapRow } from '@docket/shared';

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

test('Roadmap candidate rows show server headlines and leave older responses quiet', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  const longTitle = `A plain idea with a title that keeps explaining its purpose ${'across the whole roadmap '.repeat(8)}`;
  const longSentence = `Waiting for the owner to settle an important question ${'before the next agent can carry on '.repeat(8)}`;
  await page.route('**/api/roadmap?**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.candidates.rows = [
      {
        id: 'HL-IDEA',
        project: 'HL',
        title: longTitle,
        status: 'inbox',
        rank: null,
        headline: {
          verdict: 'not_started',
          verdict_word: 'Not started',
          text: 'This is only an idea so far.',
        },
      },
      {
        id: 'HL-OWNER',
        project: 'HL',
        title: 'Owner decision',
        status: 'inbox',
        rank: null,
        headline: { verdict: 'needs_you', verdict_word: 'Needs you', text: longSentence },
      },
      {
        id: 'HL-WAIT',
        project: 'HL',
        title: 'Blocked by another epic',
        status: 'inbox',
        rank: null,
        headline: { verdict: 'waiting', verdict_word: 'Waiting', text: 'Starts after HL-7.' },
      },
      { id: 'HL-OLD', project: 'HL', title: 'Older response', status: 'inbox', rank: null },
    ] satisfies RoadmapCandidate[];
    body.candidates.total = body.candidates.rows.length;
    body.candidates.next_cursor = null;
    await route.fulfill({ response, json: body });
  });

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/roadmap?project=all');
    for (const [id, verdict, sentence] of [
      ['HL-IDEA', 'Not started', 'This is only an idea so far.'],
      ['HL-OWNER', 'Needs you', longSentence],
      ['HL-WAIT', 'Waiting', 'Starts after HL-7.'],
    ] as const) {
      const row = page.locator(`[data-roadmap-candidate="${id}"]`);
      await expect(row.locator('[data-epic-headline][data-size="row"]')).toBeVisible();
      await expect(row.locator('.epic-headline-verdict')).toHaveText(verdict);
      await expect(row.locator('[data-epic-sentence]')).toHaveText(sentence);
      await expect(row).not.toContainText('Inbox · not on the roadmap');
    }
    const older = page.locator('[data-roadmap-candidate="HL-OLD"]');
    await expect(older.locator('[data-epic-headline]')).toHaveCount(0);
    await expect(older).not.toContainText('Inbox · not on the roadmap');
    const title = page.locator('[data-roadmap-candidate="HL-IDEA"] .rm-title');
    await expect(title).not.toHaveAttribute('title');
    const ownerHeadline = page.locator('[data-roadmap-candidate="HL-OWNER"] .rm-cand-headline');
    await expect(ownerHeadline).not.toHaveAttribute('title');
    for (const id of ['HL-IDEA', 'HL-OWNER', 'HL-WAIT', 'HL-OLD']) {
      const row = page.locator(`[data-roadmap-candidate="${id}"]`);
      await expect(row.locator('a[href], button, [tabindex="0"]')).toHaveCount(2);
    }
    const sentence = ownerHeadline.locator('[data-epic-sentence]');
    const height = async (selector: typeof title) =>
      selector.evaluate((element) => ({
        client: element.clientHeight,
        scroll: element.scrollHeight,
      }));
    const titleHeight = await height(title);
    const sentenceHeight = await height(sentence);
    expect(titleHeight.scroll).toBeLessThanOrEqual(titleHeight.client);
    expect(sentenceHeight.scroll).toBeLessThanOrEqual(sentenceHeight.client);
    expect(titleHeight.client).toBeGreaterThan(25);
    expect(sentenceHeight.client).toBeGreaterThan(25);
    const ideaRow = page.locator('[data-roadmap-candidate="HL-IDEA"]');
    const ownerRow = page.locator('[data-roadmap-candidate="HL-OWNER"]');
    const ideaHeight = (await ideaRow.boundingBox())!.height;
    const ownerHeight = (await ownerRow.boundingBox())!.height;
    const ownerBounds = (await ownerRow.boundingBox())!;
    const addBounds = (await ownerRow.locator('[data-control="add"]').boundingBox())!;
    expect(addBounds.y).toBeLessThan(ownerBounds.y + 20);
    expect(addBounds.x + addBounds.width).toBeGreaterThan(ownerBounds.x + ownerBounds.width - 20);
    await title.hover();
    expect((await ideaRow.boundingBox())!.height).toBe(ideaHeight);
    await sentence.hover();
    expect((await ownerRow.boundingBox())!.height).toBe(ownerHeight);
    await page.mouse.move(0, 0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await expectAxeClean(page, `Roadmap candidates ${theme}`, { themes: [theme] });
    await page.screenshot({ path: testInfo.outputPath(`roadmap-candidates-${theme}.png`) });
  }
});
