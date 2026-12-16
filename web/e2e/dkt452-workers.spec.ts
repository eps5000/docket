/**
 * DKT-452: the Workers section on Agents. One day of the sample project, made through the routes that the
 * owner, the agents and the runner use. Only the limits that nothing writes yet are put over the
 * real answer (an agent's and GitHub's, DKT-447).
 */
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
import { ownerReady, ownerStatus } from './fixtures/owner';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
test.afterAll(() => resetSeededContainer());

const HOST_KEY = 'docket-e2e-host-capability-only-435';
const KEY = 'RCP';
const EPIC = 'RCP-1';
/** Its one seeded ticket that can start. */
const LISTS = 'RCP-17';
/** The last line of the agent's stderr: no sentence for the owner. */
const BROKEN = 'model_not_found for run_01KB';
/** The server closes an idle connection; a request that just reused it is sent again. */
const maxRetries = 2;
type Workers = RouteResult<'workers.list'>;
/** The fields this spec reads of an answer. */
type Json = {
  id: string;
  run_id: string;
  version: number;
  item: Json;
  settings: Json;
  turn: Json;
};
const out = process.env.DOCKET_E2E_SCREENSHOTS;

const section = (page: Page) => page.getByRole('region', { name: 'Workers', exact: true });
const rowOf = (page: Page, title: string) =>
  section(page).getByRole('row').filter({ hasText: title });

/** The runner's side: it keeps the lease of each worker and says what each one does. */
function runner(page: Page) {
  const workers = new Map<string, { lease_token: string; state: object }>();
  const post = async (path: string, data: object, header: Record<string, string> = {}) => {
    const response = await page.request.post(path, {
      maxRetries,
      data: { idempotency_key: randomUUID(), ...data },
      // DKT-563: this runner runs the Namespace box, so Docket places tickets on it.
      headers: { 'x-docket-host-capability': HOST_KEY, 'x-docket-runner-boxes': 'yes', ...header },
    });
    expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
    return response.json();
  };
  const to = (id: string, what: string, data: object) =>
    post(`/agent/dispatches/${id}/${what}`, data, {
      'x-docket-dispatch-lease': workers.get(id)!.lease_token,
    });
  return {
    post,
    to,
    /** What the runner sends every few seconds. */
    async beat(id?: string, state: object = {}) {
      const agent = { name: 'codex', state: 'configured', signed_in: true };
      await page.request.post('/agent/chats/runner-heartbeat', {
        maxRetries,
        data: { version: 'dkt452-e2e', agents: [agent] },
        headers: { 'x-docket-host-capability': HOST_KEY },
      });
      if (id) Object.assign(workers.get(id)!.state, state);
      const { machines } = await read(page);
      const heard = await post('/agent/workers/heartbeat', {
        runner_id: 'dkt452',
        machines: machines.map((m) => ({
          id: m.id,
          state: 'ready',
          // Each machine reports its own facts.
          facts:
            m.kind === 'ssh'
              ? { free_memory_mb: 3277, load: 12 }
              : { free_memory_mb: 9318, load: 38 },
        })),
        workers: [...workers].map(([dispatch_id, { lease_token, state }]) => ({
          dispatch_id,
          lease_token,
          process_state: 'alive',
          turn_state: 'running',
          ...state,
        })),
      });
      expect(heard.workers.filter((w: { accepted: boolean }) => !w.accepted)).toEqual([]);
      return heard.instructions as object[];
    },
    /** Claim the ticket's queued start, as the runner does before it starts a process. */
    async claim(ticket: string) {
      const queued = async () =>
        (await read(page)).groups
          .flatMap((g) => g.rows)
          .find((r) => r.item_id === ticket && r.state === 'queued')?.dispatch_id;
      await expect.poll(queued, { timeout: 30_000 }).toBeTruthy();
      const id = (await queued())!;
      const { lease_token } = await post(`/agent/dispatches/${id}/claim`, { runner_id: 'dkt452' });
      workers.set(id, { lease_token, state: {} });
      return id;
    },
    messages: async (id: string, ack = '') => {
      const response = await page.request.get(`/agent/dispatches/${id}/messages${ack}`, {
        headers: {
          'x-docket-host-capability': HOST_KEY,
          'x-docket-dispatch-lease': workers.get(id)!.lease_token,
        },
      });
      return (await response.json()).messages as { id: string; body: string }[];
    },
    gone: (id: string) => workers.delete(id),
  };
}
const read = async (page: Page) =>
  (await (await page.request.get(`/api/workers?project=${KEY}`, { maxRetries })).json()) as Workers;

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
      return { ok: response.ok, text: await response.text() };
    },
    [method, path, JSON.stringify({ idempotency_key: randomUUID(), ...body })] as const,
  );
  expect(answer.ok, `${path}: ${answer.text}`).toBe(true);
  return JSON.parse(answer.text) as Json;
}

