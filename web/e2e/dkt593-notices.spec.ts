import { execFileSync } from 'node:child_process';
import { assertDisposable, CONTAINER } from './fixtures/container';
import { createHash, randomUUID } from 'node:crypto';
import {
  expect,
  test,
  expectAxeClean,
  needsYouTitle,
  setTheme,
  THEMES,
  useSeededContainer,
} from './fixtures';
import type { NoticeRecord, NoticeEvidence } from '@docket/shared';

useSeededContainer();
test('Notice history, evidence tables, keyboard and revised feedback', async ({
  ownerPage: page,
}, info) => {
  test.setTimeout(90000);
  const at = Date.parse('2026-12-12T20:00:00Z');
  const date = (h: number) => new Date(at + h * 3600000).toISOString();
  const busy: NoticeRecord = {
    id: 'busy',
    check: 'usage',
    version: 1,
    kind: 'expected',
    state: 'busy',
    role: null,
    subject: 'usage',
    reason: 'more_work',
    started_at: date(-5.25),
    observed_at: date(0),
    last_seen_at: date(0),
    ended_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
    useful: null,
    bug_id: null,
    numbers: { tickets: 16, usual_tickets: 6, amount: 3 },
  };
  const one: NoticeRecord = {
    ...busy,
    id: 'one',
    state: 'bug',
    kind: 'unexpected',
    role: 'coordinator',
    reason: 'very_long_conversation',
    numbers: { share: 18, context_tokens: 900000 },
    bug_id: 'RCP-17',
    started_at: date(-12),
    last_seen_at: date(-3),
    observed_at: date(-3),
    ended_at: date(-3),
    acknowledged_at: date(-2),
    acknowledged_by: 'owner',
  };
  const gap: NoticeRecord = {
    ...busy,
    id: 'gap-1',
    state: 'miss',
    kind: 'missing',
    reason: 'not_clear',
    numbers: undefined,
    started_at: date(-32),
    last_seen_at: date(-25),
    observed_at: date(-25),
    ended_at: date(-25),
  };
  const usage: NoticeEvidence['usage'] = Array.from({ length: 22 }, (_, i) => [
    at + (i - 21) * 900000,
    i === 8 || i === 9 ? null : Math.round(8000000 * i * (3 + Math.sin(i / 2))),
    350000000,
  ]);
  const previous: NoticeEvidence['usage'] = usage.map(([t, v, b]) => [t - 3 * 3600000, v, b]);
  const details: Record<string, NoticeEvidence> = {
    busy: {
      at,
      usage,
      current: [16, 41, 113, 186000],
      typical: [6, 12, 118, 168000],
      marks: [at],
      leaders: [
        ['coordinator', 106000000, 12],
        ['RCP-17', 85000000, 10],
      ],
      limits: [
        {
          provider: 'codex',
          account: 1,
          minutes: 10080,
          series: usage.map(([t, v], i) => [t, v === null ? null : 18 + i, null]),
          rise: 9,
          busy: 3,
          reset: at + 86400000,
          full: null,
        },
      ],
    },
    one: {
      usage: previous,
      earlier: previous.slice(0, 7),
      session: {
        series: previous.map(([t, v], i) => [t, v === null ? null : 523000 + i * 20000, 168000]),
        tokens: 188000000,
        steps: 221,
        p99: 120000000,
        checks: [
          [900000, true],
          [26, false],
          [20000, false],
          [6, false],
          [1, false],
        ],
      },
    },
  };
  const rows = [busy, one, gap];
  await page.route('**/api/notices?*', (route) =>
    route.fulfill({ json: { notices: rows, next_cursor: null } }),
  );
  await page.route('**/api/notices/*', (route) => {
    const url = new URL(route.request().url());
    const id = url.pathname.split('/').at(-1)!;
    const notice = rows.find((n) => n.id === id);
    return route.fulfill({
      json: {
        notice: {
          ...notice,
          detail: url.searchParams.get('detail') === 'history' ? details[id] : undefined,
        },
      },
    });
  });
  await page.goto('/');

  await page.getByRole('link', { name: 'Delivery report' }).click();
  await page.getByRole('link', { name: 'Notices', exact: true }).press('Enter');
  await expect(page.locator('[data-notice]')).toHaveCount(3);
  await expect(page.getByText('Cleared by itself')).toBeVisible();
  await expect(page.getByText(/Acknowledged: you/)).toBeVisible();
  await expect(page.getByText('lasted 9 hours')).toBeVisible();
  await page.getByRole('link', { name: '← Overview' }).press('Enter');
  await expect(page.locator('.ov-health').getByRole('link', { name: 'Notices' })).toHaveAttribute(
    'href',
    '/notices',
  );
  await page.locator('[data-notice="busy"]').getByRole('link', { name: 'Details' }).press('Enter');
  await expect(page).toHaveURL(/notices\?notice=busy$/);
  for (const { id } of rows) {
    const row = page.locator('[data-notice="' + id + '"]');
    const toggle = row.locator('button[aria-expanded]');
    if (id !== 'busy') await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(row.locator('.notice-detail')).toBeVisible();
    if (id === 'gap-1') {
      await expect(row.getByText(/Tokens used.*Unavailable/)).toBeVisible();
      await expect(row.getByRole('group')).toHaveCount(0);
    } else {
      await expect(row.getByRole('img')).toHaveCount(2);
      const summaries = row.locator('summary');
      for (const summary of await summaries.all()) {
        await summary.press('Enter');
        await expect(summary.locator('..').getByRole('table')).toBeVisible();
        await summary.press('Enter');
      }
    }
    await toggle.focus();
    await toggle.scrollIntoViewIfNeeded();
    expect((await expectAxeClean(page, id)).map((scan) => scan.violations)).toEqual([0, 0]);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      expect(
        await row.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBe(true);
      const name = 'dkt593-' + id + '-' + theme;
      const body = await page.screenshot({ path: info.outputPath(name + '.png') });
      console.log(name, createHash('sha256').update(body).digest('hex'));
      await info.attach(name, { body, contentType: 'image/png' });
    }
  }
});

