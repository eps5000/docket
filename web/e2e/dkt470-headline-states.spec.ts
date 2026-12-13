/** DKT-491: the developer kit walks every schema state in the approved layout. */
import { EPIC_HEADLINE_WORDS } from '../../server/src/domain/headline-words';
import { createServer, type ViteDevServer } from 'vite';
import { expect, expectAxeClean, test } from './fixtures/index';

test.use({ hasTouch: true });
test.setTimeout(300_000);

let kitServer: ViteDevServer | undefined;
let kitURL: string;
test.beforeAll(async () => {
  if (process.env.DOCKET_E2E_KIT !== '0') {
    kitURL = `http://127.0.0.1:${process.env.DOCKET_KIT_PORT ?? 5179}`;
    return;
  }
  kitServer = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await kitServer.listen();
  const address = kitServer.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Kit server has no port');
  kitURL = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  await kitServer?.close();
});

test('every headline state fits at 1440x900 with exact words and clean axe in light and dark', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${kitURL}/dev/kit`);
  const stateSelect = page.getByLabel('State', { exact: true });
  const themeSelect = page.getByLabel('Theme', { exact: true });
  const states = Object.keys(EPIC_HEADLINE_WORDS) as (keyof typeof EPIC_HEADLINE_WORDS)[];
  await expect(stateSelect.locator('option')).toHaveCount(states.length);
  const verdictShots = new Set(['gf215', 'nobody', 'waits', 'building', 'idea', 'done']);

  for (const theme of ['light', 'dark'] as const) {
    await themeSelect.selectOption(theme);
    for (const state of states) {
      await stateSelect.selectOption(state);
      const demo = page.locator(`[data-headline-state="${state}"]`);
      const pageHeadline = demo.locator('[data-size="page"]');
      const tile = demo.locator('[data-size="tile"]');
      const row = demo.locator('[data-size="row"]').first();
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
  await page.goto(`${kitURL}/dev/kit`);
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

test('prototype strip, count, slot, and compact layout use the kit tokens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${kitURL}/dev/kit`);
  const stateSelect = page.getByLabel('State', { exact: true });
  for (const [state, token, soft] of [
    ['gf215', '--warn', '--warn-soft'],
    ['nobody', '--bad', '--bad-soft'],
    ['waits', '--ctl', null],
    ['building', '--info', null],
    ['idea', '--ctl', null],
    ['done', '--ok', null],
  ] as const) {
    await stateSelect.selectOption(state);
    const demo = page.locator(`[data-headline-state="${state}"]`);
    const styles = await demo.locator('.epic-headline-strip').evaluate((strip) => {
      const scope = strip.closest('.tl') as HTMLElement;
      const css = getComputedStyle(strip);
      const tokens = getComputedStyle(scope);
      return {
        leftWidth: css.borderLeftWidth,
        left: css.borderLeftColor,
        top: css.borderTopColor,
        background: css.backgroundColor,
        tokenValues: Object.fromEntries(
          ['--warn', '--warn-soft', '--bad', '--bad-soft', '--ctl', '--info', '--ok'].map(
            (name) => [name, tokens.getPropertyValue(name).trim()],
          ),
        ),
      };
    });
    const normalized = (color: string) => {
      const hex = /^#([0-9a-f]{6})$/i.exec(color);
      if (!hex) return color.replace(/\s/g, '').toLowerCase();
      return `rgb(${[0, 2, 4].map((at) => parseInt(hex[1]!.slice(at, at + 2), 16)).join(',')})`;
    };
    expect(styles.leftWidth, state).toBe('4px');
    expect(normalized(styles.left), state).toBe(normalized(styles.tokenValues[token]!));
    if (soft) {
      expect(normalized(styles.top), state).toBe(normalized(styles.tokenValues[token]!));
      expect(normalized(styles.background), state).toBe(normalized(styles.tokenValues[soft]!));
    }
    await expect(demo.locator('[data-size="tile"] .chip')).toHaveCount(0);
    await expect(demo.locator('[data-size="row"] .chip')).toHaveCount(0);
  }

  await stateSelect.selectOption('planq');
  const plan = page.locator('[data-headline-state="planq"]');
  await expect(plan.locator('.epic-headline-copy').getByText('Open first:')).toBeVisible();
  await expect(plan.locator('.epic-headline-actions').getByText('Open first:')).toHaveCount(0);

  await stateSelect.selectOption('many');
  const many = page.locator('[data-headline-state="many"]');
  const compactWidths = await many.locator('.epic-headline-demo-small').evaluate((grid) => {
    const tile = grid.querySelector('[data-size="tile"]') as HTMLElement;
    const rows = grid.querySelectorAll('[data-size="row"]');
    return {
      tile: tile.getBoundingClientRect().width,
      stacked: rows[0]!.getBoundingClientRect().width,
      inline: rows[1]!.getBoundingClientRect().width,
    };
  });
  expect(compactWidths.tile).toBeLessThanOrEqual(161);
  expect(compactWidths.inline).toBeGreaterThanOrEqual(compactWidths.stacked - 1);
  await many.getByRole('button', { name: '2 problems agents are handling' }).click();
  const widths = await many.locator('.epic-headline-count[data-open="true"]').evaluate((count) => ({
    count: count.getBoundingClientRect().width,
    parent: count.parentElement!.getBoundingClientRect().width,
  }));
  expect(widths.count).toBeGreaterThanOrEqual(widths.parent - 1);
  await expect(many.locator('.epic-headline-count-panel strong').first()).toHaveText(
    'Two branches change the same files.',
  );
});
