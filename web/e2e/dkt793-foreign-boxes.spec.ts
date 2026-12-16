/**
 * DKT-793: Workers names the boxes of another Docket instance, at 1440x900, in both themes, with
 * axe and screenshots. No route can make another instance's box row (DKT-750 refuses its names), so
 * `other_boxes` is added to the real `/api/workers` answer here, beside three boxes left behind
 * (DKT-701's worst case); the rows themselves are the contract test's (dkt793-foreign-boxes).
 * Fake provider only: no box exists anywhere.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { RouteResult } from '@docket/shared';
import {
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  THEMES,
  useSeededContainer,
} from './fixtures';
import { passNonSuccess } from './fixtures/route-response';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
test.afterAll(() => resetSeededContainer());

const KEY = 'RCP';
type Workers = RouteResult<'workers.list'>;
type Json = { version: number; settings: Json };
const out = process.env.DOCKET_E2E_SCREENSHOTS;
const HOUR = 3_600_000;
const since = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

/** Three boxes this Docket left behind, as DKT-701's spec makes them, one holding work. */
const left = (n: number, fields: object = {}) => ({
  dispatch_id: `dp_LEFT${n}`,
  item_id: `RCP-${90 + n}`,
  title: ['Print a menu', 'Scale a recipe', 'Share a list'][n]!,
  project: KEY,
  epic: 'RCP-1',
  state: 'ended' as const,
  since: since(1),
  work: `branch agent/rcp-${90 + n}`,
  box_name: `docket-k3q7m2xa-0${n}kcv2x9p4t7gq0m5n8r3s6w1y`,
  provider: 'namespace',
  provider_name: 'Namespace',
  hourly_price_usd: 0.25,
  finding: null,
  notice: null,
  ...fields,
});
/** Boxes another Docket named: ended, parked, and one named before instances. */
const other = (n: number, fields: object = {}) => ({
  dispatch_id: `dp_OTHER${n}`,
  item_id: `RCP-${95 + n}`,
  title: ['Old import', 'Old sync', 'Older test box'][n]!,
  project: KEY,
  state: 'ended' as const,
  since: since(30),
  box_name: `docket-zzzzzzzz-0${n}kcv2x9p4t7gq0m5n8r3s6w1y`,
  instance: 'zzzzzzzz',
  provider: 'namespace',
  provider_name: 'Namespace',
  hourly_price_usd: 0.25,
  ...fields,
});
const LEFT = [left(0), left(1, { finding: 'work_not_on_origin' }), left(2, { state: 'parked' })];
const OTHER = [
  other(0),
  other(1, { state: 'parked', since: since(2) }),
  other(2, { box_name: 'docket-dp--x', instance: null }),
];

const section = (page: Page) => page.getByRole('region', { name: 'Workers', exact: true });
const group = (page: Page) => section(page).locator('[data-other-boxes]');
async function toggle(
  page: Page,
  which: 'cloud boxes left behind' | 'cloud boxes of another Docket',
) {
  await section(page)
    .getByRole('button', { name: `Show the ${which}` })
    .click();
  await expect(section(page).getByRole('button', { name: `Hide the ${which}` })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
}

/** An owner's write from the open page. */
async function owner(page: Page, method: string, path: string, body: object) {
  const answer = await page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(path, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-docket-csrf': /docket_csrf[^=]*=([^;]+)/.exec(document.cookie)![1]!,
        },
        body,
      });
      return { status: response.status, text: await response.text() };
    },
    [method, path, JSON.stringify({ idempotency_key: randomUUID(), ...body })] as const,
  );
  expect(answer.status, `${path}: ${answer.text}`).toBe(200);
}

/** No sideways scroll, Workers within the first 1440x900 screen, axe clean in both themes. */
async function check(page: Page, name: string, fit: boolean) {
  await page.evaluate(() => scrollTo(0, 0));
  if (fit) {
    const box = (await section(page).boundingBox())!;
    expect(box.y + box.height, `${name}: Workers ends within 900px`).toBeLessThanOrEqual(900);
  }
  const sideways = await page.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - innerWidth),
  );
  expect(sideways, name).toBe(0);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    if (out)
      await page.screenshot({
        path: join(out, `dkt793-${name.replaceAll(' ', '-')}-${theme}.png`),
      });
    await expectAxeClean(page, `DKT-793 ${name}, ${theme}`);
  }
  await setTheme(page, 'light');
}

test('Workers names the boxes of another Docket, closed and open, within 1440x900', async ({
  ownerPage: page,
}) => {
  test.setTimeout(300_000);
  await page.context().addInitScript((key) => sessionStorage.setItem('docket.scope', key), KEY);
  await page.route(
    (url) => url.pathname === '/api/workers',
    async (route) => {
      const response = await route.fetch();
      if (await passNonSuccess(route, response)) return;
      const body = (await response.json()) as Workers;
      await route.fulfill({ response, json: { ...body, left_boxes: LEFT, other_boxes: OTHER } });
    },
  );
  await page.goto('/agents');
  // Docket starts RCP's workers, on a box provider: the section's fullest state.
  const path = `/api/projects/${KEY}/worker-settings`;
  const { settings } = (await (await page.request.get(path)).json()) as Json;
  await owner(page, 'PUT', path, {
    ...settings,
    project_key: undefined,
    version: undefined,
    started_by: 'docket',
    role_agents: { implementer: 'codex' },
    expected_version: settings.version,
  });
  await owner(page, 'POST', '/api/worker-machines', {
    project_key: KEY,
    name: 'Namespace',
    kind: 'box',
    config: { provider: 'namespace', create: ['f'], reach: ['f'], list: ['f'], delete: ['f'] },
    slots: 4,
    sort: 0,
    hourly_price_usd: 0.25,
    weekly_cap_usd: 20,
  });
  await page.goto('/agents');
  await expect(section(page).locator('[data-workers="running"]')).toBeVisible();

  await test.step('closed: one row says how many, their cost, and what Docket cannot do', async () => {
    await expect(group(page).locator('.wk-left-sum')).toHaveText(
      "Cloud boxes of another Docket: 3. They may still cost money, $0.75 an hour. This Docket can't check or delete them.",
    );
    await expect(group(page).getByRole('list')).toBeHidden();
    await check(page, 'closed', true);
  });

  await test.step('open: what they are, what to do, and no This box is gone', async () => {
    await toggle(page, 'cloud boxes of another Docket');
    const list = group(page).getByRole('list', { name: 'Cloud boxes of another Docket' });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect(group(page)).toContainText(
      'copy secrets/instance-id from the old volume or its backup into this one',
    );
    await expect(list.getByRole('listitem').nth(1)).toContainText(
      'it may still be in use by the other Docket',
    );
    await expect(group(page).getByRole('button', { name: /This box is gone/ })).toHaveCount(0);
    await check(page, 'open', false);
  });

  await test.step('both lists open', async () => {
    await toggle(page, 'cloud boxes left behind');
    await check(page, 'both open', false);
  });
});
