import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;

test('epic and Advisor mentions group, filter, and send references in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Mention proof epic',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const epicId = (created.structured.item as { id: string }).id;
  const chatId = `ch_e_${epicId}`;
  const chat = {
    id: chatId,
    project_key: 'RCP',
    scope: 'epic',
    item_id: epicId,
    role: 'producer',
    agent: 'codex',
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'idle',
    totals_json: '{}',
    version: 1,
    created_at: '',
    updated_at: '',
  };
  let messages: unknown[] = [
    {
      id: 'cm_reply',
      chat_id: chatId,
      author: 'agent',
      kind: 'text',
      body: 'I checked the plan. The next step is to link the project records in the chat.',
      turn_id: 'ct_previous',
      ref_json: null,
      turn_agent: 'Codex',
      turn_model: 'gpt-6',
      turn_state: 'done',
      created_at: '2026-12-15T10:02:00Z',
    },
    {
      id: 'cm_request',
      chat_id: chatId,
      author: 'owner',
      kind: 'text',
      body: 'Please check the plan for this epic and tell me what is next.',
      turn_id: 'ct_previous',
      ref_json: null,
      created_at: '2026-12-15T10:00:00Z',
    },
  ];
  await page.route(`**/api/items/${epicId}/chat`, (route) =>
    route.fulfill({ json: { chat, messages, next_before: null } }),
  );
  await page.route('**/api/projects/RCP/chats/advisor', (route) =>
    route.fulfill({
      json: {
        chat: { ...chat, id: 'ch_a_RCP', scope: 'advisor', item_id: null, role: 'advisor' },
        messages: [
          {
            id: 'cm_advisor_reply',
            chat_id: 'ch_a_RCP',
            author: 'agent',
            kind: 'text',
            body: 'I can help with records across Recipe App.',
            turn_id: 'ct_advisor',
            ref_json: null,
            turn_agent: 'Codex',
            turn_model: 'gpt-6',
            turn_state: 'done',
            created_at: '2026-12-15T10:04:00Z',
          },
          {
            id: 'cm_advisor_ask',
            chat_id: 'ch_a_RCP',
            author: 'owner',
            kind: 'text',
            body: 'What should I review today?',
            turn_id: 'ct_advisor',
            ref_json: null,
            created_at: '2026-12-15T10:03:00Z',
          },
        ],
        next_before: null,
      },
    }),
  );
  await page.route('**/api/chats/*/status', (route) => {
    const id = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({
      json: {
        chat:
          id === chatId ? chat : { ...chat, id, scope: 'advisor', item_id: null, role: 'advisor' },
        unread_count: 0,
        latest_agent_message_id: null,
        default_agent: 'codex',
        runner: {
          version: 'fake',
          agents: [{ name: 'codex', state: 'ready' }],
          last_seen_at: new Date().toISOString(),
        },
      },
    });
  });
  await page.route('**/api/chats/*/mentions**', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q')?.toLowerCase() ?? '';
    const options = {
      code_folder: true,
      files: [
        { kind: 'file', id: 'README.md', label: 'README.md', description: 'project folder' },
        {
          kind: 'file',
          id: 'tools/docket-chats/README.md',
          label: 'README.md',
          description: 'tools/docket-chats',
        },
      ],
      tickets: [{ kind: 'ticket', id: epicId, label: epicId, description: 'Mention proof epic' }],
      documents: [
        {
          kind: 'document',
          id: 'dv_mention',
          label: 'plan.md',
          description: `${epicId}, saved 10:00 AM`,
        },
      ],
    };
    const matches = (item: { label: string; description: string }) =>
      `${item.label} ${item.description}`.toLowerCase().includes(q);
    return route.fulfill({
      json: {
        ...options,
        files: options.files.filter(matches),
        tickets: options.tickets.filter(matches),
        documents: options.documents.filter(matches),
      },
    });
  });
  await page.route(`**/api/chats/${chatId}/messages`, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON() as { body: string; mentions?: unknown[] };
    expect(body.mentions).toEqual([{ kind: 'file', id: 'README.md', token: '@README.md' }]);
    const message = {
      id: 'cm_mention',
      chat_id: chatId,
      author: 'owner',
      kind: 'text',
      body: body.body,
      turn_id: 'ct_mention',
      ref_json: JSON.stringify(body.mentions),
      created_at: '2026-12-15T10:05:00Z',
    };
    messages = [message, ...messages];
    return route.fulfill({
      json: {
        mutation_id: 'mut_mention',
        chat: { ...chat, version: 2, status: 'queued' },
        message,
        turn: {
          id: 'ct_mention',
          chat_id: chatId,
          trigger_json: '{}',
          agent: 'codex',
          model: null,
          state: 'queued',
          wait_reason: null,
          lease_until: null,
          mcp_session_id: null,
          usage_json: null,
          cost_usd: null,
          started_at: null,
          ended_at: null,
          version: 1,
        },
      },
    });
  });
  await page.goto(`/items/${epicId}?tab=chat`);
  const input = page.getByRole('textbox', { name: 'Message the producer' });
  const list = page.getByRole('listbox', { name: 'Files, tickets and documents' });
  const capture = async (name: string) => {
    if (!out) return;
    await mkdir(out, { recursive: true });
    await page.screenshot({ path: join(out, name), animations: 'disabled' });
  };
  const useTheme = async (theme: 'light' | 'dark') => {
    await page.evaluate((value) => localStorage.setItem('docket.theme', value), theme);
    await page.reload();
    await expect(page.locator('body.tl')).toHaveAttribute('data-theme', theme);
  };
  const assertTheme = async (theme: 'light' | 'dark') => {
    await expect(page.locator('body.tl')).toHaveAttribute('data-theme', theme);
  };
  for (const theme of ['light', 'dark'] as const) {
    await useTheme(theme);
    await input.fill('Please check @');
    await expect(list).toBeVisible();
    await expect(list.getByRole('group', { name: 'Files' })).toBeVisible();
    await expect(list.getByRole('group', { name: 'Tickets' })).toBeVisible();
    await expect(list.getByRole('group', { name: 'Documents' })).toBeVisible();
    await assertTheme(theme);
    await expectAxeClean(page, `epic mention ${theme}`, { themes: [theme] });
    await assertTheme(theme);
    await capture(`epic-mention-${theme}.png`);

    await input.fill('Please check @read');
    await expect(list.getByRole('group', { name: 'Files' })).toBeVisible();
    await expect(list.getByRole('group', { name: 'Tickets' })).toHaveCount(0);
    await capture(`filter-mention-${theme}.png`);
    await input.fill('Please check @nonesuch');
    await expect(list.getByText(/Nothing matches/)).toBeVisible();
    await assertTheme(theme);
    await expectAxeClean(page, `no matching mention ${theme}`, { themes: [theme] });
    await assertTheme(theme);
    await capture(`nothing-mention-${theme}.png`);
  }
  await input.press('Escape');
  await expect(list).toBeHidden();
  for (const theme of ['light', 'dark'] as const) {
    await useTheme(theme);
    await page.getByRole('button', { name: 'Advisor' }).click();
    const panel = page.getByRole('complementary', { name: /Advisor · RCP/ });
    const advisorInput = panel.getByRole('textbox', { name: 'Message the advisor' });
    await advisorInput.fill('');
    await advisorInput.fill('Look at @');
    await expect(
      panel.getByRole('listbox', { name: 'Files, tickets and documents' }),
    ).toBeVisible();
    await assertTheme(theme);
    await expectAxeClean(page, `Advisor mention ${theme}`, { themes: [theme] });
    await assertTheme(theme);
    await capture(`advisor-mention-${theme}.png`);
    await panel.getByRole('button', { name: 'Close' }).click();
  }
  await useTheme('dark');
  await input.fill('Please check @');
  await list.getByRole('option', { name: /README.md project folder/ }).click();
  await expect(input).toHaveValue('Please check @README.md ');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Chat messages' }).getByText('Please check @README.md'),
  ).toBeVisible();
  await assertTheme('dark');
  await capture('sent-mention-dark.png');
  await useTheme('light');
  await expect(
    page.getByRole('region', { name: 'Chat messages' }).getByText('Please check @README.md'),
  ).toBeVisible();
  await assertTheme('light');
  await capture('sent-mention-light.png');
});
