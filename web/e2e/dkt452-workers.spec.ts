/** DKT-452: the Workers section on Agents, with real holds and messages and every prototype state. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { RouteResult } from '@docket/shared';
import {
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  THEMES,
  useSeededContainer,
} from './fixtures';
import { ownerReady } from './fixtures/owner';
import { workersFixture } from './fixtures/workers';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
test.afterAll(() => resetSeededContainer());

const HOST_KEY = 'docket-e2e-host-capability-only-435';
type Workers = RouteResult<'workers.list'>;

const section = (page: Page) => page.getByRole('region', { name: 'Workers', exact: true });
async function host(page: Page, method: 'get' | 'post', path: string, data?: object, lease = '') {
  const response = await page.request[method](path, {
    data: data && { idempotency_key: randomUUID(), ...data },
    headers: {
      'x-docket-host-capability': HOST_KEY,
      'x-docket-dispatch-lease': lease,
    },
  });
  expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
  return response.json();
}

test('holds and lifts new starts, and shows a message queued, then delivered', async ({
  ownerPage: page,
}) => {
  test.setTimeout(120_000);
  const agent = await connectAgent('codex');
  try {
    const made = await agent.call('create_item', {
      project: 'RCP',
      type: 'Task',
      title: 'Scale a recipe',
      status: 'planning',
      outcome_md: 'A recipe scales to the number of guests.',
      acceptance: ['The amounts follow the number of guests.'],
      priority: 1,
    });
    expect(made.isError, made.text).toBe(false);
    const ticket = (made.structured.item as { id: string }).id;
    await agent.call('declare_shared_changes', { id: ticket, none: true });
    const runner = await page.request.post('/agent/chats/runner-heartbeat', {
      data: {
        version: 'dkt452-e2e',
        agents: [{ name: 'codex', state: 'configured', signed_in: true }],
      },
      headers: { 'x-docket-host-capability': HOST_KEY },
    });
    expect(runner.status(), await runner.text()).toBe(200);
    await page.context().addInitScript(() => sessionStorage.setItem('docket.scope', 'RCP'));
    await page.goto('/agents');
    await expect(section(page)).toContainText('Who starts workers for RCP: Orca');
    // Settings, Workers comes with DKT-454; until then the owner route switches the project.
    const switched = await page.evaluate(async () => {
      const path = '/api/projects/RCP/worker-settings';
      const { project_key, version, ...settings } = (await (await fetch(path)).json()).settings;
      const response = await fetch(path, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-docket-csrf': /docket_csrf[^=]*=([^;]+)/.exec(document.cookie)![1]!,
        },
        body: JSON.stringify({
          ...settings,
          started_by: 'docket',
          total_workers: 20,
          role_agents: { implementer: 'codex' },
          expected_version: version,
          idempotency_key: `${project_key}-docket`,
        }),
      });
      return response.status;
    });
    expect(switched).toBe(200);
    await page.reload();

    const hold = page.getByRole('checkbox', { name: 'Hold new starts for RCP' });
    await hold.check();
    await expect(page.getByText('Held new starts for RCP')).toBeVisible();
    await ownerReady(ticket);
    const waiting = section(page).getByRole('listitem').filter({ hasText: ticket });
    await expect(waiting).toContainText('Project held');
    const dispatchOf = async () => {
      const body = (await (await page.request.get('/api/workers?project=RCP')).json()) as Workers;
      return body.groups.flatMap((g) => g.rows).find((r) => r.item_id === ticket)?.dispatch_id;
    };
    // Two dispatcher passes (2 s after a change) go by without a start.
    await page.waitForTimeout(5_000);
    expect(await dispatchOf()).toBeUndefined();
    await hold.uncheck();
    await expect.poll(dispatchOf, { timeout: 20_000 }).toBeTruthy();

    const id = (await dispatchOf())!;
    const claimed = await host(page, 'post', `/agent/dispatches/${id}/claim`, {
      runner_id: 'dkt452',
    });
    const lease = String(claimed.lease_token);
    const lead = await agent.call('claim_lead', { id: ticket, agent_label: 'dkt452-worker' });
    expect(lead.isError, lead.text).toBe(false);
    const run_id = lead.structured.run_id as string;
    const bound = { agent: 'codex', acp_session_id: 'dkt452', run_id };
    await host(page, 'post', `/agent/dispatches/${id}/session`, bound, lease);
    await host(page, 'post', `/agent/dispatches/${id}/state`, { state: 'working' }, lease);

    await page.getByRole('button', { name: 'Show the workers of No epic' }).press('Enter');
    const row = section(page).getByRole('row').filter({ hasText: 'Scale a recipe' });
    await expect(row).toContainText('Working');
    await expect(row).toContainText('tokens not reported');
    await row.getByRole('button', { name: 'Message' }).press('Enter');
    const text = 'Please cover a paused project.';
    await page.getByRole('dialog').getByRole('textbox').fill(text);
    await expectAxeClean(page, 'DKT-452 message dialog');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(row).toContainText('Your message is queued');
    const path = `/agent/dispatches/${id}/messages`;
    const { messages } = await host(page, 'get', path, undefined, lease);
    expect(messages).toMatchObject([{ body: text }]);
    await host(page, 'get', `${path}?ack=${messages[0].id}`, undefined, lease);
    await expect(row).toContainText('Your message was delivered');
  } finally {
    await agent.close();
  }
});

const { ago, row, machine, box, group, noEpic, data, wait } = workersFixture(Date.now());
/** The prototype's "Running" data; each state below changes only what it shows. */
const running = () =>
  data({
    machines: [
      machine(),
      machine({
        id: 'wm_home',
        name: 'Home server',
        kind: 'ssh',
        config: { target: 'homebox', work_dir: '/w' },
      }),
      box(),
    ],
    groups: [
      group([
        row(),
        row({ item_id: 'RCP-15', title: 'Worker gateway', agent_tokens: null, cost_usd: null }),
        row({
          item_id: 'RCP-17',
          title: 'Box provider adapter',
          machine_id: 'wm_box',
          state: 'waiting',
          reason: 'Waiting for its producer',
          box_cost_usd: 0.27,
        }),
        row({
          item_id: 'RCP-14',
          title: 'Supervision states',
          state: 'stalled',
          reason: 'No output or Docket write for 30 minutes',
          last_output_at: ago(34 * 60),
          last_write_at: null,
        }),
        row({ item_id: 'RCP-11', state: 'parked', reason: 'Waiting for RCP-10 to merge' }),
      ]),
      noEpic([row({ item_id: 'RCP-9', title: 'Fix a typo', role: 'reviewer' })]),
    ],
    waiting: [
      wait('RCP-18', 'Waiting for a free slot'),
      wait('RCP-19', 'Waits for RCP-15 (same files)'),
    ],
  });
