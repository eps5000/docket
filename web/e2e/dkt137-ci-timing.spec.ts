/** DKT-137: exact CI facts use the existing two-line reading on every surface. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { CardActivity, CardGithub, GithubWorkflowRun } from '@docket/shared';
import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();
const out = process.env.DOCKET_E2E_SCREENSHOTS;
const seen = new Date().toISOString();
const started = new Date(Date.now() - 12 * 60_000).toISOString();
const jobsSeen = new Date(Date.now() - 3 * 60_000).toISOString();
const run: GithubWorkflowRun = {
  phase: 'pr_head',
  run_id: 9001,
  attempt: 2,
  head_sha: 'a'.repeat(40),
  status: 'pending',
  observed_at: seen,
  started_at: started,
  jobs: {
    total: 12,
    completed: 3,
    running: 2,
    partial: false,
    names: ['build', 'browser'],
    observed_at: jobsSeen,
  },
};
const cases = [
  ['RCP-17', 'PR CI pending · 3/12 jobs', run, false],
  ['RCP-15', 'Exact CI run unknown', null, false],
  ['RCP-19', 'CI out of date', run, true],
  ['RCP-18', 'PR CI pending · jobs unavailable', { ...run, run_id: 9002, jobs: undefined }, false],
] as const;
const ci = (id: string) => {
  const current = cases.find(([key]) => key === id);
  if (!current) return null;
  const [, phrase, exact, stale] = current;
  const github: CardGithub = {
    item_id: id,
    repo: 'acme/web',
    number: 77,
    state: 'open',
    checks_status: 'pending',
    stale,
    workflow_runs: exact ? [exact] : [],
  };
  const activity: CardActivity = {
    kind: 'waiting',
    live: false,
    line1: {
      text: phrase,
      ...(phrase.startsWith('PR CI ') ? { segments: phrase.split(' · ') } : {}),
      ...(exact && !stale ? { age: started } : {}),
    },
    line2: [
      { text: stale ? 'GitHub out of date' : 'GitHub', age: seen },
      ...(exact?.jobs && !stale ? [{ text: 'jobs checked', age: jobsSeen }] : []),
      { text: 'check-in', clock: new Date(Date.now() + 8 * 60_000).toISOString() },
    ],
    details: [
      { label: 'Status', text: 'In progress · waiting' },
      stale
        ? { label: 'PR checks', text: 'CI details unavailable: the GitHub source is out of date' }
        : exact
          ? {
              label: 'Exact CI',
              text: `acme/web PR #77, run ${exact.run_id}, attempt ${exact.attempt}, pending`,
              at: seen,
              url: `https://github.com/acme/web/actions/runs/${exact.run_id}/attempts/${exact.attempt}`,
            }
          : { label: 'Exact CI', text: 'Run unknown after head change' },
      ...(!stale
        ? [
            {
              label: 'CI jobs',
              text: exact?.jobs
                ? '3/12 completed, 2 running; running: build, browser'
                : 'Job details unavailable',
              at: exact?.jobs?.observed_at ?? seen,
            },
          ]
        : []),
    ],
  };
  return { github, activity };
};

async function fixture(page: Page) {
  await page.route(/\/api\/(work(?:\?|$)|items\/RCP-(?:1|17)(?:\?|$))/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/work') {
      for (const item of data.items) {
        const current = ci(item.id);
        if (current) Object.assign(item, current);
      }
    } else if (path === '/api/items/RCP-1') {
      for (const item of data.children) {
        const current = ci(item.id);
        if (current) item.activity = current.activity;
      }
    } else if (path === '/api/items/RCP-17') {
      data.card_activity = ci('RCP-17')!.activity;
    }
    await route.fulfill({ response, json: data });
  });
}

test('exact CI states agree on Work, Map and detail in light and dark', async ({ page, agent }) => {
  await unlock(page.context());
  const claim = await agent.call('claim_lead', { id: 'RCP-17', agent_label: 'e2e-dkt137' });
  expect(claim.isError, claim.text).toBe(false);
  await page.context().addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
  });
  await fixture(page);
  await page.goto('/work?layout=list');
  for (const [id, phrase, exact, stale] of cases) {
    const card = page.locator(`[data-layout="list"] tr.clickrow:has(a.mono:text-is("${id}"))`);
    await expect(card.locator('[data-activity-line="1"]')).toContainText(phrase);
    await expect(card.locator('[data-activity-line]')).toHaveCount(2);
    await expect(card.locator('.wa-dot')).toHaveCount(0);
    if (exact && !stale) {
      await expect(card.getByRole('link', { name: /PR run/ })).toHaveAttribute(
        'href',
        `https://github.com/acme/web/actions/runs/${exact.run_id}/attempts/${exact.attempt}`,
      );
    } else {
      await expect(card.locator('[data-ci-phase="pr_head"]')).toContainText(
        stale ? 'Out of date' : 'Unknown',
      );
    }
  }
  await expect(
    page.locator(
      '[data-layout="list"] tr.clickrow:has(a.mono:text-is("RCP-17")) [data-ci-phase="pr_head"]',
    ),
  ).toContainText(`jobs checked ${jobsSeen} · last observed ${seen}`);
  const staleCard = page.locator('[data-layout="list"] tr.clickrow:has(a.mono:text-is("RCP-19"))');
  await staleCard.getByRole('button', { name: 'Details: evidence for RCP-19' }).click();
  await expect(
    staleCard.getByRole('region', { name: 'Activity evidence for RCP-19' }),
  ).toContainText('CI details unavailable');
  await expect(
    staleCard.getByRole('region', { name: 'Activity evidence for RCP-19' }).getByRole('link'),
  ).toHaveCount(0);
  await staleCard.getByRole('button', { name: 'Details: evidence for RCP-19' }).click();
  await expectAxeClean(page, 'CI states on Work', { include: '[data-layout="list"]' });
  if (out) {
    mkdirSync(out, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: join(out, `dkt137-ci-states-${theme}.png`), fullPage: true });
    }
  }

  await page.goto('/items/RCP-1?tab=map');
  const map = page.locator('.pm-node[data-pid="RCP-17"]');
  await expect(map.locator('[data-activity-line="1"]')).toContainText('PR CI pending · 3/12 jobs');
  await expect(map.locator('[data-activity-line]')).toHaveCount(2);
  const geometry = await map.locator('[data-activity-line="1"]').evaluate((el) => {
    const box = el.getBoundingClientRect();
    const first = el.querySelector('.wa-seg')!.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 15;
    return { oneRow: box.height <= lineHeight * 1.5, firstWhole: first.right <= box.right + 1 };
  });
  expect(geometry).toEqual({ oneRow: true, firstWhole: true });
  await page.getByRole('button', { name: 'Details: evidence for RCP-17' }).click();
  const panel = page.getByRole('region', { name: 'Activity evidence for RCP-17' });
  await expect(panel.getByRole('link', { name: /run 9001, attempt 2/ })).toHaveAttribute(
    'href',
    'https://github.com/acme/web/actions/runs/9001/attempts/2',
  );
  await expect(panel).toContainText('running: build, browser');

  await page.goto('/items/RCP-17');
  const bar = page.getByRole('region', { name: 'Lead agent' });
  await expect(bar.locator('[data-activity-line="1"]')).toContainText('PR CI pending · 3/12 jobs');
  await bar.getByRole('button', { name: 'Details: evidence for RCP-17' }).click();
  await expect(bar.getByRole('region', { name: 'Activity evidence for RCP-17' })).toContainText(
    'run 9001, attempt 2',
  );
});
