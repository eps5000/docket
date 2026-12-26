import { createHash } from 'node:crypto';
import type { NoticeRecord, NoticeEvidence } from '@docket/shared';
import { expect, test, useSeededContainer, expectAxeClean, THEMES, setTheme } from './fixtures';

useSeededContainer();
test('follow the investigator from Overview through the notice to the bug', async ({
  ownerPage: page,
  agent,
}, info) => {
  test.setTimeout(90000);
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Bug',
    title: 'Unexpected usage',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const bug = (created.structured.item as { id: string }).id;
  const now = '2026-12-12T20:00:00Z';
  const n: NoticeRecord = {
    id: 'sample',
    check: 'usage',
    version: 1,
    kind: 'unexpected',
    state: 'look',
    role: 'planner',
    subject: 'usage',
    reason: 'not_clear',
    started_at: now,
    observed_at: now,
    last_seen_at: now,
    ended_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
    useful: null,
    bug_id: bug,
    numbers: { share: 22, ticket: 17 },
    investigation_state: 'running',
    investigation: { status: 'running', answer: null, used: 200000, limit: 1000000 },
  };
  const series: NoticeEvidence['usage'] = Array.from({ length: 12 }, (_, i) => [
    Date.parse(now) - (11 - i) * 900000,
    20000 + i * 10000,
    30000,
  ]);
  const detail: NoticeEvidence = {
    usage: series,
    session: { series, steps: 11, tokens: 1400000, p99: 900000 },
    earlier: series,
  };
  let filter: string | null = null;
  await page.route('**/api/notices?*', (route) => {
    filter = new URL(route.request().url()).searchParams.get('bug_id');
    return route.fulfill({ json: { notices: [n], next_cursor: null } });
  });
  await page.route('**/api/notices/sample*', (route) =>
    route.fulfill({ json: { notice: { ...n, detail } } }),
  );
  async function capture(surface: string) {
    expect(page.viewportSize()).toEqual({ width: 1440, height: 900 });
    expect((await expectAxeClean(page, surface)).map((scan) => scan.violations)).toEqual([0, 0]);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const name = 'dkt603-' + surface + '-' + theme;
      const body = await page.screenshot({ path: info.outputPath(name + '.png') });
      console.log(name, createHash('sha256').update(body).digest('hex'));
      await info.attach(name, { body, contentType: 'image/png' });
    }
  }
  await page.goto('/');
  const line = page.locator('[data-notice="look"]');
  await expect(line).toContainText(
    'RCP-17 used 22% of everything in the last 3 hours. Its log doesn’t show why, so one agent is looking into it. It has used 0.2M of its 1M tokens.',
  );
  await capture('overview');
  n.investigation_state = 'done';
  n.investigation = { status: 'done', answer: 'not_clear', used: 400000, limit: 1000000 };
  await line.getByRole('link', { name: 'Details' }).press('Enter');
  const view = page.locator('.notice-detail');
  await expect(view).toContainText('Docket and one agent looked and couldn’t tell why.');
  await expect(view).toContainText('0.4M');
  await view.scrollIntoViewIfNeeded();
  await capture('detail');
  await view.getByRole('link', { name: bug }).press('Enter');
  await expect(page.getByText(/The cause still isn’t clear/)).toBeVisible();
  expect(filter).toBe(bug);
  await capture('bug');
  n.investigation.answer = 'more_steps';
  await page.reload();
  await expect(page.getByText(/The agent found the cause/)).toContainText('More steps');
  await page.goto('/notices?notice=sample');
  await expect(view).toContainText('More steps');
});