/** The section fits, also with a wide font and larger text, and axe is clean in both themes. */
async function check(page: Page, name: string, view: string) {
  // Fonts differ per system: the wide one is what Linux shows, and it once cut off a button.
  for (const [width, font, size] of [
    [1000, 'Verdana, "DejaVu Sans"', 1],
    [1440, 'Verdana, "DejaVu Sans"', 1.5],
    [1440, '', 1],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const found = await page.evaluate(
      ([font, size]) => {
        document.querySelector<HTMLElement>('.tl')!.style.setProperty('--sans', font);
        const all = [...document.querySelectorAll<HTMLElement>('#workers, #workers *')];
        for (const el of all) el.style.fontSize = '';
        const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize) * size);
        if (size > 1) all.forEach((el, n) => (el.style.fontSize = `${sizes[n]}px`));
        const table = document.querySelector('[data-workers] .tablewrap');
        const lines = (cell: Element) => {
          const text = document.createRange();
          text.selectNodeContents(cell);
          return text.getClientRects().length;
        };
        const cut = [...document.querySelectorAll('#workers .btn')].filter((button) => {
          const box = button.parentElement!.getBoundingClientRect();
          const own = button.getBoundingClientRect();
          // No sideways scroll to reach a button.
          const edge = Math.min(box.right, table?.getBoundingClientRect().right ?? Infinity);
          return own.right > edge + 1 || button.scrollWidth > button.clientWidth + 1;
        });
        return {
          page: Math.max(0, document.documentElement.scrollWidth - innerWidth),
          table: table ? table.scrollWidth - table.clientWidth : 0,
          cut: cut.map((button) => button.textContent),
          broken: [
            ...document.querySelectorAll(
              '[data-worker] td:nth-child(2), #workers td:nth-child(6) > div',
            ),
          ]
            .filter((cell) => /^(~\$|\w+$)/.test(cell.textContent!) && lines(cell) > 1)
            .map((cell) => cell.textContent),
        };
      },
      [font, size] as const,
    );
    expect(found, `${name}, ${view}, ${width} ${font} ${size}`).toEqual({
      page: 0,
      table: 0,
      cut: [],
      broken: [],
    });
  }
  await expectAxeClean(page, `DKT-452 ${name}, ${view}`);
  for (const theme of out ? THEMES : []) {
    await setTheme(page, theme);
    const file = `dkt452-${name.replaceAll(' ', '-')}-${view}-${theme}.png`;
    await page.screenshot({ path: join(out!, file), fullPage: true });
  }
}
/** Opens the page on this state, and checks it with its epics closed, then open. */
async function shows(page: Page, name: string, says: (string | RegExp)[]) {
  await page.goto('/agents');
  await expect(section(page).locator('[data-workers]')).toBeVisible();
  await expect(page.locator('[data-worker]')).toHaveCount(0);
  // Everything the owner supervises is on the first screen while epics are closed.
  const box = (await section(page).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  await check(page, name, 'collapsed');
  const closed = section(page).getByRole('button', { name: /^Show the workers/ });
  const groups = await closed.count();
  while (await closed.count()) await closed.first().press('Enter');
  for (const text of says) await expect(section(page)).toContainText(text);
  // Who must act is in Problems and Needs you, never here.
  await expect(section(page)).not.toContainText(/needs? you/i);
  if (groups) await check(page, name, 'expanded');
}

test('a day of workers, each state made by the routes that make it in use', async ({
  ownerPage: page,
}) => {
  test.setTimeout(600_000);
  const agent = await connectAgent('codex');
  // An open session is a sign of life, so the worker whose process ends has its own.
  const mortal = await connectAgent('codex');
  const host = runner(page);
  const call = async (tool: string, args: object, by = agent) => {
    const answer = await by.call(tool, args as Record<string, unknown>);
    expect(answer.isError, `${tool}: ${answer.text}`).toBe(false);
    return answer.structured as unknown as Json;
  };
  const ticket = async (title: string, parts?: object) => {
    const made = await call('create_item', {
      project: KEY,
      type: 'Task',
      title,
      status: 'planning',
      outcome_md: `${title} works.`,
      acceptance: [`${title} is tested.`],
    });
    const { id } = made.item;
    await call('declare_shared_changes', { id, ...(parts ?? { none: true }) });
    return id;
  };
  /** A worker that claimed its ticket and works. */
  const start = async (id: string, by = agent) => {
    const dispatch = await host.claim(id);
    const branch = `agent/${id.toLowerCase()}`;
    const workspace = { path: `C:/work/${id.toLowerCase()}`, branch, base_ref: 'origin/main' };
    const lead = { id, agent_label: `${id.toLowerCase()}-worker`, branch, workspace };
    const { run_id } = await call('claim_lead', lead, by);
    const bound = { agent: 'codex', acp_session_id: `dkt452-${id}`, run_id };
    await host.to(dispatch, 'session', bound);
    await host.to(dispatch, 'state', { state: 'working', reason: 'Agent started' });
    return { id, dispatch, run_id };
  };
  const machine = async (name: string, change: object) => {
    const found = async () => (await read(page)).machines.find((m) => m.name === name);
    await expect.poll(found, { timeout: 30_000 }).toBeTruthy();
    const { id, version, project_key, kind, config, slots, sort, ...rest } = (await found())!;
    const { hourly_price_usd, weekly_cap_usd } = rest;
    const now = { name, project_key, kind, config, slots, sort, hourly_price_usd, weekly_cap_usd };
    const body = { ...now, ...change, expected_version: version };
    await owner(page, 'PUT', `/api/worker-machines/${id}`, body);
  };

  try {
    await page.context().addInitScript((key) => sessionStorage.setItem('docket.scope', key), KEY);
    await page.goto('/agents');
    await call('claim_lead', { id: EPIC, agent_label: 'rcp-producer' });
    // Only this test's tickets are Ready.
    const seeded = (await read(page)).waiting.map((wait) => wait.item_id);
    await ownerStatus('planning', ...seeded.filter((id) => id !== LISTS));
    const plan = await ticket('Planner notes');
    const changes = [{ part: 'file:gateway', change: 'change' }];
    const pass = await ticket('Dispatcher pass', {
      changes,
      new_parts: [{ key: 'file:gateway', paths: ['server/src/gateway.ts'] }],
    });
    const typo = await ticket('Fix a typo');
    const lost = await ticket('Scale a recipe');
    await ownerReady(pass, plan, typo, lost);

    await test.step('not set up', async () => {
      await host.beat();
      await shows(page, 'not set up', [
        '0 workers · 5 tickets ready to start',
        'Docket runner on this PC: Running',
        'Agents signed in: Codex',
        `Who starts workers for ${KEY}: Orca`,
      ]);
      await expect(page.getByRole('checkbox', { name: /Hold new starts/ })).toHaveCount(0);
    });

    // Settings, Workers comes with DKT-454; until then the owner route switches the project.
    const path = `/api/projects/${KEY}/worker-settings`;
    const { settings } = (await (await page.request.get(path)).json()) as Json;
    await owner(page, 'PUT', path, {
      ...settings,
      project_key: undefined,
      version: undefined,
      started_by: 'docket',
      total_workers: 20,
      role_agents: { implementer: 'codex' },
      expected_version: settings.version,
    });
    const command = { create: ['f'], reach: ['f'], list: ['f'], delete: ['f'] };
    const provider = { provider: 'namespace', ...command };
    const home = { target: 'homebox', work_dir: '/w' };
    const price = { hourly_price_usd: 0.25, weekly_cap_usd: 20 };
    await machine('This PC', { slots: 5 });
    for (const added of [
      { name: 'Home server', kind: 'ssh', config: home, slots: 1, sort: 2 },
      { name: 'Namespace', kind: 'box', config: provider, slots: 1, sort: 1, ...price },
    ])
      await owner(page, 'POST', '/api/worker-machines', { project_key: KEY, ...added });

    await test.step('a hosted producer, so that a stall has somebody to tell', async () => {
      const chat = `/api/chats/ch_e_${EPIC}/messages`;
      const { chat: epicChat } = await (await page.request.get(`/api/items/${EPIC}/chat`)).json();
      const body = {
        body: 'Please run this epic.',
        agent: 'codex',
        expected_version: epicChat.version,
      };
      const sent = await owner(page, 'POST', chat, body);
      const turn = `/agent/chats/turns/${sent.turn.id}`;
      const { lease_token } = await host.post(`${turn}/claim`, {});
      const header = { 'x-docket-turn-lease': String(lease_token) };
      const response = await page.request.post(`${turn}/session`, {
        data: { mcp_session_id: agent.sessionId, agent_session_id: 'dkt452', agent: 'codex' },
        headers: { 'x-docket-host-capability': HOST_KEY, ...header },
      });
      expect(response.status(), await response.text()).toBe(200);
      await host.post(`${turn}/finish`, { outcome: 'ok' }, header);
    });

    const parked = await start(plan);
    await call('park_run', {
      run_id: parked.run_id,
      reason: `Waiting for ${pass} to merge`,
      waiting_on: { items: [pass] },
    });
    await host.to(parked.dispatch, 'state', { state: 'parked', reason: 'Run parked' });
    const working = await start(pass);
    const stalled = await start(LISTS);
    const typed = await start(typo);
    const dying = await start(lost, mortal);
    await host.beat(working.dispatch, { last_output: 'Running pnpm test' });
    // The first turn that ends gets a reminder from Docket; the second one is a stall.
    for (const turn_state of ['idle', 'running', 'idle'])
      await host.beat(stalled.dispatch, { turn_state });
    // Its next write to Docket comes after the stall and changes nothing that the row says.
    await call('heartbeat', { run_id: stalled.run_id });
    await host.beat(stalled.dispatch, { last_write_at: new Date().toISOString() });
    await machine('This PC', { slots: 4 });
    const boxed = await ticket('Box provider adapter');
    await ownerReady(boxed);
    const box = await start(boxed);
    const remote = await ticket('Print a shopping list');
    await ownerReady(remote);
    await start(remote);
    const next = await ticket('Print a menu');
    const same = await ticket('Gateway errors', { changes });
    await ownerReady(next, same);
    await expect
      .poll(async () => (await read(page)).waiting.length, { timeout: 30_000 })
      .toBeGreaterThan(1);

    await test.step('running', async () => {
      await host.beat(box.dispatch, { last_output: 'Cloning' });
      await shows(page, 'running', [
        '7 workers',
        'Idle: wakes on events',
        'Running pnpm test',
        `Parked: on ${pass}`,
        'Stalled',
        /Its producer was told at [A-Z][a-z]{2} \d+ \d\d:\d\d/,
        'tokens not reported',
        'Waiting for a free slot',
        `Waits for ${pass} (same files)`,
      ]);
      await page.setViewportSize({ width: 390, height: 900 });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(wide).toBeLessThanOrEqual(0);
      const heading = (await section(page)
        .getByRole('button', { name: /^Workers/ })
        .boundingBox())!;
      const hold = (await section(page).locator('.wk-hold').boundingBox())!;
      expect(hold.y).toBeGreaterThanOrEqual(heading.y + heading.height);
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await test.step('hold new starts', async () => {
      const hold = page.getByRole('checkbox', { name: `Hold new starts for ${KEY}` });
      await hold.press('Space');
      await expect(page.getByText(`Held new starts for ${KEY}`)).toBeVisible();
      const waiting = section(page).getByRole('listitem').filter({ hasText: next });
      await expect(waiting).toContainText('Project held');
      await hold.uncheck();
      await expect(waiting).toContainText('Waiting for a free slot');
    });

    await test.step('a message waits, then arrives', async () => {
      const row = rowOf(page, 'Dispatcher pass');
      const button = row.getByRole('button', { name: 'Message' });
      await button.press('Enter');
      const text = 'Please cover a paused project.';
      await page.getByRole('dialog').getByRole('textbox').fill(text);
      await expectAxeClean(page, 'DKT-452 message dialog');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(row).toContainText('Your message is queued');
      await expect(button).toBeFocused();
      const [message] = await host.messages(working.dispatch);
      expect(message!.body).toBe(text);
      await host.messages(working.dispatch, `?ack=${message!.id}`);
      await expect(row).toContainText('Your message was delivered');
    });

    await test.step('the owner stops a worker', async () => {
      const row = rowOf(page, 'Fix a typo');
      const button = row.getByRole('button', { name: `Stop the worker on ${typo}` });
      await button.press('Enter');
      const dialog = page.getByRole('dialog', { name: `Stop the implementer on ${typo}?` });
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await expectAxeClean(page, 'DKT-687 stop dialog');
      await dialog.getByRole('button', { name: 'Stop worker' }).click();
      await expect(row).toContainText('Stopped by the owner');
      const reason = 'Stopped by the owner';
      expect(await host.beat()).toContainEqual({
        action: 'stop',
        dispatch_id: typed.dispatch,
        reason,
      });
      await host.to(typed.dispatch, 'state', { state: 'parked', reason });
      await host.beat(typed.dispatch, { process_state: 'exited' });
      host.gone(typed.dispatch);
      const stopped = async () =>
        (await read(page)).groups
          .flatMap((g) => g.rows)
          .find((r) => r.dispatch_id === typed.dispatch);
      await expect.poll(async () => (await stopped())?.stopped_by_owner_at).toBeTruthy();
      await expect(row).toContainText('Stopped by the owner');
      await expect(row.getByRole('button', { name: /^Stop/ })).toHaveCount(0);
      // Parked, the stopped worker gives its slot back: This PC stays full for the steps below.
      await machine('This PC', { slots: 3 });
    });

    // Its process is gone now, so that the two minutes until it is lost pass beside the next steps.
    await mortal.close();
    await host.beat(dying.dispatch, { process_state: 'exited' });
    host.gone(dying.dispatch);

    await test.step('limits reached', async () => {
      await machine('Namespace', { slots: 4, weekly_cap_usd: 0.1 });
      const cap = 'Weekly cloud cap reached ($0.10)';
      const reason = async () => (await read(page)).waiting.find((w) => w.item_id === next)?.reason;
      await expect.poll(reason, { timeout: 30_000 }).toBe(cap);
      const until = new Date(Date.now() + 1_800_000).toISOString();
      await page.route('**/api/workers?*', async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as Workers;
        const limited = (item_id: string, reason: string, until?: string) => ({
          ...body.waiting[0]!,
          ...{ item_id, title: 'Another ticket', reason, until },
        });
        body.waiting.push(
          limited(`${KEY}-98`, "Starts wait for GitHub's limit until 15:17 UTC", until),
          limited(`${KEY}-99`, 'No working agent for implementers'),
        );
        await route.fulfill({ response, json: body });
      });
      await host.beat();
      await shows(page, 'limits reached', [
        'Weekly cap reached',
        `${cap}; running boxes finish their tickets.`,
        /GitHub’s API limit is low until \d\d:\d\d\./,
        'No working agent for implementers.',
      ]);
      await page.unroute('**/api/workers?*');
    });

    await test.step('provider not working', async () => {
      const more = [await ticket('Second box'), await ticket('Third box')];
      await ownerReady(...more);
      await machine('Namespace', { weekly_cap_usd: 20 });
      const starting = [];
      for (const id of [next, ...more]) starting.push(await host.claim(id));
      for (const id of starting) {
        await host.to(id, 'end', { outcome: 'failed', reason: BROKEN });
        host.gone(id);
      }
      const state = async () =>
        (await read(page)).machines.find((m) => m.name === 'Namespace')?.health?.state;
      await expect.poll(state).toBe('not_working');
      await host.beat();
      await shows(page, 'provider not working', [
        'New boxes fail',
        'Namespace is not workingDetails',
        'FailedDetails',
      ]);
      const raw = section(page).getByText(BROKEN).first();
      await expect(raw).toBeHidden();
      await section(page).getByText('Details of Namespace').press('Enter');
      await expect(raw).toBeVisible();
      await expectAxeClean(page, 'DKT-452 details open');
    });

    await test.step('runner off', async () => {
      const off = async () => (await read(page)).runner.state;
      await expect.poll(off, { timeout: 120_000, intervals: [5_000] }).toBe('off');
      await shows(page, 'runner off', [
        'Workers need the Docket runner on this PC.',
        'Runner not running',
      ]);
    });

    await test.step('worker lost, and started again', async () => {
      await machine('This PC', { slots: 8 });
      const again = async () => {
        const { groups, waiting } = await read(page);
        const rows = groups.flatMap((g) => g.rows).filter((r) => r.item_id === lost);
        const why = waiting.find((w) => w.item_id === lost)?.reason;
        return [...rows.map((r) => `${r.state} ${r.restarts}`), why];
      };
      await expect
        .poll(again, { timeout: 240_000, intervals: [5_000] })
        .toEqual(['lost 0', 'queued 1', 'Runner not connected']);
      await page.goto('/agents');
      await page.getByRole('button', { name: 'Show the workers of No epic' }).click();
      const row = rowOf(page, 'Scale a recipe');
      await expect(row).toContainText('Starting again (1 of 2): waits for the runner');
      await host.beat();
      await expect(row).toContainText('Starting again (1 of 2): queued for This PC', {
        timeout: 40_000,
      });
      await host.claim(lost);
      await host.beat();
      await shows(page, 'worker lost', [
        /Starting again \(1 of 2\)\d+ s/,
        /Its process exited at [A-Z][a-z]{2} \d+ \d\d:\d\d, then no sign of life for 2 min/,
      ]);
    });

    await test.step('the owner starts a worker past the limit, after a confirm (DKT-738)', async () => {
      // This PC follows the worker total, which the workers already running fill; then a new ticket.
      await machine('This PC', { slots: null });
      const { settings: now } = (await (await page.request.get(path)).json()) as Json;
      await owner(page, 'PUT', path, {
        ...now,
        project_key: undefined,
        version: undefined,
        total_workers: 1,
        own_starts: 'over_cap_after_confirm',
        expected_version: now.version,
      });
      const priced = await ticket('Print a price list');
      await ownerReady(priced);
      const why = async () => (await read(page)).waiting.find((w) => w.item_id === priced)?.reason;
      await expect.poll(why, { timeout: 30_000 }).toBe('Waiting for a free slot');
      await page.goto('/agents');
      const start = section(page).getByRole('button', { name: `Start a worker on ${priced}` });
      await start.press('Enter');
      const dialog = page.getByRole('dialog', { name: `Start ${priced} past the limit?` });
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await expectAxeClean(page, 'DKT-738 start past the limit');
      await dialog.getByRole('button', { name: 'Start anyway' }).click();
      await expect(page.getByText(`Started a worker on ${priced}`)).toBeVisible();
      // Its stored reason is routine, so the list says where it is queued (the API test reads the reason).
      await expect.poll(why).toBe('Queued for This PC');
      await shows(page, 'started past the limit', [priced]);
    });

    await test.step('a ticket that claim_lead would refuse waits and says why (DKT-791)', async () => {
      // JRN-8's case: added to the started epic, then moved to Ready by the owner (a pin).
      const made = await call('create_item', {
        project: KEY,
        epic: EPIC,
        type: 'Task',
        title: 'Print a total',
        status: 'planning',
        outcome_md: 'The total prints.',
        acceptance: ['The total is tested.'],
        estimate: { build: 1, review: 0.5, land: 0.5 },
      });
      const held = made.item.id;
      await call('declare_shared_changes', { id: held, none: true });
      await ownerStatus('planning', held);
      await ownerReady(held);
      const says = `Can't start yet: added mid-flight, waiting for triage. Owner: ${held} is held at ready by the owner. Use Clear pin on ${held} to release the hold.`;
      const why = async () => (await read(page)).waiting.find((w) => w.item_id === held)?.reason;
      await expect.poll(why, { timeout: 30_000 }).toBe(says);
      expect((await read(page)).groups.flatMap((g) => g.rows).map((r) => r.item_id)).not.toContain(
        held,
      );
      await shows(page, 'cannot start yet', [says]);
    });
  } finally {
    await mortal.close().catch(() => {});
    await agent.close();
  }
});
