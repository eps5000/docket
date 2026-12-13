import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;
const createdAt = (second: number) => `2026-12-12T01:00:${String(second).padStart(2, '0')}Z`;
function message(
  chatId: string,
  id: string,
  author: 'owner' | 'agent',
  kind: 'text' | 'line',
  body: string,
  second: number,
) {
  return {
    id,
    chat_id: chatId,
    author,
    kind,
    body,
    turn_id: author === 'agent' ? 'ct_1' : null,
    ref_json: null,
    created_at: createdAt(second),
  };
}

test('planning chat and Advisor read clearly at 1440x900 in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Readable planning chat proof',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  await page.getByRole('button', { name: 'Start planning' }).click();

  const epicChat = {
    id: `ch_e_${id}`,
    project_key: 'RCP',
    scope: 'epic',
    item_id: id,
    role: 'planner',
    agent: null,
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'idle',
    totals_json: '{}',
    version: 2,
    created_at: '',
    updated_at: '',
  };
  const advisorChat = {
    ...epicChat,
    id: 'ch_a_RCP',
    scope: 'advisor',
    item_id: null,
    role: 'advisor',
  };
  const read = (chat: typeof epicChat | typeof advisorChat) => ({
    chat,
    next_before: null,
    cards_next_after: null,
    messages: [
      message(
        chat.id,
        'cm_5',
        'agent',
        'text',
        'Here is the **answer**.\n\n- First step\n- Second step\n\n[Open the plan](https://example.com).',
        5,
      ),
      message(chat.id, 'cm_4', 'agent', 'line', 'used tool mcp.docket.get_context', 4),
      message(chat.id, 'cm_3', 'agent', 'line', 'used tool mcp.docket.get_item', 3),
      message(chat.id, 'cm_2', 'owner', 'text', 'Keep **my words** exactly.', 2),
    ],
    cards: [
      {
        kind: 'question',
        record_id: 'q_fake',
        title: 'Pick one option',
        href: `/items/${id}`,
        source_message_id: 'cm_2',
        turn_id: 'ct_1',
        event_seq: 1,
        state: 'answered',
        answer: 'Yes',
      },
    ],
  });
  await page.route(`**/api/items/${id}/chat`, (route) => route.fulfill({ json: read(epicChat) }));
  await page.route('**/api/projects/RCP/chats/advisor', (route) =>
    route.fulfill({ json: read(advisorChat) }),
  );
  await page.route(/\/api\/chats\/ch_[ae]_[^/]+\/status$/, (route) => {
    const chat = route.request().url().includes('ch_a_RCP') ? advisorChat : epicChat;
    return route.fulfill({
      json: {
        chat,
        unread_count: 0,
        latest_agent_message_id: null,
        default_agent: 'fake-agent',
        runner: {
          version: 'test',
          last_seen_at: new Date().toISOString(),
          agents: [
            { name: 'fake-agent', state: 'ready' },
            { name: 'other-agent', state: 'ready' },
          ],
        },
      },
    });
  });
  const remote: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) remote.push(request.url());
  });
  await page.goto(`/items/${id}?tab=chat`);
  const log = page.getByRole('region', { name: 'Chat messages' });
  await expect(log.getByText('answer', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Runs on' })).toHaveValue('fake-agent');
  await expect(log.getByText('Used 2 tools')).toBeVisible();
  await expect(log.getByText('Answered: Yes')).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `planning chat ${theme}`);
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    if (out) {
      mkdirSync(out, { recursive: true });
      await page.screenshot({ path: join(out, `dkt544-planning-${theme}.png`) });
    }
  }
  await page.getByRole('button', { name: 'Advisor' }).click();
  const panel = page.getByRole('complementary', { name: /Advisor · RCP/ });
  await expect(panel.getByText('Used 2 tools')).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Advisor chat ${theme}`);
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    if (out) await page.screenshot({ path: join(out, `dkt544-advisor-${theme}.png`) });
  }
  expect(remote).toEqual([]);
});
