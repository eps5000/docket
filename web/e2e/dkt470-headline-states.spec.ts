/** DKT-491: the developer kit walks every schema state in the approved layout. */
import { EPIC_HEADLINE_STATES } from '@docket/shared';
import { EPIC_HEADLINE_WORDS } from '../../server/src/domain/headline-words';
import { expect, expectAxeClean, test } from './fixtures/index';

test.use({ hasTouch: true });
test.setTimeout(300_000);

test('every headline state fits at 1440x900 with exact words and clean axe in light and dark', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`http://127.0.0.1:${process.env.DOCKET_KIT_PORT ?? 5179}/dev/kit`);
  const stateSelect = page.getByLabel('State', { exact: true });
  const themeSelect = page.getByLabel('Theme', { exact: true });
  await expect(stateSelect.locator('option')).toHaveCount(EPIC_HEADLINE_STATES.length);
  const verdictShots = new Set(['gf215', 'nobody', 'waits', 'building', 'idea', 'done']);

  for (const theme of ['light', 'dark'] as const) {
    await themeSelect.selectOption(theme);
    for (const state of EPIC_HEADLINE_STATES) {
      await stateSelect.selectOption(state);
      const demo = page.locator(`[data-headline-state="${state}"]`);
      const pageHeadline = demo.locator('[data-size="page"]');
      const tile = demo.locator('[data-size="tile"]');
      const row = demo.locator('[data-size="row"]');
      await expect(pageHeadline).toBeVisible();
      await expect(tile).toBeVisible();
      await expect(row).toBeVisible();
      const metrics = await demo.evaluate((element) => {
        const headline = element.querySelector('[data-size="page"]') as HTMLElement;
        const exampleHeader = element.querySelector('[data-example-header]') as HTMLElement;
        const tile = element.querySelector('[data-size="tile"]') as HTMLElement;
        const tileSentence = tile.querySelector('[data-epic-sentence]') as HTMLElement;
        const sentence = headline.querySelector('[data-epic-sentence]') as HTMLElement;
        const verdict = headline.querySelector('.epic-headline-verdict') as HTMLElement;
        const lineHeight = parseFloat(getComputedStyle(tileSentence).lineHeight);
        return {
          height: exampleHeader.getBoundingClientRect().height,
          rows: headline.querySelectorAll('[data-testid="epic-owner-row"]').length,
          words: (exampleHeader.textContent ?? '').trim().split(/\s+/).length,
          sentence: sentence.textContent,
          tileSentence: tileSentence.textContent,
          rowSentence: element.querySelector('[data-size="row"] [data-epic-sentence]')?.textContent,
          tileTitle: tileSentence.title,
          tileHeight: tileSentence.getBoundingClientRect().height,
          twoLines: 2 * lineHeight + 1,
          verdict: verdict.textContent,
          overflow: element.scrollWidth - element.clientWidth,
        };
      });
      expect(metrics.sentence, `${state} sentence`).toBeTruthy();
      expect(metrics.verdict, `${state} verdict`).toBeTruthy();
      expect(metrics.sentence).toBe(EPIC_HEADLINE_WORDS[state].text);
      expect(metrics.verdict).toBe(EPIC_HEADLINE_WORDS[state].verdict_word);
      expect(metrics.tileSentence).toBe(metrics.sentence);
      expect(metrics.rowSentence).toBe(metrics.sentence);
      expect(metrics.tileTitle).toBe(metrics.sentence);
      expect(metrics.tileHeight, `${state} tile two lines`).toBeLessThanOrEqual(metrics.twoLines);
      expect(metrics.overflow, `${state} sideways overflow`).toBeLessThanOrEqual(1);
      expect(metrics.height, `${state} height`).toBeLessThanOrEqual(metrics.rows > 0 ? 350 : 225);
      if (metrics.rows === 0) expect(metrics.words, `${state} words`).toBeLessThanOrEqual(60);
      await expectAxeClean(page, `${state} headline`, {
        include: `[data-headline-state="${state}"]`,
        themes: [theme],
      });
      if (theme === 'light' && verdictShots.has(state)) {
        await test
          .info()
          .attach(`verdict-${state}`, { body: await demo.screenshot(), contentType: 'image/png' });
      }
    }
  }
});

test('count panels open with keyboard and touch; older servers show plain counts', async ({
  page,
}) => {
  await page.goto(`http://127.0.0.1:${process.env.DOCKET_KIT_PORT ?? 5179}/dev/kit`);
  await page.getByLabel('State', { exact: true }).selectOption('many');
  const demo = page.locator('[data-headline-state="many"]');
  const later = demo.getByRole('button', { name: '1 thing for you later' });
  await later.focus();
  await later.press('Enter');
  await expect(later).toHaveAttribute('aria-expanded', 'true');
  await expect(demo.getByText(/Install the chat helper/)).toBeVisible();
  await later.press('Space');
  await expect(later).toHaveAttribute('aria-expanded', 'false');
  const problems = demo.getByRole('button', { name: '2 problems agents are handling' });
  await problems.tap();
  await expect(problems).toHaveAttribute('aria-expanded', 'true');
  await expect(demo.getByText(/Two branches change the same files/)).toBeVisible();
  const legacy = page.locator('[data-headline-state="legacy-counts"]');
  await expect(legacy.getByText('1 thing for you later')).toBeVisible();
  await expect(legacy.getByRole('button', { name: '1 thing for you later' })).toHaveCount(0);
  await page.getByLabel('State', { exact: true }).selectOption('nobody');
  const tileSentence = page.locator(
    '[data-headline-state="nobody"] [data-size="tile"] [data-epic-sentence]',
  );
  await tileSentence.focus();
  expect(await tileSentence.evaluate((element) => getComputedStyle(element).webkitLineClamp)).toBe(
    'none',
  );
});
