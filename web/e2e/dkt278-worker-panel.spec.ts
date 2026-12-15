/**
 * DKT-453: the ticket's Worker panel and the epic's Workers line. Each state is made through the
 * routes that the owner, the agents and the runner use (as dkt452-workers does). Docket's minute
 * pass and supervision run in this instance, so each state is polled until it settles.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { RouteResult } from '@docket/shared';
import {
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  test,
  useSeededContainer,
} from './fixtures';
import { ownerReady, ownerStatus } from './fixtures/owner';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
test.afterAll(() => resetSeededContainer());

const HOST_KEY = 'docket-e2e-host-capability-only-435';
const KEY = 'RCP';
const EPIC = 'RCP-1';
const HELD = 'RCP-17';
const maxRetries = 2;
const CLOCK = /\d\d:\d\d/;
type Workers = RouteResult<'workers.list'>;
type Json = { id: string; run_id: string; version: number; item: Json; settings: Json };

const panel = (page: Page) => page.getByRole('region', { name: 'Worker', exact: true });
const read = async (page: Page) =>
  (await (await page.request.get(`/api/workers?project=${KEY}`, { maxRetries })).json()) as Workers;
const rowsOf = async (page: Page, id: string) =>
  (await read(page)).groups.flatMap((g) => g.rows).filter((r) => r.item_id === id);
const waitOf = async (page: Page, id: string) =>
  (await read(page)).waiting.find((w) => w.item_id === id)?.reason;

/** The runner's side, as in dkt452-workers: it keeps each worker's lease and reports for it. */
function runner(page: Page) {
  const workers = new Map<string, { lease_token: string; state: object }>();
  const post = async (path: string, data: object, header: Record<string, string> = {}) => {
    const response = await page.request.post(path, {
      maxRetries,
      data: { idempotency_key: randomUUID(), ...data },
      headers: { 'x-docket-host-capability': HOST_KEY, ...header },
    });
    expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
    return response.json();
  };
  const lease = (id: string) => ({ 'x-docket-dispatch-lease': workers.get(id)!.lease_token });
  return {
    to: (id: string, what: string, data: object) =>
      post(`/agent/dispatches/${id}/${what}`, data, lease(id)),
    async beat(id?: string, state: object = {}) {
      const agent = { name: 'codex', state: 'configured', signed_in: true };
      await page.request.post('/agent/chats/runner-heartbeat', {
        maxRetries,
        data: { version: 'dkt453-e2e', agents: [agent] },
        headers: { 'x-docket-host-capability': HOST_KEY },
      });
      if (id) Object.assign(workers.get(id)!.state, state);
      const { machines } = await read(page);
      const heard = await post('/agent/workers/heartbeat', {
        runner_id: 'dkt453',
        machines: machines.map((m) => ({ id: m.id, state: 'ready', facts: {} })),
        workers: [...workers].map(([dispatch_id, { lease_token, state }]) => ({
          dispatch_id,
          lease_token,
          process_state: 'alive',
          turn_state: 'running',
          ...state,
        })),
      });
      return heard.instructions as object[];
    },
    async claim(ticket: string) {
      const queued = async () =>
        (await rowsOf(page, ticket)).find((r) => r.state === 'queued')?.dispatch_id;
      await expect.poll(queued, { timeout: 90_000 }).toBeTruthy();
      const id = (await queued())!;
      const { lease_token } = await post(`/agent/dispatches/${id}/claim`, { runner_id: 'dkt453' });
      workers.set(id, { lease_token, state: {} });
      return id;
    },
    async messages(id: string, ack = '') {
      const response = await page.request.get(`/agent/dispatches/${id}/messages${ack}`, {
        headers: { 'x-docket-host-capability': HOST_KEY, ...lease(id) },
      });
      return (await response.json()).messages as { id: string; body: string }[];
    },
    gone: (id: string) => workers.delete(id),
  };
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
      return { ok: response.ok, text: await response.text() };
    },
    [method, path, JSON.stringify({ idempotency_key: randomUUID(), ...body })] as const,
  );
  expect(answer.ok, `${path}: ${answer.text}`).toBe(true);
  return JSON.parse(answer.text) as Json;
}

