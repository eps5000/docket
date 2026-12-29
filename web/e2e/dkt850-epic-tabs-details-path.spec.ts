import type { Page } from '@playwright/test';
import {
  askForm,
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  THEMES,
  useSeededContainer,
} from './fixtures/index';

useSeededContainer();
test.describe.configure({ timeout: 120_000 });

async function seedQuestions() {
  const agent = await connectAgent('codex');
  try {
    const claim = await agent.call('claim_lead', { id: 'RCP-1', agent_label: 'tabs' });
    expect(claim.isError, claim.text).toBe(false);
    for (const question of ['Which week should open first?', 'Who can edit the plan?']) {
      const result = await agent.call('ask_owner', {
        id: 'RCP-1',
        run_id: claim.structured.run_id,
        ...askForm(question),
        reach: 'epic',
      });
      expect(result.isError, result.text).toBe(false);
    }
  } finally {
    await agent.close();
  }
}

async function checkLayout(page: Page, label: string) {
  // The dialog makes the background inert. Measure the rendered tabs even then.
  const bounds = await page
    .locator('[role="tablist"][aria-label="Epic views"]')
    .evaluate((list) => {
      const strip = list.getBoundingClientRect();
      const tabs = [...list.querySelectorAll('[role="tab"]')].map((tab) => {
        const rect = tab.getBoundingClientRect();
        return {
          name: tab.textContent,
          inside:
            rect.left >= strip.left &&
            rect.right <= strip.right &&
            rect.top >= strip.top &&
            rect.bottom <= strip.bottom &&
            rect.width > 0,
        };
      });
      return {
        width: document.documentElement.scrollWidth,
        viewport: innerWidth,
        left: strip.left,
        right: strip.right,
        tabs,
      };
    });
  expect.soft(bounds.width, label).toBeLessThanOrEqual(bounds.viewport);
  expect.soft(bounds.left, label).toBeGreaterThanOrEqual(0);
  expect.soft(bounds.right, label).toBeLessThanOrEqual(bounds.viewport);
  expect
    .soft(
      bounds.tabs.filter((t) => !t.inside),
      label,
    )
    .toEqual([]);
}

for (const width of [375, 1440]) {
  test(`epic questions from Details and every epic tab at ${width}px`, async ({
    ownerPage: page,
  }) => {
    await resetSeededContainer();
    await seedQuestions();
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/items/RCP-1?tab=chat');
    const strip = page.getByRole('tablist', { name: 'Epic views' });
    const tabs = strip.getByRole('tab');
    const header = page.locator('.epic-headline-page');
    const answer = header
      .getByTestId('epic-owner-row')
      .filter({ hasText: 'questions for you' })
      .getByRole('button', { name: 'Answer' });
    const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
    await expect(tabs).toHaveCount(7);
    const count = await tabs.count();
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await strip.getByRole('tab', { name: 'Chat' }).press('Home');
      await page.keyboard.press('Enter');
      await expect(strip.getByRole('tab', { name: 'Details' })).toBeFocused();
      await expect(page.locator('[data-ticket="RCP-16"] [data-wait="queued"]')).toBeVisible();
      for (let i = 0; i < count; i++) {
        const tab = tabs.nth(i);
        await expect(tab).toBeFocused();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        const label = [width, theme, await tab.textContent()].join(' ');
        // Include top and bottom as well as the horizontal edges of the end tabs.
        const ring = await tab.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const strip = el.parentElement!.getBoundingClientRect();
          const style = getComputedStyle(el);
          const thickness = parseFloat(style.outlineWidth);
          const extent = thickness + parseFloat(style.outlineOffset);
          return {
            visible: el.matches(':focus-visible'),
            thickness,
            clearance:
              Math.min(
                rect.left - strip.left,
                strip.right - rect.right,
                rect.top - strip.top,
                strip.bottom - rect.bottom,
              ) - extent,
          };
        });
        expect.soft(ring.visible, label).toBe(true);
        expect.soft(ring.thickness, label).toBeGreaterThanOrEqual(2);
        expect.soft(ring.clearance, label).toBeGreaterThanOrEqual(0);
        await checkLayout(page, label + ' closed');
        if (i === 0) {
          const scans = await expectAxeClean(page, label, {
            include: '.itempage',
            themes: [theme],
          });
          expect.soft(scans[0]!.violations).toBe(0);
        }
        const more = header.getByRole('button', { name: 'Show all' });
        if (await more.isVisible()) await more.click();
        await answer.press('Enter');
        await expect(dialog).toBeVisible();
        await checkLayout(page, label + ' open');
        if (i === 0) {
          const scans = await expectAxeClean(page, label, { include: '.dlg', themes: [theme] });
          expect.soft(scans[0]!.violations).toBe(0);
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        if (i + 1 < count) await tab.press('ArrowRight');
      }
    }
  });
}
