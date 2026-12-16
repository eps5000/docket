/**
 * DKT-454: Settings > Workers. Every state is made through the routes that the owner, the agents
 * and the runner use (as dkt452-workers does); the owner's own changes are made on the screen.
 * Docket's minute pass runs in this instance, so what it decides is polled until it settles.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { RouteResult } from '@docket/shared';
import {
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  setTheme,
  test,
  useSeededContainer,
} from './fixtures';
import { ownerReady, ownerStatus } from './fixtures/owner';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
test.afterAll(() => resetSeededContainer());

const HOST_KEY = 'docket-e2e-host-capability-only-435';
const KEY = 'RCP';
const maxRetries = 2;
type Workers = RouteResult<'workers.list'>;
type Json = { id: string; item: Json };
/** The shipped presets, as the runner reports their sign-in step; Gemini is no preset. */
const preset = (name: string, adapter: string) => ({
  name,
  state: 'ready',
  signed_in: true,
  sign_in: `In a terminal, run: npx -y @agentclientprotocol/${adapter} login`,
});
/** DKT-796: Settings' words for an SSH target the runner's placement() refuses. */
const SSH_TARGET_WORDS =
  'The SSH target is a host alias from your SSH config: letters, digits, dots, dashes and underscores, starting with a letter or digit. Put a user or port in the SSH config, not here.';
const AGENTS = [
  preset('Codex', 'codex-acp@2.12.0 cli'),
  preset('Claude', 'claude-agent-acp@0.117.1 --cli auth'),
  { name: 'Gemini', state: 'ready', signed_in: true },
];
const WARNING =
  "A remote worker that refreshes the sign-in can sign this PC's agent out; then sign in again here.";

