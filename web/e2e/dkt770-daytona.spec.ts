import { readFileSync } from 'node:fs';
import type { RouteResult } from '@docket/shared';
import {
  test,
  expect,
  expectAxeClean,
  setTheme,
  useSeededContainer,
  resetSeededContainer,
} from './fixtures';
// The browser job collects specs before shared/dist exists.
import { SUGGESTED_BOX_SETUP } from '../../shared/src/box-setup';

useSeededContainer();
test.use({ viewport: { width: 1440, height: 900 } });
test.afterAll(() => resetSeededContainer());

test('Daytona account and project sandboxes', async ({ ownerPage: page }, info) => {
  test.slow();
  await page.addInitScript(() => sessionStorage.setItem('docket.scope', 'RCP'));
  const dialog = page.getByRole('dialog');
  const field = (name: string) => dialog.getByLabel(name, { exact: true });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  async function check(state: string) {
    await expectAxeClean(page, 'Daytona ' + state);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      expect(
        await dialog.evaluate(
          (el) =>
            el.scrollHeight <= el.clientHeight + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.getBoundingClientRect().bottom <= innerHeight,
        ),
      ).toBe(true);
      await info.attach(state + '-' + theme, {
        body: await page.screenshot({
          path: process.env.DOCKET_E2E_SCREENSHOTS
            ? process.env.DOCKET_E2E_SCREENSHOTS + '/dkt770-' + state + '-' + theme + '.png'
            : undefined,
        }),
        contentType: 'image/png',
      });
    }
  }
  async function add(accepted?: boolean) {
    const status =
      accepted === undefined ? {} : { daytona: { saved_at: '2026-12-15T09:12:00.000Z', accepted } };
    // Simulate only runner facts. Both owner saves and reloads hit the real routes.
    const preset = JSON.parse(
      readFileSync(new URL('../../tools/docket-chats/providers.json', import.meta.url), 'utf8'),
    ).daytona.config;
    await page.unroute('**/api/workers?*');
    await page.route('**/api/workers?*', async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as RouteResult<'workers.list'>;
      if (!json.machines.some((m) => m.kind === 'local'))
        json.machines.push({
          id: 'wm_local770',
          project_key: null,
          name: 'This PC',
          kind: 'local',
          config: {},
          slots: null,
          sort: 0,
          hourly_price_usd: null,
          weekly_cap_usd: null,
          state: 'ready',
          facts: {},
          last_seen: null,
          version: 1,
        });
      const local = json.machines.find((m) => m.kind === 'local')!;
      local.facts.provider_keys = status;
      local.facts.box_presets = [{ name: 'daytona', ...preset }];
      await route.fulfill({ response, json });
    });
    if (accepted === undefined) await page.goto('/settings#workers');
    else await page.reload();
    await page.getByRole('button', { name: 'Add a machine…' }).click();
    await field('Kind').selectOption('box');
    await expect(field('Provider')).toHaveValue('');
    if (accepted === undefined) {
      await expect(dialog.getByRole('button', { name: 'Add machine' })).toBeDisabled();
      await check('new');
    }
    await field('Name').fill('Cloud');
    await field('Provider').fill('daytona');
    await expect(dialog.getByText(/save-provider-key daytona/)).toBeVisible();
    await expect(dialog.locator('input[type=password]')).toHaveCount(0);
  }
  await add();
  await expect(dialog).toContainText('No key saved');
  await check('nokey');
  await dialog.getByText('Cancel').click();
  await add(false);
  await expect(dialog).toContainText("didn't accept");
  await check('badkey');
  await dialog.getByText('Cancel').click();
  await add(true);
  await expect(dialog).toContainText('Key saved');
  await expect(save).toBeDisabled();
  await expect(dialog).toContainText('Save needs');
  const entries = {
    'Total vCPU': '100',
    'Total memory (GiB)': '200',
    'Total disk (GiB)': '300',
    'Sandboxes at once': '3',
    'Weekly budget (USD)': '20',
    vCPU: '8',
    'Memory (GiB)': '16',
    'Disk (GiB)': '10',
    'Delete after stopped': '24',
    Region: 'us',
  };
  for (const name of [...Object.keys(entries), 'Setup command', 'Dockerfile (optional)'])
    await expect(field(name)).toHaveValue('');
  await check('empty');
  await expect.soft(save).toHaveAccessibleDescription(/Save needs.*account limits/);
  await expect.soft(field('Delete after stopped')).toHaveAccessibleDescription(/unpushed work/);
  await expect.soft(field('Setup command')).toHaveAccessibleDescription(/Node 22/);
  await expect.soft(field('Dockerfile (optional)')).toHaveAccessibleDescription(/create snapshots/);
  await expect.soft(field('Stop after idle (min)')).toHaveAccessibleDescription(/idle sandbox/);
  for (const [name, value] of Object.entries(entries)) await field(name).fill(value);
  await dialog.getByText("Insert Docket's suggested setup").click();
  const setup = field('Setup command');
  await expect(setup).toHaveValue(SUGGESTED_BOX_SETUP);
  // Check the promised toolchain independently of the shared command text.
  const inserted = await setup.inputValue();
  for (const tool of [
    'node-v22.',
    'pnpm@',
    'git',
    '@openai/codex',
    '@anthropic-ai/claude-code',
    'powershell',
    'docker-ce',
    'docker-buildx-plugin',
  ])
    expect(inserted).toContain(tool);
  await expect(dialog).toContainText('USD 0.66');
  await expect(dialog).toContainText('12 at once');
  await check('ready');
  await field('Total vCPU').fill('10');
  await expect(dialog).toContainText('Too big for Tier 1');
  await expect(save).toBeDisabled();
  await check('tier1');
  const sizeFields = ['vCPU', 'Memory (GiB)', 'Disk (GiB)'];
  const reason = await dialog.getByRole('alert').getAttribute('id');
  const links = await Promise.all(
    sizeFields.map((name) =>
      field(name).evaluate((input) => ({
        invalid: input.getAttribute('aria-invalid'),
        description: input.getAttribute('aria-describedby'),
      })),
    ),
  );
  expect(links).toEqual(
    sizeFields.map(() => ({ invalid: 'true', description: expect.any(String) })),
  );
  expect(reason).toBeTruthy();
  for (const name of sizeFields) {
    await expect(field(name)).toHaveAttribute('aria-describedby', reason!);
    await expect(field(name)).toHaveAccessibleDescription(
      /Too big for Tier 1.*4 vCPU.*8 GiB.*10 GiB/,
    );
  }
  await expect(save).toHaveAccessibleDescription(/Too big for Tier 1/);
  await field('Total vCPU').fill('100');
  for (const name of sizeFields) {
    await expect(field(name)).not.toHaveAttribute('aria-invalid', 'true');
    await expect(field(name)).toHaveAccessibleDescription(/per-sandbox limit/);
  }
  await field('Total disk (GiB)').fill('9');
  await expect(save).toBeDisabled();
  await expect(dialog).toContainText("doesn't fit");
  await field('Total disk (GiB)').fill('300');
  await field('Dockerfile (optional)').fill('Dockerfile');
  await expect(dialog).toContainText('create and delete snapshots');
  await check('dockerfile');
  await expect(field('Dockerfile (optional)')).toHaveAccessibleDescription(
    /create and delete snapshots/,
  );
  async function checkDescriptions() {
    const broken = await dialog.evaluate((root) =>
      Array.from(root.querySelectorAll('[aria-describedby]')).flatMap((el) => {
        const ids = el.getAttribute('aria-describedby')!.trim().split(/\s+/);
        return ids.filter(
          (id, index) =>
            ids.indexOf(id) !== index ||
            document.querySelectorAll('#' + CSS.escape(id)).length !== 1,
        );
      }),
    );
    expect.soft(broken).toEqual([]);
  }
  const dockerfile = field('Dockerfile (optional)');
  await dockerfile.fill('../Dockerfile');
  await save.click();
  await expect(dockerfile).toHaveAttribute('aria-invalid', 'true');
  await checkDescriptions();
  // Inspect Chromium's actual accessibility tree, including the order and count of messages.
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument');
    const selector = await dockerfile.evaluate((el) => '#' + CSS.escape(el.id));
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', {
      nodeId,
      fetchRelatives: false,
    });
    const description = String(nodes[0]?.description?.value);
    expect(description).toMatch(
      /^Use a file inside this repository\s+Needs a key that may create and delete snapshots/,
    );
  } finally {
    await cdp.detach();
  }
  await dockerfile.fill('Dockerfile');
  await expect(dockerfile).toHaveAccessibleDescription(
    /^Needs a key that may create and delete snapshots/,
  );
  await field('Delete after stopped').fill('0.001');
  await save.click();
  await expect(field('Delete after stopped')).toHaveAccessibleDescription(
    /whole number of minutes.*unpushed work/,
  );
  await checkDescriptions();
  await field('Delete after stopped').fill('24');
  await field('Per vCPU-hour (USD)').fill('0.06');
  await expect(dialog).toContainText('set by you');
  const times = {
    'Create (min)': '8',
    'Setup (min)': '15',
    'Snapshot (min)': '30',
    'Stop after idle (min)': '45',
    'Archive after (days)': '1',
  };
  for (const [name, value] of Object.entries(times)) {
    await expect(field(name)).toHaveValue(value);
    await field(name).fill(String(Number(value) + 1));
  }
  await field('Available to all projects').check();
  await field('Stop after idle (min)').fill('0');
  await save.click();
  await expect(field('Stop after idle (min)')).toHaveAttribute('aria-invalid', 'true');
  await expect(field('Stop after idle (min)')).toHaveAccessibleDescription(
    /.+Daytona stops an idle sandbox/,
  );
  await checkDescriptions();
  await field('Stop after idle (min)').fill('46');
  await field('Create (min)').fill('0');
  await save.click();
  await expect(field('Create (min)')).toHaveAttribute('aria-invalid', 'true');
  await expect(field('Create (min)')).toHaveAccessibleDescription(/.+/);
  await field('Create (min)').fill('9');
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: 'Edit Cloud' }).click();
  await expect(field('Region')).toHaveValue('us');
  for (const [name, value] of Object.entries(times))
    await expect(field(name)).toHaveValue(String(Number(value) + 1));
  await expect(field('vCPU')).toHaveValue('8');
  await expect(dialog).toContainText(/Shared by (RCP, DOC|DOC, RCP)/);
  await check('shared');
  await dialog.getByText('Cancel').click();
  const project = page.locator('.ws-project select');
  const other = await project
    .locator('option')
    .evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value).find((k) => k !== 'RCP'),
    );
  expect(other).toBeTruthy();
  // A sandbox-only edit must not PUT the account and clear provider health.
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/worker-machines/'))
      writes.push(new URL(request.url()).pathname);
  });
  await project.selectOption(other!);
  await page.getByRole('button', { name: 'Edit Cloud' }).click();
  await expect(dialog).toContainText('Sandboxes for ' + other);
  await expect(field('vCPU')).toHaveValue('');
  for (const [name, value] of Object.entries({
    vCPU: '2',
    'Memory (GiB)': '4',
    'Disk (GiB)': '5',
    'Delete after stopped': '1',
    'Setup command': 'echo ready',
  }))
    await field(name).fill(value);
  await expect(dialog).toContainText('12 at once');
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([
    expect.stringMatching(
      new RegExp('^/api/projects/' + other + '/worker-machines/wm_[A-Za-z0-9]+/sandbox$'),
    ),
  ]);
  await project.selectOption('RCP');
  await page.getByRole('button', { name: 'Edit Cloud' }).click();
  await expect(field('vCPU')).toHaveValue('8');

  // Both decimal durations must still be valid after reloading and changing only size.
  await field('Unit').selectOption('hours');
  await field('Delete after stopped').fill('4.1');
  await field('Archive after (days)').fill('0.35');
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: 'Edit Cloud' }).click();
  await expect(field('Delete after stopped')).toHaveValue('4.1');
  await expect(field('Archive after (days)')).toHaveValue('0.35');
  await field('vCPU').fill('7');
  await save.click();
  await expect(dialog).toBeHidden();
});
