/** DKT-182: the label map gets the same server reading and accessible evidence as other maps. */
import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();
test.use({ hasTouch: true });

test('label-page map shows two activity lines and Details in light and dark', async ({ page }) => {
  await unlock(page.context());
  await page.goto('/labels/RCP/ui-refresh');
  const map = page.locator('[data-progress-map]');
  const queued = map.locator('.pm-node[data-pid="RCP-23"]');
  const waiting = map.locator('.pm-node[data-pid="RCP-12"]');

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(queued.locator('[data-activity-line]')).toHaveCount(2);
    await expect(queued.locator('[data-activity-line="1"]')).toHaveText('Queued · after RCP-12');
    await expect(queued.locator('[data-activity-line="2"]')).toContainText('RCP-12 next');
    await expect(waiting.locator('[data-activity-line="1"]')).toHaveText('Waiting on owner review');
    await expect(queued.locator('.wa-dot')).toHaveCount(0);
    await expect(waiting.locator('.wa-dot')).toHaveCount(0);
    await expect(queued.locator('.pm-status')).not.toContainText('reported');

    const details = map.getByRole('button', { name: 'Details: evidence for RCP-23' });
    await details.focus();
    await page.keyboard.press('Enter');
    await expect(details).toHaveAttribute('aria-expanded', 'true');
    await expect(map.getByRole('region', { name: 'Activity evidence for RCP-23' })).toContainText(
      'Starts after RCP-12',
    );
    if (process.env.DOCKET_E2E_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.DOCKET_E2E_SCREENSHOTS, `dkt182-label-map-${theme}.png`),
        fullPage: true,
      });
    }
    await expectAxeClean(page, `label map ${theme}`, { include: '[data-progress-map]' });
    await page.keyboard.press('Escape');
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await expect(details).toBeFocused();
    await details.tap();
    await expect(details).toHaveAttribute('aria-expanded', 'true');
    await details.tap();
    await expect(details).toHaveAttribute('aria-expanded', 'false');
  }
});