test('a competing owner answer causes a real conflict and refresh before a revised answer', async ({
  ownerPage: page,
}) => {
  assertDisposable();
  execFileSync('docker', [
    'exec',
    CONTAINER,
    'node',
    '-e',
    `
const db=new (require('/app/server/node_modules/better-sqlite3'))('/data/docket.db');
const now=new Date().toISOString();
db.prepare("INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES('usage_source',?,?,?)").run(JSON.stringify({enabled:true}),now,now);
db.prepare("INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,ended_at,reason_code,created_at,updated_at) VALUES('feedback','usage','expected','usage',?,?,?,'more_work',?,?)").run(now,now,now,now,now);
db.close();`,
  ]);
  await page.goto('/notices?notice=feedback');
  const row = page.locator('[data-notice="feedback"]');
  const useful = row.getByRole('button', { name: 'Useful', exact: true });
  await expect(useful).toBeVisible();
  const title = await needsYouTitle(page);
  const path = '**/api/notices/feedback/useful';
  await page.route(
    path,
    async (route) => {
      const body = route.request().postDataJSON();
      expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
      const other = await route.fetch({
        postData: { ...body, useful: false, idempotency_key: randomUUID() },
      });
      expect(other.status()).toBe(200);
      await route.continue();
    },
    { times: 1 },
  );
  const conflict = page.waitForResponse(
    (r) => r.url().endsWith('/feedback/useful') && r.status() === 409,
  );
  await useful.press('Enter');
  await conflict;
  await expect(row.getByRole('alert')).toContainText('conflict');
  await expect(row.getByRole('button', { name: 'Not useful', pressed: true })).toBeVisible();
  for (const name of ['Useful', 'Not useful']) {
    await row.getByRole('button', { name, exact: true }).press('Enter');
    await expect(row.getByRole('button', { name, exact: true, pressed: true })).toBeVisible();
    await page.reload();
    await expect(row.getByRole('button', { name, exact: true, pressed: true })).toBeVisible();
    await expect(page).toHaveTitle(title);
  }
});
