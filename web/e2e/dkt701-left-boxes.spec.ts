/**
 * DKT-701: the owner's line for each cloud box left behind, in Agents > Workers, and "This box is
 * gone". Each state is made through the routes that make it in use: the runner's, the agents' and
 * the owner's. Fake provider only: no box exists anywhere.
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
const maxRetries = 2;
const KEPT = 'Box kept: work may not be on origin';
type Workers = RouteResult<'workers.list'>;
/** The fields this spec reads of an answer. */
type Json = { id: string; run_id: string; version: number; item: Json; settings: Json };
const out = process.env.DOCKET_E2E_SCREENSHOTS;

const section = (page: Page) => page.getByRole('region', { name: 'Workers', exact: true });
const list = (page: Page) => section(page).getByRole('list', { name: 'Cloud boxes left behind' });
const lineOf = (page: Page, ticket: string) =>
  list(page).getByRole('listitem').filter({ hasText: ticket });
/** The row that the closed list shows. */
const summary = (page: Page) => section(page).locator('.wk-left-sum');
/** Opens or closes the list, as the epic groups open. */
async function toggle(page: Page, open: boolean) {
  const button = section(page).getByRole('button', {
    name: `${open ? 'Show' : 'Hide'} the cloud boxes left behind`,
  });
  await button.click();
  await expect(
    section(page).getByRole('button', { name: /the cloud boxes left behind$/ }),
  ).toHaveAttribute('aria-expanded', String(open));
}
const read = async (page: Page) =>
  (await (await page.request.get(`/api/workers?project=${KEY}`, { maxRetries })).json()) as Workers;