/** The ticket page's panel or the epic's line: on the first screen, no sideways scroll, axe clean. */
async function fits(page: Page, part: ReturnType<Page['locator']>, name: string) {
  await expect(part).toBeVisible();
  const box = (await part.boundingBox())!;
  expect(box.y + box.height, `${name} ends inside 1440x900`).toBeLessThanOrEqual(900);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(wide, `${name}: no sideways scroll`).toBeLessThanOrEqual(0);
  await expectAxeClean(page, `DKT-453 ${name}`);
}

test('the Worker panel and the epic Workers line, each state made by its routes', async ({
  ownerPage: page,
}) => {
  test.setTimeout(600_000);
  const agent = await connectAgent('codex');
  // The worker that is lost has its own session, so that closing it ends its signs of life.
  const mortal = await connectAgent('codex');
  const host = runner(page);
  const call = async (tool: string, args: object, by = agent) => {
    const answer = await by.call(tool, args as Record<string, unknown>);
    expect(answer.isError, `${tool}: ${answer.text}`).toBe(false);
    return answer.structured as unknown as Json;
  };
  const ticket = async (title: string) => {
    const { item } = await call('create_item', {
      project: KEY,
      type: 'Task',
      title,
      status: 'planning',
      outcome_md: `${title} works.`,
      acceptance: [`${title} is tested.`],
    });
    await call('declare_shared_changes', { id: item.id, none: true });
    return item.id;
  };
  const start = async (id: string, by = agent) => {
    const dispatch = await host.claim(id);
    const branch = `agent/${id.toLowerCase()}`;
    const workspace = { path: `C:/work/${id.toLowerCase()}`, branch, base_ref: 'origin/main' };
    const lead = { id, agent_label: `${id.toLowerCase()}-worker`, branch, workspace };
    const { run_id } = await call('claim_lead', lead, by);
    await host.to(dispatch, 'session', { agent: 'codex', acp_session_id: `dkt453-${id}`, run_id });
    await host.to(dispatch, 'state', { state: 'working', reason: 'Agent started' });
    return { id, dispatch, run_id };
  };
  const path = `/api/projects/${KEY}/worker-settings`;
  const settings = async (change: object) => {
    const { settings: now } = (await (await page.request.get(path)).json()) as Json;
    await owner(page, 'PUT', path, {
      ...now,
      project_key: undefined,
      version: undefined,
      ...change,
      expected_version: now.version,
    });
  };
  const thisPc = async (slots: number | null) => {
    const found = async () => (await read(page)).machines.find((m) => m.kind === 'local');
    await expect.poll(found, { timeout: 30_000 }).toBeTruthy();
    const { id, version, project_key, kind, config, sort, name, ...rest } = (await found())!;
    const { hourly_price_usd, weekly_cap_usd } = rest;
    await owner(page, 'PUT', `/api/worker-machines/${id}`, {
      ...{ name, project_key, kind, config, sort, hourly_price_usd, weekly_cap_usd, slots },
      expected_version: version,
    });
  };

  try {
    await page.context().addInitScript((key) => sessionStorage.setItem('docket.scope', key), KEY);
    await page.goto('/agents');
    await call('claim_lead', { id: EPIC, agent_label: 'rcp-producer' });
    // Only this test's tickets are Ready. RCP-17, ready in the seed, is the epic's ticket held below.
    const seeded = new Set([...(await read(page)).waiting.map((w) => w.item_id), HELD]);
    await ownerStatus('planning', ...seeded);
    await settings({
      started_by: 'docket',
      total_workers: 20,
      role_agents: { implementer: 'codex' },
      own_starts: 'over_cap_after_confirm',
    });
    await host.beat();
    await thisPc(5);
    const work = await ticket('Dispatcher pass');
    const dying = await ticket('Scale a recipe');
    await ownerReady(work, dying);
    const working = await start(work);
    // An agent's new ticket in a started epic waits for triage (FR-307): it joins RCP-1 once it runs.
    const { item } = await call('get_item', { id: work, view: 'summary' });
    await call('update_item', {
      id: work,
      expected_version: item.version,
      epic: EPIC,
      run_id: working.run_id,
    });
    const lost = await start(dying, mortal);
    await host.beat();

    await test.step('a working worker: state, machine, agent, who started it and when, cost', async () => {
      await page.goto(`/items/${work}`);
      const block = panel(page);
      await expect(block).toContainText('Working', { timeout: 30_000 });
      await expect(block).toContainText('Implementer on This PC with Codex');
      await expect(block).toContainText(new RegExp(`started ${CLOCK.source} by Docket`));
      // No usage turn was reported: the cost says so, never 0.
      await expect(block).toContainText('tokens not reported');
      await expect(block).not.toContainText('$0');
      await fits(page, block, 'working worker');
    });

    await test.step('a message from the panel waits, then is delivered', async () => {
      const text = 'Please also cover a paused project.';
      const box = panel(page).getByRole('textbox', { name: 'Message the worker' });
      await box.fill(text);
      await box.press('Enter');
      const list = panel(page).getByRole('list', { name: 'Messages' });
      const line = list.getByRole('listitem').filter({ hasText: text });
      await expect(line).toContainText('You → worker');
      await expect(line).toContainText('queued: delivered after its current step');
      const [message] = await host.messages(working.dispatch);
      expect(message!.body).toBe(text);
      await host.messages(working.dispatch, `?ack=${message!.id}`);
      await page.reload();
      await expect(line).toContainText(/ · delivered$/, { timeout: 30_000 });
      await fits(page, panel(page), 'message delivered');
    });

    // Its process ends now, so that the two minutes until it is lost pass beside the next steps.
    await mortal.close();
    await host.beat(lost.dispatch, { process_state: 'exited' });
    host.gone(lost.dispatch);

    await test.step("the epic's Workers line in Activity, and its Hold", async () => {
      await page.goto(`/items/${EPIC}?tab=activity`);
      const line = page.getByRole('group', { name: 'Workers', exact: true });
      await expect(line).toContainText(/\d workers?: /, { timeout: 30_000 });
      await expect(line).toContainText(/Worker cost this week ~\$\d/);
      await expect(line.getByRole('link', { name: 'Open Workers' })).toHaveAttribute(
        'href',
        '/agents#workers',
      );
      // Nothing is added to the epic's header.
      const header = page.locator('[data-section="epic-header"]');
      await expect(header).not.toContainText('Workers');
      await expect(header.getByRole('checkbox')).toHaveCount(0);
      await fits(page, line, 'epic Workers line');
      const held = HELD;
      // The seed's RCP-17 is not shaped: it gets what Ready needs.
      const { item } = await call('get_item', { id: held, view: 'summary' });
      await call('update_item', {
        id: held,
        expected_version: item.version,
        outcome_md: 'The planner keeps the selected week after a reload.',
        acceptance: ['A reload keeps the selected week.'],
      });
      await call('declare_shared_changes', { id: held, none: true });
      const hold = line.getByRole('checkbox', { name: 'Hold new starts for this epic' });
      await hold.check();
      await expect(page.getByText(`Held new starts for ${EPIC}`)).toBeVisible();
      await expect(line).toContainText('new starts held');
      await ownerReady(held);
      await expect.poll(() => waitOf(page, held), { timeout: 90_000 }).toBe('Epic held');
      await page.goto(`/items/${held}`);
      await expect(panel(page)).toContainText('Waiting to start: Epic held');
      await page.goto(`/items/${EPIC}?tab=activity`);
      await hold.uncheck();
      await expect(line).not.toContainText('new starts held');
      await expect.poll(() => waitOf(page, held), { timeout: 90_000 }).not.toBe('Epic held');
    });

    await test.step('Stop on the panel ends the worker: Stopped by the owner', async () => {
      await page.goto(`/items/${work}`);
      await panel(page)
        .getByRole('button', { name: `Stop the worker on ${work}` })
        .press('Enter');
      const dialog = page.getByRole('dialog', { name: `Stop the implementer on ${work}?` });
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await dialog.getByRole('button', { name: 'Stop worker' }).click();
      await expect(panel(page)).toContainText('Stopped by the owner');
      const reason = 'Stopped by the owner';
      expect(await host.beat()).toContainEqual({
        action: 'stop',
        dispatch_id: working.dispatch,
        reason,
      });
      await host.to(working.dispatch, 'state', { state: 'parked', reason });
      await host.beat(working.dispatch, { process_state: 'exited' });
      host.gone(working.dispatch);
      const stopped = async () =>
        (await rowsOf(page, work)).find((r) => r.dispatch_id === working.dispatch);
      await expect.poll(async () => (await stopped())?.stopped_by_owner_at).toBeTruthy();
      await page.reload();
      await expect(panel(page)).toContainText('Stopped by the owner', { timeout: 30_000 });
      await expect(panel(page).getByRole('button', { name: /^Stop/ })).toHaveCount(0);
      await fits(page, panel(page), 'stopped by the owner');
    });

    await test.step("a waiting ticket offers Start, past the caps after DKT-687's confirm", async () => {
      await thisPc(null);
      await settings({ total_workers: 1 });
      const priced = await ticket('Print a price list');
      await ownerReady(priced);
      await expect
        .poll(() => waitOf(page, priced), { timeout: 90_000 })
        .toBe('Waiting for a free slot');
      await page.goto(`/items/${priced}`);
      await expect(panel(page)).toContainText('Waiting to start: Waiting for a free slot');
      await panel(page)
        .getByRole('button', { name: `Start a worker on ${priced}` })
        .press('Enter');
      const dialog = page.getByRole('dialog', { name: `Start ${priced} past the limit?` });
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await expectAxeClean(page, 'DKT-453 start past the limit');
      await dialog.getByRole('button', { name: 'Start anyway' }).click();
      await expect(page.getByText(`Started a worker on ${priced}`)).toBeVisible();
      const started = await host.claim(priced);
      await host.to(started, 'state', { state: 'starting', reason: 'Agent starting' });
      await page.reload();
      await expect(panel(page)).toContainText(new RegExp(`started ${CLOCK.source} by you`), {
        timeout: 30_000,
      });
    });

    await test.step("runner off, in DKT-452's words", async () => {
      const off = async () => (await read(page)).runner.state;
      await expect.poll(off, { timeout: 150_000, intervals: [5_000] }).toBe('off');
      await page.goto(`/items/${dying}`);
      await expect(panel(page)).toContainText('Workers need the Docket runner on this PC.');
      await fits(page, panel(page), 'runner off');
    });

    await test.step("a lost worker, in DKT-452's words", async () => {
      // Room again after the limit of the step before, so that it is started again.
      await settings({ total_workers: 20 });
      await thisPc(8);
      const again = async () => (await rowsOf(page, dying)).map((r) => `${r.state} ${r.restarts}`);
      await expect
        .poll(again, { timeout: 240_000, intervals: [5_000] })
        .toEqual(['lost 0', 'queued 1']);
      await page.reload();
      await expect(panel(page)).toContainText('Starting again (1 of 2)', { timeout: 30_000 });
      await expect(panel(page)).toContainText(
        /Its process exited at [A-Z][a-z]{2} \d+ \d\d:\d\d, then no sign of life for 2 min/,
      );
      await fits(page, panel(page), 'lost worker');
    });
  } finally {
    await mortal.close().catch(() => {});
    await agent.close();
  }
});
