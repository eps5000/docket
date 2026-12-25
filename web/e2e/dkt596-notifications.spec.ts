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

test('unexpected usage opens its history row without changing owner attention', async ({
  page,
  context,
}) => {
  await unlock(context);
  await grantNotifications(context);
  await recordNotifications(context);
  await context.addInitScript(() => localStorage.setItem('docket.notifications', 'on'));
  await page.clock.install();
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        if (String(url) === '/api/stream')
          window.addEventListener(
            'test-notice',
            (event) => {
              this.dispatchEvent(
                new MessageEvent('change', {
                  data: JSON.stringify({
                    type: (event as CustomEvent).detail,
                    seq: 123,
                    objects: [],
                    for_you: false,
                  }),
                }),
              );
            },
            { signal: this.controller.signal },
          );
      }
      private controller = new AbortController();
      override close() {
        this.controller.abort();
        super.close();
      }
    };
  });
  const at = '2026-12-20T05:30:00.000Z';
  const running = {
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
  let notice = { ...running, acknowledged_at: at as string | null };
  let active = false;
  let polls = 0;
  await page.route('**/api/notices?*', (route) => {
    if (active) polls++;
    return route.fulfill({ json: { notices: active ? [notice] : [], next_cursor: null } });
  });
  let reads = 0;
  await page.route('**/api/notices/usage-*', (route) => {
    reads++;
    return route.fulfill({ json: { notice } });
  });
  await page.goto('/');
  const count = page.locator('[data-needs-you-count]');
  await expect(count).toBeVisible();
  await expect(page).toHaveTitle(/^\(\d+\) Docket$/);
  const before = [await page.title(), await count.innerText()] as const;
  const badge = page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: /^Overview/ })
    .locator('.badge');
  await expect(badge).toBeVisible();
  const originalBadge = await badge.innerText();
  async function unchanged() {
    await expect(page).toHaveTitle(before[0]);
    await expect(badge).toHaveText(originalBadge);
    if (new URL(page.url()).pathname === '/') await expect(count).toHaveText(before[1]);
  }
  async function stream(type: string) {
    await page.evaluate(
      (value) => window.dispatchEvent(new CustomEvent('test-notice', { detail: value })),
      type,
    );
  }
  active = true;
  await page.goto('/settings');
  await expect(
    page.getByText("Questions, review requests and unexpected usage that's still running."),
  ).toBeVisible();
  // Another browser acknowledged it before this browser's first poll.
  await expect.poll(() => polls).toBeGreaterThan(0);
  await unchanged();
  expect(await recordedNotifications(page)).toHaveLength(0);
  // The server clears acknowledgement on a renewed ask.
  notice = { ...running, version: 2 };
  await page.clock.fastForward(60000);
  await expect.poll(() => recordedNotifications(page)).toHaveLength(1);
  await unchanged();
  const firstPolls = polls;
  await page.clock.fastForward(60000);
  await expect.poll(() => polls).toBeGreaterThan(firstPolls);
  await unchanged();
  expect(await recordedNotifications(page)).toHaveLength(1);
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
  await unchanged();
  await clickNotification(page, 0);
  await expect(page).toHaveURL(/\/notices\?notice=usage-1$/);
  await expect(page.locator('[data-notice="usage-1"] button[aria-expanded="true"]')).toBeVisible();
  await unchanged();
  await page.getByRole('link', { name: '← Overview' }).click();
  await expect(page.locator('[data-notice]')).toBeVisible();
  await unchanged();
  await page.reload();
  await expect(page.locator('[data-notice]')).toBeVisible();
  await unchanged();
  expect(await recordedNotifications(page)).toHaveLength(0);
  // This time the acknowledgement and renewed ask both happened between
  // reads. This browser sees only the server's cleared current record.
  notice = { ...running, id: 'usage-2', version: 2 };
  const previous = reads;
  await stream('notice.raised');
  await expect.poll(() => recordedNotifications(page)).toHaveLength(1);
  expect(reads).toBeGreaterThan(previous);
  await unchanged();
  notice = { ...notice, version: 3, numbers: { share: 35 } };
  await stream('notice.updated');
  await expect(page.locator('[data-notice]')).toContainText('35%');
  await unchanged();
  expect(await recordedNotifications(page)).toHaveLength(1);

  notice = { ...notice, acknowledged_at: at };
  await stream('notice.updated');
  await expect(page.locator('[data-notice]')).toHaveCount(0);
  await unchanged();
  expect(await recordedNotifications(page)).toHaveLength(1);
  notice = { ...notice, acknowledged_at: null };
  await stream('notice.updated');
  await expect(page.locator('[data-notice]')).toBeVisible();
  await unchanged();
  expect(await recordedNotifications(page)).toHaveLength(1);
});