/** The runner's side: it runs the Namespace boxes, so Docket places tickets there. */
function runner(page: Page) {
  const workers = new Map<string, { lease_token: string; box_name: string }>();
  const post = async (path: string, data: object, header: Record<string, string> = {}) => {
    const response = await page.request.post(path, {
      maxRetries,
      data: { idempotency_key: randomUUID(), ...data },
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
    async beat(alive: string[] = [], exited: string[] = []) {
      const agent = { name: 'codex', state: 'configured', signed_in: true };
      await page.request.post('/agent/chats/runner-heartbeat', {
        maxRetries,
        data: { version: 'dkt701-e2e', agents: [agent] },
        headers: { 'x-docket-host-capability': HOST_KEY },
      });
      const { machines } = await read(page);
      const worker = (process_state: string) => (dispatch_id: string) => ({
        dispatch_id,
        lease_token: workers.get(dispatch_id)!.lease_token,
        process_state,
        turn_state: 'running',
      });
      await post('/agent/workers/heartbeat', {
        runner_id: 'dkt701',
        machines: machines.map((m) => ({ id: m.id, state: 'ready', facts: {} })),
        workers: [...alive.map(worker('alive')), ...exited.map(worker('exited'))],
      });
    },
    /** Claims the ticket's queued start, which Docket put on the box machine. */
    async claim(ticket: string) {
      const queued = async () =>
        (await read(page)).groups
          .flatMap((g) => g.rows)
          .find((r) => r.item_id === ticket && r.state === 'queued');
      await expect
        .poll(async () => (await queued())?.machine_id, { timeout: 30_000 })
        .toBe((await read(page)).machines.find((m) => m.name === 'Namespace')?.id);
      const id = (await queued())!.dispatch_id!;
      const claimed = await post(`/agent/dispatches/${id}/claim`, { runner_id: 'dkt701' });
      workers.set(id, { lease_token: claimed.lease_token, box_name: claimed.box_name });
      return id;
    },
    /** The box exists now: the runner made it at the provider. */
    created: (id: string) =>
      post(
        '/agent/boxes/events',
        {
          dispatch_id: id,
          lease_token: workers.get(id)!.lease_token,
          box_name: workers.get(id)!.box_name,
          provider: 'namespace',
          event: 'created',
        },
        { 'x-docket-dispatch-lease': workers.get(id)!.lease_token },
      ),
    boxName: (id: string) => workers.get(id)!.box_name,
  };
}

/** An owner's write from the open page; `status` is what Docket answered. */
async function owner(page: Page, method: string, path: string, body: object) {
  return page.evaluate(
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
}
async function ownerOk(page: Page, method: string, path: string, body: object) {
  const answer = await owner(page, method, path, body);
  expect(answer.status, `${path}: ${answer.text}`).toBe(200);
  return JSON.parse(answer.text) as Json;
}

/**
 * No sideways scroll and no cut button; with `fit`, the whole Workers section is on the first
 * 1440x900 screen. Axe is clean in both themes, with a screenshot of each.
 */
async function check(page: Page, name: string, fit = false) {
  if (fit) {
    await page.evaluate(() => scrollTo(0, 0));
    const box = (await section(page).boundingBox())!;
    expect(box.y + box.height, `${name}: Workers ends within 900px`).toBeLessThanOrEqual(900);
  }
  const found = await page.evaluate(() => ({
    page: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    cut: [...document.querySelectorAll('#workers .btn, [role="dialog"] .btn')]
      .filter((button) => {
        const own = button.getBoundingClientRect();
        return own.right > innerWidth + 1 || button.scrollWidth > button.clientWidth + 1;
      })
      .map((button) => button.textContent),
  }));
  expect(found, name).toEqual({ page: 0, cut: [] });
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await expectAxeClean(page, `DKT-701 ${name}, ${theme}`);
    if (out)
      await page.screenshot({
        path: join(out, `dkt701-${name.replaceAll(' ', '-')}-${theme}.png`),
      });
  }
  await setTheme(page, 'light');
}

test('each box left behind has one line, and "This box is gone" clears it', async ({
  ownerPage: page,
}) => {
  test.setTimeout(600_000);
  const agent = await connectAgent('codex');
  // An open session is a sign of life, so the worker that is lost has its own.
  const mortal = await connectAgent('codex');
  const host = runner(page);
  const call = async (tool: string, args: object, by = agent) => {
    const answer = await by.call(tool, args as Record<string, unknown>);
    expect(answer.isError, `${tool}: ${answer.text}`).toBe(false);
    return answer.structured as unknown as Json;
  };
  const ticket = async (title: string) => {
    const made = await call('create_item', {
      project: KEY,
      type: 'Task',
      title,
      status: 'planning',
      outcome_md: `${title} works.`,
      acceptance: [`${title} is tested.`],
    });
    await call('declare_shared_changes', { id: made.item.id, none: true });
    return made.item.id;
  };
  /** A worker on a box: claimed, its box made, its run on its branch, working. */
  const start = async (id: string, by = agent) => {
    const dispatch = await host.claim(id);
    await host.created(dispatch);
    const branch = `agent/${id.toLowerCase()}`;
    const workspace = { path: `/w/${id.toLowerCase()}`, branch, base_ref: 'origin/main' };
    const lead = { id, agent_label: `${id.toLowerCase()}-worker`, branch, workspace };
    const { run_id } = await call('claim_lead', lead, by);
    await host.to(dispatch, 'session', { agent: 'codex', acp_session_id: `dkt701-${id}`, run_id });
    await host.to(dispatch, 'state', { state: 'working', reason: 'Agent started' });
    return { id, dispatch, run_id, branch };
  };
  const machine = async (name: string, change: object) => {
    const found = async () => (await read(page)).machines.find((m) => m.name === name);
    await expect.poll(found, { timeout: 30_000 }).toBeTruthy();
    const { id, version, project_key, kind, config, slots, sort, ...rest } = (await found())!;
    const { hourly_price_usd, weekly_cap_usd } = rest;
    const now = { name, project_key, kind, config, slots, sort, hourly_price_usd, weekly_cap_usd };
    await ownerOk(page, 'PUT', `/api/worker-machines/${id}`, {
      ...now,
      ...change,
      expected_version: version,
    });
  };
  const slots = () => section(page).locator('[data-machine]').filter({ hasText: 'Namespace' });

  try {
    await page.context().addInitScript((key) => sessionStorage.setItem('docket.scope', key), KEY);
    await page.goto('/agents');
    await call('claim_lead', { id: EPIC, agent_label: 'rcp-producer' });
    // Only this test's tickets are Ready.
    const seeded = (await read(page)).waiting.map((wait) => wait.item_id);
    if (seeded.length) await ownerStatus('planning', ...seeded);
    const path = `/api/projects/${KEY}/worker-settings`;
    const { settings } = (await (await page.request.get(path)).json()) as Json;
    await ownerOk(page, 'PUT', path, {
      ...settings,
      project_key: undefined,
      version: undefined,
      started_by: 'docket',
      total_workers: 20,
      role_agents: { implementer: 'codex' },
      expected_version: settings.version,
    });
    await machine('This PC', { sort: 5 });
    const provider = {
      provider: 'namespace',
      create: ['f'],
      reach: ['f'],
      list: ['f'],
      delete: ['f'],
    };
    await ownerOk(page, 'POST', '/api/worker-machines', {
      project_key: KEY,
      name: 'Namespace',
      kind: 'box',
      config: provider,
      slots: 4,
      sort: 0,
      hourly_price_usd: 0.25,
      weekly_cap_usd: 20,
    });
    await host.beat();

    const ids = {
      ended: await ticket('Print a menu'),
      kept: await ticket('Scale a recipe'),
      parked: await ticket('Share a list'),
      lost: await ticket('Fix a typo'),
    };
    await ownerReady(...Object.values(ids));
    const ended = await start(ids.ended);
    const kept = await start(ids.kept);
    const parked = await start(ids.parked);
    const lost = await start(ids.lost, mortal);
    await host.beat([ended.dispatch, kept.dispatch, parked.dispatch, lost.dispatch]);

    // Its process is gone now, so that the two minutes until it is lost pass beside the next steps.
    await mortal.close();
    await host.beat([ended.dispatch, kept.dispatch, parked.dispatch], [lost.dispatch]);

    // Ended: the runner's end. Its box isn't reported deleted.
    await call('finish_run', { run_id: ended.run_id, result: 'finished', summary: 'Done.' });
    await host.to(ended.dispatch, 'end', { outcome: 'ended', reason: 'Run finished' });
    // Ended, and the sweep found work that isn't on origin (its run ended first, so its dispatch
    // ended at once and the sweep may report on it).
    await call('finish_run', { run_id: kept.run_id, result: 'failed', error: 'Agent exited' });
    await host.to(kept.dispatch, 'end', { outcome: 'failed', reason: 'Agent exited' });
    await host.post('/agent/boxes/findings', {
      dispatch_id: kept.dispatch,
      box_name: host.boxName(kept.dispatch),
      provider: 'namespace',
      finding: 'work_not_on_origin',
    });
    // Parked, and the runner told Docket that it keeps the box.
    await call('park_run', {
      run_id: parked.run_id,
      reason: 'Waiting for a review',
      waiting_on: { items: [ids.ended] },
    });
    await host.to(parked.dispatch, 'state', { state: 'parked', reason: `${KEPT}; Run parked` });

    await test.step('every box left behind has its line', async () => {
      await page.goto('/agents');
      await expect(summary(page)).toContainText('Cloud boxes left behind: 3.');
      // The lost worker's line comes once supervision has counted it lost.
      await expect
        .poll(async () => (await read(page)).left_boxes?.map((box) => box.item_id).sort(), {
          timeout: 240_000,
          intervals: [10_000],
        })
        .toEqual(Object.values(ids).sort());
      await page.reload();
      // Closed, the row says how many, what they may cost and how many hold work.
      await expect(summary(page)).toHaveText(
        'Cloud boxes left behind: 4. They may still cost money, $1.00 an hour. 2 hold work not yet on GitHub.',
      );
      await expect(list(page)).toHaveCount(0);
      await check(page, 'four boxes closed');
      await toggle(page, true);
      await expect(list(page).getByRole('listitem')).toHaveCount(4);
      await expect(lineOf(page, ids.ended)).toContainText(
        `branch ${ended.branch} · Its worker ended at`,
      );
      await expect(lineOf(page, ids.ended)).toContainText(
        "The box isn't reported deleted. It may still cost money: $0.25 an hour. The runner deletes it once its work is on origin. If it can't reach namespace any more, delete the box there, then press This box is gone.",
      );
      await expect(lineOf(page, ids.kept)).toContainText(
        `The runner kept it: its work isn't all on origin. It may still cost money: $0.25 an hour. Save its work to branch ${kept.branch}, then delete the box at namespace.`,
      );
      await expect(lineOf(page, ids.parked)).toContainText(`Its worker parked at`);
      await expect(lineOf(page, ids.parked)).toContainText(
        `The runner kept it: its work may not be on origin. It may still cost money: $0.25 an hour. Message the worker to push its work to branch ${parked.branch}`,
      );
      await expect(lineOf(page, ids.lost)).toContainText('Its worker was lost at');
      // The four boxes hold four slots, as the planner counts them.
      await expect(slots()).toContainText('4 of 4 slots busy');
      // Who must act is in Problems and Needs you, never here.
      await expect(list(page)).not.toContainText(/needs? you/i);
      await check(page, 'four lines open');
    });

    await test.step('a parked worker still holds its box, so it has no button and is refused', async () => {
      await expect(lineOf(page, ids.parked).getByRole('button')).toHaveCount(0);
      for (const id of [ids.ended, ids.kept, ids.lost])
        await expect(
          lineOf(page, id).getByRole('button', { name: `This box is gone: ${id}` }),
        ).toBeVisible();
      const refused = await owner(page, 'POST', `/api/dispatches/${parked.dispatch}/box-gone`, {});
      expect([refused.status, refused.text]).toEqual([
        409,
        expect.stringContaining(`${ids.parked}'s worker still holds this box`),
      ]);
    });

    await test.step('"This box is gone" asks first, saying what Docket can\'t check', async () => {
      const button = lineOf(page, ids.ended).getByRole('button', {
        name: `This box is gone: ${ids.ended}`,
      });
      await button.press('Enter');
      const dialog = page.getByRole('dialog', { name: `Is the box of ${ids.ended} gone?` });
      await expect(dialog).toContainText(
        `Docket can't check namespace itself. Say so only after you have deleted ${host.boxName(ended.dispatch)} there, or namespace no longer lists it.`,
      );
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await check(page, 'confirm');
      await dialog.getByRole('button', { name: 'Cancel' }).press('Enter');
      await expect(button).toBeFocused();
      await expect(list(page).getByRole('listitem')).toHaveCount(4);

      await button.press('Enter');
      await dialog.getByRole('button', { name: 'This box is gone' }).click();
      await expect(page.getByText(`The box of ${ids.ended} is cleared`)).toBeVisible();
      await expect(lineOf(page, ids.ended)).toHaveCount(0);
      await expect(list(page).getByRole('listitem')).toHaveCount(3);
      await expect(slots()).toContainText('3 of 4 slots busy');
      // Three boxes fit the first screen open and closed.
      await check(page, 'three lines open', true);
      await toggle(page, false);
      await expect(summary(page)).toHaveText(
        'Cloud boxes left behind: 3. They may still cost money, $0.75 an hour. 2 hold work not yet on GitHub.',
      );
      await check(page, 'three boxes closed', true);
    });

    await test.step('the line also clears when the sweep reports the box gone', async () => {
      await host.post('/agent/boxes/deleted', {
        dispatch_id: kept.dispatch,
        box_name: host.boxName(kept.dispatch),
        provider: 'namespace',
      });
      await page.reload();
      await expect(summary(page)).toHaveText(
        'Cloud boxes left behind: 2. They may still cost money, $0.50 an hour. 1 holds work not yet on GitHub.',
      );
      await toggle(page, true);
      await expect(list(page).getByRole('listitem')).toHaveCount(2);
      await expect(lineOf(page, ids.kept)).toHaveCount(0);
      await expect(slots()).toContainText('2 of 4 slots busy');
    });
  } finally {
    await mortal.close().catch(() => {});
    await agent.close();
  }
});
