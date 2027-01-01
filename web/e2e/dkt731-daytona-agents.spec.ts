import { expect, expectAxeClean, setTheme, test, THEMES, useSeededContainer } from './fixtures';
import { workersFixture } from '../src/routes/agents/workers.fixture';
import type { RouteResult } from '@docket/shared';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
const cases = {
  normal: [7.95, 'This week USD 7.95 of USD 20.00'],
  capped: [19.6, 'New Daytona starts for DKT wait until Monday'],
  over: [23.1, "Daytona is USD 3.10 over this week's budget because 2 running workers continued."],
  quota: [9.4, "Daytona has no room: your account's vCPU, memory or disk limit is used up."],
  stray: [
    8.2,
    "2 sandboxes in your Daytona account weren't started by Docket and may cost about USD 1.33 an hour",
  ],
  kept: [8.6, 'Daytona deletes this sandbox on 16 Dec unless you open it'],
  waits: [6.1, "Set GF's Daytona sandbox size, auto-delete and tools in Settings > Workers."],
  unusual_week: [
    8.4,
    "Daytona's estimate this week is USD 8.40, about 2.4 times a usual week (USD 3.50): 14 sandboxes so far against 6 in a usual week. Nothing is stopped.",
  ],
} as const;
type State = keyof typeof cases;
function fixture(state: State): RouteResult<'workers.list'> {
  const { machine, box, data, wait, ago, row, group } = workersFixture(Date.now());
  const provider = 'daytona';
  const capped = state === 'capped' || state === 'over';
  const budget_wait_projects = state === 'over' ? ['DKT', 'GF'] : capped ? ['DKT'] : [];
  const quota = state === 'quota';
  const cap_wait =
    state === 'over'
      ? 'Weekly cloud cap reached (USD 20.00) for Daytona. Starts again on Monday, or when you raise the budget.'
      : null;
  const failure =
    "Daytona refused to build WEB's snapshot: the saved key can't create snapshots. Save a key that may create snapshots, or clear the Dockerfile to use the setup command.";
  return data({
    machines: [
      machine(),
      box({
        id: 'wm_daytona',
        name: 'Daytona',
        config: { provider, create: ['a'], reach: ['a'], list: ['a'], delete: ['a'] },
        slots: 12,
        used_slots: 4,
        hourly_price_usd: 0.66,
        project_prices_usd: { DKT: 0.66, GF: 0.33 },
        budget_wait_projects,
        cap_wait,
        ...(quota
          ? { health: { state: 'paused', message: 'No box capacity', until: ago(-120) } }
          : {}),
      }),
      box(),
    ],
    provider_budgets: [{ provider, weekly_cap_usd: 20, budget_wait_projects }],
    weekly_provider_costs: [
      { provider, machine_id: 'wm_daytona', cost_usd: cases[state][0] },
      { provider: 'namespace', machine_id: 'wm_box', cost_usd: 3.4 },
    ],
    insights:
      state === 'over'
        ? [{ kind: 'over_budget', provider, amount: 310, workers: ['a', 'b'] }]
        : state === 'stray'
          ? [
              {
                kind: 'strays',
                provider,
                machine_id: 'wm_daytona',
                count: 2,
                hourly_cost_usd: 1.33,
              },
            ]
          : state === 'unusual_week'
            ? [
                {
                  kind: 'unusual_week',
                  provider,
                  this_week: 840,
                  usual_week: 350,
                  ratio: 2.4,
                  boxes_this_week: 14,
                  usual_boxes: 6,
                },
              ]
            : [],
    left_boxes:
      state === 'kept'
        ? [
            {
              dispatch_id: 'dp_kept',
              item_id: 'RCP-4',
              title: 'Example D',
              project: 'RCP',
              epic: 'RCP-1',
              state: 'parked',
              since: ago(1800),
              work: 'branch eps5000/example-d-filters',
              box_name: 'example',
              provider,
              provider_name: 'Daytona',
              hourly_price_usd: 0.66,
              provider_delete_at: '2026-12-16T12:00:00Z',
              finding: 'work_not_on_origin',
              notice: 'kept',
            },
          ]
        : [],
    groups: [
      group([
        row(),
        ...(state === 'waits'
          ? [
              'Building Daytona snapshot from .docket/box.Dockerfile',
              'Waiting for Daytona snapshot',
            ].map((last_output, i) =>
              row({
                item_id: 'EX-' + (i + 1),
                title: 'Example ' + i,
                machine_id: 'wm_daytona',
                state: 'starting',
                last_output,
              }),
            )
          : []),
      ]),
    ],
    waiting:
      state === 'waits'
        ? [
            {
              ...wait(
                'GF-1',
                "Set this project's Daytona sandbox size, auto-delete and tools in Settings > Workers.",
              ),
              project: 'GF',
            },
            { ...wait('WEB-1', 'Failed start: ' + failure), project: 'WEB', failure },
          ]
        : [
            quota
              ? {
                  ...wait('RCP-5', 'Waits for Daytona: No box capacity'),
                  failure: 'No box capacity',
                }
              : wait('RCP-5', cap_wait ?? 'Waiting for a free slot'),
          ],
  });
}
for (const state of Object.keys(cases) as State[])
  for (const theme of THEMES) {
    test(`DKT-772 ${state} ${theme}`, async ({ page }) => {
      await page.route(/\/api\/workers(?:\?|$)/, (route) =>
        route.fulfill({ json: fixture(state) }),
      );
      await page.goto('/agents');
      await setTheme(page, theme);
      const section = page.getByRole('region', { name: 'Workers', exact: true });
      await expect(section).toContainText(cases[state][1]);
      if (state === 'normal') {
        const namespace = section.locator('[data-machine="wm_box"]');
        await expect.soft(namespace).toContainText('$0.25 an hour');
        await expect
          .soft(namespace)
          .toContainText('This week ~$3.40 of $20.00 · estimates, not a bill');
        await expect(namespace.getByText('$0.25 an hour')).toBeVisible();
        await expect(namespace.getByText('This week ~$3.40 of $20.00')).toBeVisible();
        expect.soft((await namespace.innerText()).match(/estimates, not a bill/g)).toHaveLength(1);
        const box = (await section.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(900);
      }
      const card = section.locator('[data-machine="wm_daytona"]');
      await expect(card).toContainText('USD 0.66 an hour for DKT');
      await expect(card).toContainText('USD 0.33 an hour for GF');
      await expect(card).toContainText('estimates, not a bill');
      await expect(card.getByRole('meter')).toHaveAttribute(
        'aria-valuenow',
        String(Math.min(20, cases[state][0])),
      );
      if (state === 'capped')
        await expect(section).toContainText('Daytona’s weekly budget won’t cover the next start.');
      if (state === 'waits')
        for (const text of [
          "Building EX's Daytona snapshot from .docket/box.Dockerfile",
          "Waits for EX's snapshot",
          "Daytona refused to build WEB's snapshot because the saved key can't create snapshots",
        ])
          await expect(section).toContainText(text);
      if (state === 'waits') {
        const queue = section.getByRole('list', { name: 'Waiting to start' });
        await expect(queue).toContainText("Building EX's Daytona snapshot");
        await expect(queue.getByRole('button', { name: /Start a worker on EX-/ })).toHaveCount(0);
      }
      if (state === 'unusual_week')
        await expect(section).not.toContainText('Some new starts wait.');
      await section.scrollIntoViewIfNeeded();
      expect(
        await section.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= 900 &&
            el.getBoundingClientRect().top >= 0 &&
            el.getBoundingClientRect().bottom <= 900 &&
            document.documentElement.scrollWidth <= 1440,
        ),
      ).toBe(true);
      await expectAxeClean(page, 'DKT-772 ' + state + ' ' + theme, { themes: [theme] });
      if (process.env.DOCKET_E2E_SCREENSHOTS)
        await page.screenshot({
          path: process.env.DOCKET_E2E_SCREENSHOTS + '/dkt772-' + state + '-' + theme + '.png',
        });
    });
  }