const STATES: [name: string, change: (data: Workers) => void, says: string[]][] = [
  ['running', () => {}, ['6 workers', 'Idle: wakes on events']],
  [
    'limits reached',
    (d) => {
      d.machines[2]!.cap_wait = 'Weekly cloud cap reached ($20.00)';
      d.weekly_provider_costs[0]!.cost_usd = 20;
      d.waiting[0]!.reason = "Starts wait for GitHub's limit until 15:17 UTC";
      d.waiting[1]!.reason = 'Weekly cloud cap reached ($20.00)';
      // Nothing writes an agent's limit yet (DKT-447).
      d.waiting.push({
        ...d.waiting[1]!,
        item_id: 'RCP-20',
        reason: 'No working agent for implementers',
      });
    },
    ['Weekly cap reached', 'GitHub’s API limit is low until 15:17 UTC.', 'No working agent for'],
  ],
  [
    'worker lost',
    (d) => {
      const at = ago(300);
      const reason = `exited reported at ${at}; grace after latest evidence ${at}`;
      const rows = d.groups[0]!.rows;
      rows[1] = row({ state: 'lost', reason });
      rows.push(row({ state: 'starting', restarts: 1, elapsed_ms: 10_000 }));
    },
    ['Starting again (1 of 2)', 'Its process exited at'],
  ],
  [
    'provider not working',
    (d) => {
      d.machines[2]!.health = {
        state: 'not_working',
        message: 'Sign-in expired',
        until: ago(-600),
      };
    },
    ['Not working', 'Sign-in expired · next try after'],
  ],
  [
    'runner off',
    (d) => (d.runner.state = 'off'),
    ['Workers need the Docket runner on this PC.', 'Waits for the runner'],
  ],
  [
    'not set up',
    (d) => {
      for (const group of d.groups) group.rows.length = 0;
      for (const wait of d.waiting) wait.reason = 'Orca starts workers for this project';
    },
    ['2 tickets ready to start', 'Docket runner on this PC: Running', 'Who starts workers'],
  ],
];
const out = process.env.DOCKET_E2E_SCREENSHOTS;
for (const [name, change, says] of STATES)
  test(`state: ${name}, collapsed and expanded, fits and passes axe in both themes`, async ({
    ownerPage: page,
  }) => {
    const value = running();
    change(value);
    await page.route('**/api/workers*', (route) => route.fulfill({ json: value }));
    await page.goto('/agents');
    const check = async (view: string) => {
      // Fonts differ per system: the wide one is what Linux shows, and it once cut off a button.
      for (const font of ['Verdana, "DejaVu Sans"', '']) {
        const over = await page.evaluate((sans) => {
          document.querySelector<HTMLElement>('.tl')!.style.setProperty('--sans', sans);
          const table = document.querySelector('[data-workers] .tablewrap');
          return [
            Math.max(0, document.documentElement.scrollWidth - innerWidth),
            table ? table.scrollWidth - table.clientWidth : 0,
          ];
        }, font);
        expect(over, font || 'own font').toEqual([0, 0]);
      }
      await expectAxeClean(page, `DKT-452 ${name}, ${view}`);
      for (const theme of out ? THEMES : []) {
        await setTheme(page, theme);
        const file = `dkt452-${name.replaceAll(' ', '-')}-${view}-${theme}.png`;
        await page.screenshot({ path: join(out!, file) });
      }
    };
    await expect(section(page).locator('[data-workers]')).toBeVisible();
    await expect(page.getByText('Dispatcher pass')).toHaveCount(0);
    // Everything the owner supervises is on the first screen while epics are closed.
    const box = (await section(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    await check('collapsed');
    const closed = section(page).getByRole('button', { name: /^Show the workers/ });
    while (await closed.count()) await closed.first().click();
    for (const text of says) await expect(section(page)).toContainText(text);
    if (name !== 'not set up') {
      await expect(page.getByText('Fix a typo')).toBeVisible();
      await check('expanded');
    }
  });
