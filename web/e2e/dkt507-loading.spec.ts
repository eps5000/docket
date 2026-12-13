/** DKT-507: the first Agent files read stays legible through a slow response and failure. */
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('Agent files loading and retry are visible and accessible in both themes', async ({
  page,
}) => {
  let releaseFirst!: () => void;
  const holdFirst = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let attempts = 0;
  await page.route('**/api/agent-files', async (route) => {
    attempts++;
    if (attempts === 1) {
      await holdFirst;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal', message: 'Read failed.' } }),
      });
    } else {
      await route.continue();
    }
  });

  try {
    await page.goto('/agent-files?project=all');
    const loading = page.getByRole('status', { name: 'Loading agent files' });
    await expect(loading).toBeVisible();
    await expectAxeClean(page, 'Agent files loading', { themes: ['light', 'dark'] });

    releaseFirst();
    const error = page.locator('.agent-files > .errstate');
    await expect(error).toContainText('Read failed.');
    await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expectAxeClean(page, 'Agent files error and retry', { themes: ['light', 'dark'] });

    await error.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('table', { name: 'Default agent files' })).toBeVisible();
    expect(attempts).toBe(2);
  } finally {
    releaseFirst();
  }
});
