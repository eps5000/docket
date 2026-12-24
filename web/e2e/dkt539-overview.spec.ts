import { join } from 'node:path';
import {
  THEMES,
  setTheme,
  expect,
  expectAxeClean,
  test,
  unlock,
  useSeededContainer,
} from './fixtures';
useSeededContainer();
test.use({ timezoneId: 'UTC', viewport: { width: 1440, height: 900 } });
test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
  });
});
const cases = {
  busy: 'Busier than usual. Agents used about 3 times the typical amount in the last 3 hours, because 16 tickets are being worked on instead of about 6. Nothing looks wrong.',
  grew: 'Still getting busier. Agents used about 5 times the typical amount in the last 3 hours, because more sessions are working. Nothing looks wrong. You acknowledged this at 8:20 pm, when it was about 3 times.',
  look: 'One session is using far more than usual. The coordinator used 17% of everything in the last 3 hours. Docket is reading its log to find out why.',
  bug: 'One session is using far more than usual. The coordinator used 17% of everything in the last 3 hours, because each step re-reads a conversation of about 850,000 tokens. Docket filed RCP-9540 for you to triage.',
  both: 'One session is using far more than usual. The coordinator used 17% of everything in the last 3 hours, because each step re-reads a conversation of about 850,000 tokens. Docket filed RCP-9540 for you to triage. It’s also busy: about 4 times the typical amount, with 25 tickets being worked on instead of about 6.',
  again:
    'It happened again. The coordinator is re-reading a very long conversation on every step, for the second time this week. Docket added it to RCP-9540, which is still in the Inbox.',
  agent:
    'One session is using far more than usual. RCP-486 used 22% of everything in the last 3 hours. Its log doesn’t show why, so one agent is looking into it. It has used 0.2M of its 1M tokens.',
  unclear:
    'One session is using far more than usual. RCP-486 used 22% of everything in the last 3 hours. Docket and one agent looked and couldn’t tell why. What they found is on RCP-9540 for you to triage.',
  miss: 'Usage isn’t known since 5:30 am. Docket isn’t getting usage from this PC. It fills in the gap when the reader is back.',
  outside:
    'One session outside your tickets is using far more than usual. It used 18% of everything in the last 3 hours. Docket only counts sessions it can’t place, so it doesn’t look inside them or file a bug.',
  limit:
    'The weekly Codex limit is going faster than the work explains. It rose 13 points in 3 hours; 3 is typical. Docket counted no extra work, so something it can’t see may be using the limit.',
};
const read = '2026-12-20T05:30:00.000Z';
function fixture(state: keyof typeof cases) {
  return {
    id: state === 'miss' ? 'gap-1' : 'usage-1',
    check: 'usage',
    version: 7,
    kind:
      state === 'miss' ? 'missing' : ['busy', 'grew'].includes(state) ? 'expected' : 'unexpected',
    state,
    role: 'coordinator',
    reason: 'more_work',
    subject: 'usage:coordinator',
    started_at: read,
    last_seen_at: read,
    observed_at: read,
    ended_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
    useful: null,
    bug_id: ['bug', 'both', 'again', 'unclear'].includes(state) ? 'RCP-9540' : null,
    numbers: {
      pending: state === 'look' ? 1 : 0,
      amount: state === 'both' ? 4 : state === 'grew' ? 5 : 3,
      tickets: state === 'both' ? 25 : 16,
      usual_tickets: 6,
      share: state === 'outside' ? 18 : ['agent', 'unclear'].includes(state) ? 22 : 17,
      context_tokens: 850000,
      prior_at: '2026-12-19T20:20:00.000Z',
      prior_amount: 3,
      ticket: 486,
      agent_used: 200000,
      agent_limit: 1000000,
      provider: 'codex',
      window_minutes: 10080,
      rise: 13,
      usual: 3,
    },
  };
}
const health = (state: string) => ({
  state,
  checked_at: new Date(Date.now() - 120000).toISOString(),
  seen: 31,
  provider: 'claude-code',
  attempted_at: read,
});
for (const state of Object.keys(cases) as (keyof typeof cases)[]) {
  test('Overview ' + state, async ({ page }) => {
    await page.route('**/api/notices?*', (route) =>
      route.fulfill({
        json: {
          notices: [fixture(state)],
          next_cursor: null,
          health: health(state === 'miss' ? 'miss' : 'ok'),
        },
      }),
    );
    await page.goto('/');
    await expect(page.locator('[data-notice] p')).toContainText(cases[state], { timeout: 4000 });
    if (state === 'miss') {
      await expect(page.locator('.ov-health')).toContainText('Usage last read 5:30 am');
      await expect(page.locator('[data-notice] button')).toHaveText(['How to fix it']);
    }
  });
}
for (const [state, words] of Object.entries({
  ok: 'Usage checked 2 min ago',
  learn: 'Learning your usual usage: 31 of 48 working hours seen',
  off: 'Usage isn’t tracked. Turn it on in Settings',
  part: 'Usage checked 2 min ago. Claude’s plan limit isn’t available',
  unknown: 'Usage check unavailable · 5:30 am',
})) {
  test('Health ' + state, async ({ page }) => {
    await page.route('**/api/notices?*', (route) =>
      route.fulfill({ json: { notices: [], next_cursor: null, health: health(state) } }),
    );
    await page.goto('/');
    await expect(page.locator('.ov-health')).toContainText(words);
    await expect(page.locator('[data-notice]')).toHaveCount(0);
  });
}
for (const mode of ['failed', 'absent', 'no attempt'] as const) {
  test('Health list attempt time when ' + mode, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-20T06:42:00Z'));
    await page.route('**/api/notices?*', async (route) => {
      // Distinguish the start of the request from its completion.
      await page.clock.setFixedTime(new Date('2026-12-20T06:43:00Z'));
      if (mode === 'failed')
        return route.fulfill({
          status: 400,
          json: { error: { code: 'validation', message: 'Unavailable' } },
        });
      return route.fulfill({
        json: {
          notices: [],
          next_cursor: null,
          health:
            mode === 'absent'
              ? undefined
              : { state: 'unknown', checked_at: null, attempted_at: null },
        },
      });
    });
    await page.goto('/');
    await expect(
      page.locator('.ov-health .ov-hl span').filter({ hasText: 'Usage check unavailable' }),
    ).toHaveText('Usage check unavailable · 6:42 am');
  });
}
test('Health survives a remount while the notice list is in flight', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-20T06:42:00Z'));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route('**/api/notices?*', async (route) => {
    requests++;
    await held;
    await route.fulfill({
      status: 400,
      json: { error: { code: 'validation', message: 'Unavailable' } },
    });
  });
  await page.goto('/');
  await expect.poll(() => requests).toBe(1);
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await nav.getByRole('link', { name: 'Roadmap', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-20T06:43:00Z'));
  await nav.getByRole('link', { name: /^Overview/ }).click();
  await expect(page.locator('.ov-health')).toBeVisible();
  release();
  await expect(page.locator('.ov-health')).toContainText('Usage check unavailable · 6:42 am');
  expect(requests).toBe(1);
});
test('acknowledge and undo leave owner attention alone', async ({ page }) => {
  let version = 7;
  await page.route('**/api/notices**', async (route) => {
    const notice = () => ({
      ...fixture('both'),
      version,
      acknowledged_at: version === 8 ? read : null,
    });
    if (route.request().method() === 'GET')
      return route.fulfill({
        json: {
          notices: [fixture('miss'), notice()],
          health: health(version === 8 ? 'run' : 'miss'),
          next_cursor: null,
        },
      });
    expect(route.request().url()).toContain('/usage-1/' + (version === 7 ? 'acknowledge' : 'undo'));
    expect(route.request().postDataJSON()).toMatchObject({ expected_version: version++ });
    return route.fulfill({ json: { notice: notice(), mutation_id: 'm' + version } });
  });
  await page.goto('/');
  const lines = page.locator('[data-notice]');
  await expect(lines.first()).toContainText(cases.both);
  await expect(lines).toHaveCount(2);
  const stats = page.locator('[data-stat]');
  await expect(stats).toHaveCount(4);
  for (const element of [
    ...(await stats.all()),
    lines.first(),
    page.locator('#needs-you [data-row]').first(),
  ])
    await expect(element).toBeInViewport({ ratio: 1 });
  const attention = async () => [
    await page.title(),
    await page.locator('[data-needs-you-count]').innerText(),
    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: /^Overview/ })
      .innerText(),
  ];
  const before = await attention();
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await test.info().attach('overview-' + theme, {
      body: await page.screenshot({
        path: process.env.DOCKET_E2E_SCREENSHOTS
          ? join(process.env.DOCKET_E2E_SCREENSHOTS, 'dkt592-' + theme + '.png')
          : undefined,
      }),
      contentType: 'image/png',
    });
  }
  await expectAxeClean(page, 'Overview notices');
  const ack = lines.first().getByRole('button', { name: 'Acknowledge' });
  await ack.focus();
  await page.keyboard.press('Enter');
  await expect(lines).toHaveCount(1);
  await expect(page.locator('.ov-health')).toContainText('One notice is still running');
  await expect(page.getByText('Notice acknowledged.', { exact: false })).toBeVisible();
  expect(await attention()).toEqual(before);
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect(lines.first()).toContainText(cases.both);
  expect(await attention()).toEqual(before);
});
