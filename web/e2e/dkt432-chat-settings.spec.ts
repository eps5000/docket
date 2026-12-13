import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('Settings Chats fits 1440x900, shows the install command and weekly cost, and passes axe in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/projects/DOC/chat-settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, runner: null } });
  });
  await page.route('**/api/projects/DOC/chats/cost', (route) =>
    route.fulfill({
      json: {
        weeks: [
          {
            week_start: '2026-12-07',
            advisor_usd: 0.25,
            epic_usd: 0.5,
            turns: 3,
            estimated_usd: 0.75,
          },
        ],
      },
    }),
  );
  await page.goto('/settings#chats');
  await expect(page.getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Runner not running')).toBeVisible();
  await expect(
    page.getByText(
      'powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-chats\\manage.ps1 -Action Install',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy command' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Chat cost' })).toBeVisible();
  await expect(page.getByRole('row', { name: /2026-12-07/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Settings Chats ${theme}`);
  }
});

test('Settings Chats lists live agents and saves the complete owner configuration', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let saved: Record<string, unknown> | null = null;
  await page.route('**/api/projects/DOC/chat-settings', async (route) => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        json: { mutation_id: 'mut_settings', settings: { ...saved, version: 2 } },
      });
      return;
    }
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        settings: {
          ...body.settings,
          agent: 'Claude',
          model: 'Sonnet',
          fallback: ['Codex', 'OpenCode'],
          custom_agents: [],
          on_usage_limit: 'next',
          access: 'full',
          wakes_per_hour: 6,
        },
        runner: {
          version: '1.2.3',
          last_seen_at: new Date().toISOString(),
          agents: ['Claude', 'Codex', 'OpenCode'].map((name) => ({
            name,
            state: 'ready',
            starts: true,
            signed_in: true,
          })),
        },
      },
    });
  });
  await page.goto('/settings#chats');
  await expect(page.getByText(/Running · 1\.2\.3/)).toBeVisible();
  await expect(page.getByRole('row', { name: /Claude/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Codex/ })).toBeVisible();
  await page.getByRole('radio', { name: 'Use Codex by default' }).check();
  await page.getByRole('button', { name: 'Add to fallback' }).click();
  await page.getByRole('button', { name: 'Move Claude up' }).click();
  await page.getByLabel('Default model').fill('gpt-test');
  await page.getByLabel('Agent name').fill('Mine');
  await page.getByLabel('ACP start command').fill('my-acp --acp');
  await page.getByRole('button', { name: 'Add an agent' }).click();
  await page.getByLabel('On a usage limit').selectOption('wait');
  await page.getByLabel('Wakes per epic chat, per hour').fill('3');
  await page.getByLabel('What chat agents may do').selectOption('read_docket');
  await page.getByRole('button', { name: 'Save chat settings' }).click();
  await expect
    .poll(() => saved)
    .toMatchObject({
      agent: 'Codex',
      model: 'gpt-test',
      fallback: ['Claude', 'OpenCode'],
      custom_agents: [{ name: 'Mine', command: 'my-acp', args: ['--acp'] }],
      on_usage_limit: 'wait',
      wakes_per_hour: 3,
      access: 'read_docket',
    });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Settings Chats live ${theme}`);
  }
});

test('Settings Chats shows an unavailable reason within 1440x900 and stays axe-clean in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/projects/DOC/chat-settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        runner: {
          version: '1.2.3',
          last_seen_at: new Date().toISOString(),
          agents: [
            {
              name: 'Codex',
              state: 'unavailable',
              starts: false,
              signed_in: false,
              reason: 'codex-acp 2.14.0 needs Node 22.15 or newer; found 22.12',
            },
          ],
        },
      },
    });
  });
  await page.goto('/settings#chats');
  await expect(page.getByRole('row', { name: /Codex.*needs Node 22\.15/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Settings Chats unavailable ${theme}`);
  }
});
