import { join } from 'node:path';
import {
  test,
  expect,
  unlock,
  useSeededContainer,
  grantNotifications,
  recordNotifications,
  recordedNotifications,
  clickNotification,
  THEMES,
  setTheme,
  expectAxeClean,
} from './fixtures';
useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });

test('unexpected usage opens Overview without changing owner attention', async ({
  page,
  context,
}) => {
  await unlock(context);
  await grantNotifications(context);
  await recordNotifications(context);
  await context.addInitScript(() => localStorage.setItem('docket.notifications', 'on'));
  const at = '2026-12-20T05:30:00.000Z';
  const notice = {
    id: 'usage-1',
    check: 'usage',
    version: 1,
    kind: 'unexpected',
    state: 'outside',
    role: null,
    reason: 'more_work',
    subject: 'usage',
    started_at: at,
    last_seen_at: at,
    observed_at: at,
    ended_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
    useful: null,
    bug_id: null,
    numbers: { share: 18 },
  };
  let active = false;
  await page.route('**/api/notices?*', (route) =>
    route.fulfill({ json: { notices: active ? [notice] : [], next_cursor: null } }),
  );
  await page.route('**/api/notices/usage-1', (route) => route.fulfill({ json: { notice } }));
  await page.goto('/');
  const count = page.locator('[data-needs-you-count]');
  await expect(count).toBeVisible();
  await expect(page).toHaveTitle(/^\(\d+\) Docket$/);
  const before = [await page.title(), await count.innerText()] as const;
  active = true;
  await page.goto('/settings');
  await expect(
    page.getByText("Questions, review requests and unexpected usage that's still running."),
  ).toBeVisible();
  await expect.poll(() => recordedNotifications(page)).toHaveLength(1);
  await expect(page).toHaveTitle(before[0]);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const card = page.locator('[data-card="this-browser"]');
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeInViewport({ ratio: 1 });
    const results = await expectAxeClean(page, 'Settings', { themes: [theme] });
    expect(results[0]?.violations).toBe(0);
    await test.info().attach('settings-' + theme, {
      body: await page.screenshot({
        path: process.env.DOCKET_E2E_SCREENSHOTS
          ? join(process.env.DOCKET_E2E_SCREENSHOTS, 'dkt596-' + theme + '.png')
          : undefined,
      }),
      contentType: 'image/png',
    });
  }
  await clickNotification(page, 0);
  await expect(page.locator('[data-notice]')).toBeVisible();
  await expect(count).toHaveText(before[1]);
  await expect(page).toHaveTitle(before[0]);
  await page.reload();
  await expect(page.locator('[data-notice]')).toBeVisible();
  expect(await recordedNotifications(page)).toHaveLength(0);
});