/** DKT-757: what a runner's check says of a machine, beside its state. */
type Report = string | { state: string; reason?: string; memory?: number | null };
const out = process.env.DOCKET_E2E_SCREENSHOTS;
/** Screenshots at 1440 x 900 in both themes, when the run asks for them. */
async function shoot(page: Page, name: string) {
  if (!out) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(out, `${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

const read = async (page: Page) =>
  (await (await page.request.get(`/api/workers?project=${KEY}`, { maxRetries })).json()) as Workers;
const region = (page: Page, name: string | RegExp) => page.getByRole('region', { name });
const machineRow = (page: Page, name: string) =>
  region(page, 'Machines').getByRole('row').filter({ hasText: name });

/** The runner's side: chats' agent checks, machine reports, and box starts that fail. */
function runner(page: Page) {
  const post = async (path: string, data: object, header: Record<string, string> = {}) => {
    const response = await page.request.post(path, {
      maxRetries,
      data: { idempotency_key: randomUUID(), ...data },
      headers: { 'x-docket-host-capability': HOST_KEY, 'x-docket-runner-boxes': 'yes', ...header },
    });
    expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
    return response.json();
  };
  return {
    /** What the runner sends every few seconds; `states` by machine name, `tokens` as its header. */
    async beat(states: Record<string, Report> = {}, tokens?: string) {
      await page.request.post('/agent/chats/runner-heartbeat', {
        maxRetries,
        data: { version: 'dkt454-e2e', agents: AGENTS },
        headers: { 'x-docket-host-capability': HOST_KEY },
      });
      const { machines } = await read(page);
      await post(
        '/agent/workers/heartbeat',
        {
          runner_id: 'dkt454',
          machines: machines
            .filter((m) => m.kind === 'local' || states[m.name])
            .map((m) => {
              const said = states[m.name] ?? 'ready';
              const report = typeof said === 'string' ? { state: said } : said;
              const memory = report.memory === undefined ? 9318 : report.memory;
              return {
                id: m.id,
                state: report.state,
                ...(report.reason ? { reason: report.reason } : {}),
                facts: memory === null ? {} : { free_memory_mb: memory, load: 20 },
              };
            }),
          workers: [],
        },
        tokens === undefined ? {} : { 'x-docket-runner-github-tokens': tokens },
      );
    },
    /** Claims each ticket's queued start, then reports that each box failed (as dkt452 does). */
    async fail(tickets: string[], reason: string) {
      const queued = async (ticket: string) =>
        (await read(page)).groups
          .flatMap((g) => g.rows)
          .find((r) => r.item_id === ticket && r.state === 'queued')?.dispatch_id;
      const ids: { id: string; lease: string }[] = [];
      for (const ticket of tickets) {
        // Polls for the start, and says why the ticket waits while it does.
        const state = async () =>
          (await queued(ticket))
            ? 'queued'
            : ((await read(page)).waiting.find((w) => w.item_id === ticket)?.reason ?? 'no wait');
        await expect.poll(state, { timeout: 90_000 }).toBe('queued');
        const id = (await queued(ticket))!;
        const { lease_token } = await post(`/agent/dispatches/${id}/claim`, {
          runner_id: 'dkt454',
        });
        ids.push({ id, lease: lease_token });
      }
      for (const { id, lease } of ids)
        await post(
          `/agent/dispatches/${id}/end`,
          { outcome: 'failed', reason },
          { 'x-docket-dispatch-lease': lease },
        );
    },
  };
}

/** Puts a machine after the others, through the owner's route (as dkt452-workers does). */
async function moveLast(page: Page, name: string) {
  const { machines } = await read(page);
  await putMachine(page, name, { sort: Math.max(...machines.map((one) => one.sort)) + 1 });
}

/** A machine changed through the route, as an API client may change it. */
async function putMachine(page: Page, name: string, change: { sort?: number; config?: object }) {
  const { machines } = await read(page);
  const m = machines.find((one) => one.name === name)!;
  const body = {
    project_key: m.project_key,
    name: m.name,
    kind: m.kind,
    config: change.config ?? m.config,
    slots: m.slots,
    sort: change.sort ?? m.sort,
    hourly_price_usd: m.hourly_price_usd,
    weekly_cap_usd: m.weekly_cap_usd,
    expected_version: m.version,
    idempotency_key: randomUUID(),
  };
  const answer = await page.evaluate(
    async ([path, body]) => {
      const response = await fetch(path, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-docket-csrf': /docket_csrf[^=]*=([^;]+)/.exec(document.cookie)![1]!,
        },
        body,
      });
      return { ok: response.ok, text: await response.text() };
    },
    [`/api/worker-machines/${m.id}`, JSON.stringify(body)] as const,
  );
  expect(answer.ok, answer.text).toBe(true);
}

/** No sideways scroll, no clipped button, axe clean in both themes. */
async function fits(page: Page, name: string) {
  for (const [width, size] of [
    [1440, 1],
    [1440, 1.25],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const found = await page.evaluate((size) => {
      const root = document.querySelector<HTMLElement>('[data-worker-settings]')!;
      root.style.fontSize = size === 1 ? '' : `${size}em`;
      const cut = [...root.querySelectorAll('button, select, input')].filter((el) => {
        const own = el.getBoundingClientRect();
        const box = (el.closest('[data-ws-section]') ?? root).getBoundingClientRect();
        return own.right > box.right + 1 || el.scrollWidth > el.clientWidth + 1;
      });
      return {
        page: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        cut: cut.map((el) => el.getAttribute('aria-label') ?? el.textContent),
      };
    }, size);
    expect(found, `${name} at ${width} px, text ${size}`).toEqual({ page: 0, cut: [] });
  }
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('[data-worker-settings]')!.style.fontSize = '';
  });
  await expectAxeClean(page, `DKT-454 ${name}`);
}

async function openSettings(page: Page) {
  await page.goto('/settings#workers');
  await expect(page.getByRole('tab', { name: 'Workers' })).toHaveAttribute('aria-selected', 'true');
  await expect(region(page, /^Workers for /)).toBeVisible();
}
async function save(page: Page) {
  await page.getByRole('button', { name: 'Save worker settings' }).click();
  await expect(page.getByText('Worker settings saved.')).toBeVisible();
}
const choose = (field: Locator, value: string) => field.selectOption(value);

test('Settings > Workers: settings, machines, agents, cost and sign-ins', async ({
  ownerPage: page,
}) => {
  test.setTimeout(600_000);
  const agent = await connectAgent('codex');
  const host = runner(page);
  const call = async (tool: string, args: object) => {
    const answer = await agent.call(tool, args as Record<string, unknown>);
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

  try {
    await page.context().addInitScript((key) => sessionStorage.setItem('docket.scope', key), KEY);
    await page.goto('/agents');
    // Only this test's tickets are Ready.
    const seeded = (await read(page)).waiting.map((wait) => wait.item_id);
    if (seeded.length) await ownerStatus('planning', ...seeded);
    await host.beat();

    await test.step('who starts workers, how many, own starts and memory save and show on Agents', async () => {
      await expect(region(page, 'Workers')).toContainText(`Who starts workers for ${KEY}: Orca`);
      await page.getByRole('link', { name: 'Open Settings' }).click();
      await expect(page).toHaveURL(/\/settings#workers$/);
      await openSettings(page);
      await fits(page, 'before any change');
      const first = region(page, /^Workers for /);
      await choose(first.getByLabel('Who starts workers'), 'docket');
      // The sample's open runs count too, so the total leaves room for this test's starts.
      await first.getByLabel('Workers at once').fill('20');
      await choose(first.getByLabel('Your own starts'), 'within_caps');
      await choose(first.getByLabel('Wait when free memory is under'), '2048');
      await expect(first).toContainText('4 per epic');
      await choose(region(page, 'Agents by role').getByLabel('Implementer agent'), 'Codex');
      await save(page);
      await page.reload();
      await openSettings(page);
      await expect(first.getByLabel('Who starts workers')).toHaveValue('docket');
      await expect(first.getByLabel('Workers at once')).toHaveValue('20');
      await expect(first.getByLabel('Your own starts')).toHaveValue('within_caps');
      await expect(first.getByLabel('Wait when free memory is under')).toHaveValue('2048');
      // Agents shows the switch: Docket starts this project's workers, so its Hold is offered.
      await page.goto('/agents');
      await expect(region(page, 'Workers')).not.toContainText('Who starts workers for');
      await expect(
        page.getByRole('checkbox', { name: `Hold new starts for ${KEY}` }),
      ).toBeVisible();
      // A hold set on Agents stays through a save here.
      await page.getByRole('checkbox', { name: `Hold new starts for ${KEY}` }).check();
      await expect
        .poll(
          async () =>
            (await (await page.request.get(`/api/projects/${KEY}/worker-settings`)).json()).settings
              .held,
        )
        .toBe(true);
      await openSettings(page);
      await expect(first).toContainText('New starts are held. Release them on Agents.');
      await choose(first.getByLabel('Wait when free memory is under'), '');
      await save(page);
      const after = await (await page.request.get(`/api/projects/${KEY}/worker-settings`)).json();
      expect(after.settings).toMatchObject({ held: true, memory_threshold_mb: null });
      await page.goto('/agents');
      await page.getByRole('checkbox', { name: `Hold new starts for ${KEY}` }).uncheck();
      await expect
        .poll(
          async () =>
            (await (await page.request.get(`/api/projects/${KEY}/worker-settings`)).json()).settings
              .held,
        )
        .toBe(false);
    });

    await test.step('add and edit an SSH machine and a box provider, each with its state', async () => {
      await openSettings(page);
      await page.getByRole('button', { name: 'Add a machine…' }).click();
      let dialog = page.getByRole('dialog', { name: 'Add a machine' });
      await choose(dialog.getByLabel('Kind'), 'ssh');
      await dialog.getByLabel('Name').fill('Home server');
      await dialog.getByLabel('Working folder').fill('/srv/work');
      await dialog.getByLabel('Slots').fill('1');
      // DKT-796: a target the runner's placement() refuses is refused here, with why.
      await dialog.getByLabel('SSH target').fill('me@homebox');
      await dialog.getByRole('button', { name: 'Add machine' }).click();
      await expect(dialog.getByRole('alert')).toHaveText(SSH_TARGET_WORDS);
      await expectAxeClean(page, 'DKT-796 SSH editor, target refused');
      await shoot(page, 'dkt796-ssh-refused');
      await dialog.getByLabel('SSH target').fill('homebox');
      await dialog.getByRole('button', { name: 'Add machine' }).click();
      await expect(dialog).toBeHidden();
      await expect(machineRow(page, 'Home server')).toContainText('SSH · homebox · /srv/work');
      await expect(machineRow(page, 'Home server')).toContainText('Not checked yet');

      await machineRow(page, 'Home server')
        .getByRole('button', { name: 'Edit Home server' })
        .click();
      dialog = page.getByRole('dialog', { name: 'Edit Home server' });
      await dialog.getByLabel('Working folder').fill('/srv/docket');
      await dialog.getByLabel('Slots').fill('2');
      await dialog.getByRole('button', { name: 'Save machine' }).click();
      await expect(dialog).toBeHidden();
      await expect(machineRow(page, 'Home server')).toContainText('SSH · homebox · /srv/docket');

      await page.getByRole('button', { name: 'Add a machine…' }).click();
      dialog = page.getByRole('dialog', { name: 'Add a machine' });
      await choose(dialog.getByLabel('Kind'), 'box');
      await dialog.getByLabel('Name').fill('Namespace');
      await dialog.getByLabel('Provider').fill('namespace');
      await dialog.getByLabel('Create command').fill('nsc create --bare');
      await dialog.getByLabel('Reach command').fill('nsc ssh');
      await dialog.getByLabel('List command').fill('nsc list -o json');
      await dialog.getByLabel('Delete command').fill('nsc destroy');
      await dialog.getByLabel('Slots').fill('2');
      await dialog.getByLabel('Hourly price in dollars').fill('0.25');
      await dialog.getByLabel('Weekly cap in dollars').fill('20');
      // DKT-794: no worker starts on a box without its SSH target and working folder.
      await dialog.getByRole('button', { name: 'Add machine' }).click();
      await expect(dialog.getByRole('alert')).toHaveText(
        'A box provider needs its SSH target and working folder: without them no worker can start on its boxes.',
      );
      await expectAxeClean(page, 'DKT-794 box editor, target and working folder missing');
      await shoot(page, 'dkt794-box-missing');
      await dialog.getByLabel('SSH target').fill('{name}.boxes.example');
      await dialog.getByLabel('Working folder').fill('/srv/workers');
      await expect(dialog.getByLabel('SSH target')).toHaveAccessibleDescription(
        /Write \{name\} where the box's name goes: Docket puts in each box's own name/,
      );
      await expectAxeClean(page, 'DKT-794 box editor filled by hand');
      await shoot(page, 'dkt794-box-editor');
      await dialog.getByRole('button', { name: 'Add machine' }).click();
      await expect(dialog).toBeHidden();
      // Saved as box-loop reads them: config.target and config.work_dir.
      expect((await read(page)).machines.find((m) => m.name === 'Namespace')?.config).toMatchObject(
        { target: '{name}.boxes.example', work_dir: '/srv/workers' },
      );
      await expect(machineRow(page, 'Namespace')).toContainText(
        'Cloud boxes · namespace · $0.25 an hour',
      );
      await expect(machineRow(page, 'Namespace')).toContainText('Not checked yet');
      await machineRow(page, 'Namespace').getByRole('button', { name: 'Edit Namespace' }).click();
      dialog = page.getByRole('dialog', { name: 'Edit Namespace' });
      await expect(dialog.getByLabel('List command')).toHaveValue('nsc list -o json');
      await expect(dialog.getByLabel('SSH target')).toHaveValue('{name}.boxes.example');
      await expect(dialog.getByLabel('Working folder')).toHaveValue('/srv/workers');
      await dialog.getByLabel('Slots').fill('3');
      await dialog.getByRole('button', { name: 'Save machine' }).click();
      await expect(dialog).toBeHidden();
      // Cells after the row header: kind, slots, state, actions.
      await expect(machineRow(page, 'Namespace').getByRole('cell').nth(1)).toHaveText('3');

      // The runner reports the SSH machine working, then not working with no reason.
      await host.beat({ 'Home server': 'ready' });
      await expect(machineRow(page, 'Home server')).toContainText('Working', { timeout: 30_000 });
      await host.beat({ 'Home server': 'unavailable' });
      await expect(machineRow(page, 'Home server')).toContainText(
        'Not working: the runner gave no reason.',
        { timeout: 30_000 },
      );
      // DKT-757: the runner's idle check says why, and memory it couldn't read is unknown.
      const down = (reason: string) => ({ state: 'unavailable', reason, memory: null });
      await host.beat({
        'Home server': down("Can't reach homebox over SSH."),
        Namespace: down("The box provider Namespace's list command failed. Error: not signed in."),
      });
      await expect(machineRow(page, 'Home server')).toContainText(
        "Not working: can't reach homebox over SSH.",
        { timeout: 30_000 },
      );
      await expect(machineRow(page, 'Home server')).toContainText('Memory unknown');
      await expect(machineRow(page, 'Namespace')).toContainText(
        "Not working: the box provider Namespace's list command failed. Error: not signed in.",
      );
      await expect(page.getByRole('region', { name: 'Machines', exact: true })).toContainText(
        'The runner checks a machine when it starts and when you change the machine.',
      );
      await fits(page, "machines with the runner's reasons");
      await shoot(page, 'dkt757-machines');
      // DKT-796: an SSH machine saved through the route with a target the runner can't use says
      // so, in the list in place of the runner's vague words, and in its editor.
      await putMachine(page, 'Home server', {
        config: { target: 'me@homebox', work_dir: '/srv/docket' },
      });
      await host.beat({ 'Home server': down("The runner couldn't check me@homebox.") });
      await openSettings(page);
      await expect(machineRow(page, 'Home server')).toContainText(
        "Not working: its SSH target can't be used. Edit the machine to fix it.",
        { timeout: 30_000 },
      );
      await machineRow(page, 'Home server')
        .getByRole('button', { name: 'Edit Home server' })
        .click();
      dialog = page.getByRole('dialog', { name: 'Edit Home server' });
      await expect(dialog).toContainText(
        "This SSH machine's SSH target can't be used, so no worker can start on it. Change it and save.",
      );
      await expectAxeClean(page, 'DKT-796 saved SSH machine with an unusable target');
      await shoot(page, 'dkt796-ssh-saved');
      await dialog.getByLabel('SSH target').fill('homebox');
      await dialog.getByRole('button', { name: 'Save machine' }).click();
      await expect(dialog).toBeHidden();
      await expect(machineRow(page, 'Home server')).not.toContainText("can't be used");
      await host.beat({ 'Home server': 'ready', Namespace: { state: 'ready', memory: null } });
      await expect(machineRow(page, 'Home server')).toContainText('Working', { timeout: 30_000 });
      // With the boxes first in the order (the screen has no reorder: known gap 5), starts go
      // there, and three of them fail.
      for (const name of ['This PC', 'Home server']) await moveLast(page, name);
      const tickets = [
        await ticket('First box'),
        await ticket('Second box'),
        await ticket('Third box'),
      ];
      await ownerReady(...tickets);
      await host.fail(tickets, 'Agent could not start');
      await expect
        .poll(
          async () =>
            (await read(page)).machines.find((m) => m.name === 'Namespace')?.health?.state,
        )
        .toBe('not_working');
      await openSettings(page);
      await expect(machineRow(page, 'Namespace')).toContainText(
        'Not working: agent could not start',
      );
      await fits(page, 'machines with each state');
    });

    await test.step('agents by role, the cloud cap, cost this week and sign-ins save and show', async () => {
      await openSettings(page);
      const roles = region(page, 'Agents by role');
      await choose(roles.getByLabel('Exact-head reviewer agent'), 'Claude');
      await roles.getByText('Readiness verifier, planner, investigator').click();
      await choose(roles.getByLabel('Planner agent'), 'Gemini');
      await expect(roles).toContainText('Then, on a usage limit');
      const signIns = region(page, 'Sign-ins for other machines');
      await expect(signIns.getByLabel('Codex sign-in on other machines')).toBeVisible();
      await choose(signIns.getByLabel('Claude sign-in on other machines'), 'copy_from_this_pc');
      await expect(signIns.getByText(WARNING)).toBeVisible();
      await expect(signIns.getByLabel('Gemini sign-in on other machines')).toHaveCount(0);
      await expect(signIns.locator('[data-sign-in="Gemini"]')).toContainText(
        'Signed in on that machine',
      );
      await save(page);
      const saved = (await (await page.request.get(`/api/projects/${KEY}/worker-settings`)).json())
        .settings;
      expect(saved.role_agents).toMatchObject({
        implementer: 'Codex',
        reviewer: 'Claude',
        planner: 'Gemini',
      });
      expect(saved.remote_sign_in).toMatchObject({ Claude: 'copy_from_this_pc' });

      const spending = region(page, 'Cloud spending');
      await expect(spending).toContainText('of $20.00 a week');
      await spending.getByLabel('Namespace weekly cap in dollars').fill('25');
      await spending.getByRole('button', { name: 'Save cap for Namespace' }).click();
      await expect(spending).toContainText('of $25.00 a week');
      await expect
        .poll(
          async () =>
            (await read(page)).machines.find((m) => m.name === 'Namespace')?.weekly_cap_usd,
        )
        .toBe(25);
      // The failed boxes reported no tokens: their cost says so, and estimates are not bills.
      await expect(spending).toContainText('No epic');
      await expect(spending).toContainText('Tokens not reported');
      await expect(spending).toContainText('Estimates are not bills.');

      // The GitHub token: not known before the runner says, then not saved, then saved.
      const github = signIns.locator('[data-github-token]');
      await expect(github).toContainText('Not known yet');
      await host.beat({}, 'DKT');
      await page.reload();
      await expect(github).toContainText('No token saved', { timeout: 30_000 });
      await expect(github).toContainText(`-Action GitHubToken -Project ${KEY}`);
      await host.beat({}, `DKT,${KEY}`);
      await page.reload();
      await expect(github).toContainText('Token saved on this PC', { timeout: 30_000 });
      await expect(page.locator('body')).not.toContainText('ghp_');
      await fits(page, 'saved, with sign-ins and cost');
    });
  } finally {
    await agent.close();
  }
});

test('Settings > Workers: Fill from a preset (DKT-787)', async ({ ownerPage: page }) => {
  // The shipped providers.json, as the runner sends it: the heartbeat's presets header.
  const file = JSON.parse(
    readFileSync(new URL('../../tools/docket-chats/providers.json', import.meta.url), 'utf8'),
  ) as Record<
    string,
    { slots: number; hourly_price_usd: number; weekly_cap_usd: number; config: object }
  >;
  const shipped = Object.entries(file).map(([name, { config, ...rest }]) => ({
    name,
    ...config,
    ...rest,
  }));
  // As the runner sends a preset whose providers.json held a --token=… argument.
  const masked = { ...shipped[0]!, name: 'leaky', create: ['devbox', 'create', '[masked secret]'] };
  const presets = [...shipped, masked];
  const sent = await page.request.post('/agent/workers/heartbeat', {
    maxRetries,
    data: { idempotency_key: randomUUID(), runner_id: 'dkt787', machines: [], workers: [] },
    headers: {
      'x-docket-host-capability': HOST_KEY,
      'x-docket-runner-box-presets': Buffer.from(JSON.stringify(presets)).toString('base64url'),
    },
  });
  expect(sent.status(), await sent.text()).toBe(200);
  await page.context().addInitScript((key) => sessionStorage.setItem('docket.scope', key), KEY);
  await openSettings(page);
  await page.getByRole('button', { name: 'Add a machine…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a machine' });
  await choose(dialog.getByLabel('Kind'), 'box');
  // Escape closes the menu, not the dialog.
  await dialog.getByRole('button', { name: 'Fill from a preset' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('menu')).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Fill from a preset' }).click();
  const menu = dialog.getByRole('menu', { name: 'Presets' });
  await expect(menu.getByRole('menuitem', { name: /namespace/ })).toBeFocused();
  // A preset whose value the runner masked is listed with its reason, and can't be filled.
  const leaky = menu.getByRole('menuitem', { name: /leaky/ });
  await expect(leaky).toHaveAttribute('aria-disabled', 'true');
  await expect(leaky).toContainText(
    'providers.json has a secret-shaped value in create: remove it there.',
  );
  await expectAxeClean(page, 'DKT-787 preset menu open');
  await shoot(page, 'dkt787-preset-menu');
  await menu.getByRole('menuitem', { name: /namespace/ }).click();
  await expect(dialog.getByLabel('Provider')).toHaveValue('namespace');
  await expect(dialog.getByLabel('Reach command')).toHaveValue('devbox configure-ssh {name}');
  await expect(dialog.getByLabel('Weekly cap in dollars')).toHaveValue('20');
  await expect(dialog.getByRole('status')).toContainText('Nothing is saved until Add machine.');
  await dialog.getByLabel('Name').fill('Namespace from preset');
  await expectAxeClean(page, 'DKT-787 filled from a preset');
  await shoot(page, 'dkt787-preset-filled');
  // Nothing was saved by the fill.
  expect((await read(page)).machines.some((m) => m.name === 'Namespace from preset')).toBe(false);
  await dialog.getByRole('button', { name: 'Add machine' }).click();
  await expect(dialog).toBeHidden();
  const added = (await read(page)).machines.find((m) => m.name === 'Namespace from preset')!;
  // The preset's config, target and work_dir included: box-loop's check passes on it.
  expect(added.config).toEqual(file.namespace!.config);
  expect(added).toMatchObject({
    kind: 'box',
    slots: 3,
    hourly_price_usd: 0.24,
    weekly_cap_usd: 20,
  });
});
