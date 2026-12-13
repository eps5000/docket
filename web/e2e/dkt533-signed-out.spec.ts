import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

const shots = process.env.DOCKET_E2E_SCREENSHOTS;

test('signed-out picker and Settings row fit and pass axe at 1440x900 in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Signed-out display proof',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  const chat = {
    id: `ch_e_${id}`,
    project_key: 'RCP',
    scope: 'epic',
    item_id: id,
    role: 'planner',
    agent: 'Codex',
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'failed',
    wait_reason: 'Claude is signed out. Run claude auth login in PowerShell.',
    retry_turn_id: 'ct_retry',
    totals_json: '{}',
    version: 1,
    created_at: '',
    updated_at: '',
  };
  const runner = {
    version: 'test',
    last_seen_at: new Date().toISOString(),
    agents: [
      {
        name: 'Claude',
        state: 'signed_out',
        starts: true,
        signed_in: false,
        sign_in: 'Run claude auth login in PowerShell.',
      },
      { name: 'Codex', state: 'ready', starts: true, signed_in: true },
    ],
  };
  await page.route(`**/api/items/${id}/chat`, (route) =>
    route.fulfill({ json: { chat, messages: [], next_before: null } }),
  );
  await page.route(`**/api/chats/${chat.id}/status`, (route) =>
    route.fulfill({
      json: {
        chat,
        unread_count: 0,
        latest_agent_message_id: null,
        runner,
        default_agent: 'Codex',
      },
    }),
  );
  await page.goto(`/items/${id}?tab=chat`);
  await expect(page.getByRole('option', { name: /Claude.*signed out/i })).toBeDisabled();
  await expect(page.locator('.chat-status')).toContainText(
    /Claude is signed out.*claude auth login/,
  );
  await expect(page.getByRole('button', { name: 'Retry with selected agent' })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  await expectAxeClean(page, 'signed-out chat picker');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    if (shots) await page.screenshot({ path: join(shots, `dkt533-picker-${theme}.png`) });
  }

  await page.route('**/api/projects/DOC/chat-settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, runner } });
  });
  await page.goto('/settings#chats');
  const row = page.getByRole('row', { name: /Claude.*signed out/i });
  await expect(row).toBeVisible();
  await expect(row.getByText('Run claude auth login in PowerShell.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  await expectAxeClean(page, 'signed-out Settings row');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    if (shots) await page.screenshot({ path: join(shots, `dkt533-settings-${theme}.png`) });
  }
});
