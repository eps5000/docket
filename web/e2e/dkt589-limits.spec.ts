import { join } from 'node:path';
import { test, expect, expectAxeClean, setTheme, unlock, useSeededContainer } from './fixtures';
useSeededContainer();

test('plan readings reach the Overview in both themes', async ({ page }) => {
  await unlock(page.context());
  await page.setViewportSize({ width: 1440, height: 900 });
  const settings = await page.request.put('/api/usage/settings', {
    data: { enabled: true, coordinator_folders: [] },
  });
  expect(settings.ok()).toBe(true);
  const read_at = new Date().toISOString();
  const resets_at = new Date(Date.now() + 3 * 86400000).toISOString();
  const upload = await page.request.post('/api/sync/usage', {
    data: {
      records: [],
      run: { ok: true, interval_ms: 300000 },
      plan_limits: [
        {
          client: 'codex',
          account: 'account 1',
          window_minutes: 10080,
          percent_used: 92,
          source: 'session_log',
          read_at,
          resets_at,
        },
      ],
    },
  });
  expect(upload.ok()).toBe(true);
  await page.goto('/');
  const card = page.locator('[data-card="token-use"]');
  await expect(card).toContainText('Codex, weekly limit');
  await expect(card).toContainText('92% used');
  await expect(card).toContainText(/resets .+ · read .+/);
  await expect(card).toContainText('Claude doesn’t report it here');
  await card.scrollIntoViewIfNeeded();
  const scans = await expectAxeClean(page, 'Usage limits', { include: '[data-card="token-use"]' });
  for (const scan of scans) expect(scan.violations).toBe(0);
  const out = process.env.DOCKET_E2E_SCREENSHOTS;
  if (out)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: join(out, `dkt589-${theme}.png`) });
    }
});
