import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';
// @ts-expect-error The runner module is plain JavaScript and has no declaration file.
import { startAgent } from '../../tools/docket-chats/lib/acp-client.mjs';

useSeededContainer();

test('answered epic chat records are separate and axe clean in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Answered chat records',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();

  const updates: { text: string; kind?: string }[] = [];
  const fakeAgent = await startAgent(
    {
      command: process.execPath,
      args: [
        fileURLToPath(new URL('../../tools/docket-chats/tests/fake-agent.mjs', import.meta.url)),
      ],
      env: { FAKE_ACP_MODE: 'ok' },
    },
    process.cwd(),
    (_session: string, update: { text: string; kind?: string }) => updates.push(update),
  );
  try {
    const session = await fakeAgent.newSession({ cwd: process.cwd(), mcpServers: [] });
    await fakeAgent.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'Show the answered records' }],
    });
  } finally {
    await fakeAgent.close();
  }
  const reply = updates
    .filter((update) => update.kind !== 'line')
    .map((update) => update.text)
    .join('');
  expect(reply).toBe('Hello world');

  const chat = {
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
  const card = (
    kind: 'question' | 'planning_form',
    recordId: string,
    title: string,
    answer: string,
  ) => ({
    kind,
    record_id: recordId,
    title,
    href: `/items/${id}`,
    source_message_id: null,
    turn_id: 'ct_1',
    event_seq: kind === 'question' ? 1 : 2,
    state: 'answered',
    answer,
  });
  await page.route(`**/api/items/${id}/chat`, (route) =>
    route.fulfill({
      json: {
        chat,
        next_before: null,
        cards_next_after: null,
        messages: [
          {
            id: 'cm_1',
            chat_id: chat.id,
            author: 'agent',
            turn_id: 'ct_1',
            kind: 'text',
            body: reply,
            ref_json: null,
            created_at: '2026-12-12T01:00:01Z',
          },
        ],
        cards: [
          card('question', 'q_answered', 'Do these outcomes match?', 'Confirm outcomes'),
          card('planning_form', 'f_answered', 'Approve this planning set?', 'Approve planning set'),
        ],
      },
    }),
  );
  await page.route(`**/api/chats/${chat.id}/status`, (route) =>
    route.fulfill({
      json: {
        chat,
        unread_count: 0,
        latest_agent_message_id: null,
        default_agent: 'fake-agent',
        runner: {
          version: 'test',
          last_seen_at: new Date().toISOString(),
          agents: [{ name: 'fake-agent', state: 'ready' }],
        },
      },
    }),
  );
  await page.goto(`/items/${id}?tab=chat`);
  const records = page.locator('.chat-record-cards');
  await expect(records.locator('[data-record-id="q_answered"]')).toContainText(
    'Do these outcomes match? — Answer: Confirm outcomes',
  );
  await expect(records.locator('[data-record-id="f_answered"]')).toContainText(
    'Approve this planning set? — Answer: Approve planning set',
  );
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `answered epic chat ${theme}`);
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    const out = process.env.DOCKET_E2E_SCREENSHOTS;
    if (out) {
      mkdirSync(out, { recursive: true });
      await page.screenshot({ path: join(out, `dkt748-epic-${theme}.png`) });
    }
  }
});
