import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';
// @ts-expect-error The runner module is plain JavaScript and has no declaration file.
import { startAgent } from '../../tools/docket-chats/lib/acp-client.mjs';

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
      prompt: [{ type: 'text', text: 'Read a file' }],
    });
  } finally {
    await fakeAgent.close();
  }
  const toolLine = updates.find((update) => update.kind === 'line')?.text;
  const reply = updates
    .filter((update) => update.kind !== 'line')
    .map((update) => update.text)
    .join('');
  expect(toolLine).toBe('\nused tool Read file\n');
  expect(reply).toBe('Hello world');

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
      {
        ...message(
          chat.id,
          'cm_5',
          'agent',
          'text',
          `${reply}\n\nHere is the **answer**.\n\n\`\`\`ts\nconst ${'veryLongIdentifier'.repeat(6)} = 1;\n\`\`\`\n\n| Long heading | Wide column |\n| --- | --- |\n| ${'wideCell'.repeat(8)} | value |\n\n| Finding | Next step | Record |\n| --- | --- | --- |\n| The planner reviewed the last owner note and found the requested change. | A shorter answer keeps the record readable inside the chat panel. | The linked ticket holds the complete result for later review. |`,
          5,
        ),
        turn_started_at: '2026-12-12T00:59:00Z',
        turn_ended_at: '2026-12-12T01:00:05Z',
        turn_state: 'done',
        turn_first_agent_message_id: 'cm_3',
        turn_agent: 'fake-agent',
      },
      message(chat.id, 'cm_4', 'agent', 'line', toolLine!, 4),
      message(chat.id, 'cm_3', 'agent', 'line', toolLine!, 3),
    ],
    cards: [
      {
        kind: 'question',
        record_id: 'q_fake',
        title: 'Pick one option',
        href: `/items/${id}`,
        source_message_id: null,
        turn_id: 'ct_1',
        event_seq: 1,
        state: 'answered',
        answer: `Yes, ${'a long typed answer '.repeat(10)}`,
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
  await expect(log.locator('.chat-turn-work summary > b')).toHaveText('Planner');
  await expect(log.locator('.chat-turn-work .chat-work-line')).toHaveCount(2);
  await expect(log.getByText(/You answered:/)).toBeVisible();
  const answer = log.locator('.chat-record-answer');
  await expect(answer).toContainText('Yes');
  await expect(log.getByRole('region', { name: 'Reply table' })).toHaveAttribute('tabindex', '0');
  const planningTable = log.locator('table').nth(1);
  expect(
    await planningTable.evaluate(
      (table) => table.getBoundingClientRect().width <= table.parentElement!.clientWidth + 1,
    ),
  ).toBe(true);
  expect(
    await planningTable
      .locator('td')
      .first()
      .evaluate((cell) => cell.getBoundingClientRect().height > 42),
  ).toBe(true);
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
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
  await expect(panel.locator('.chat-turn-work summary > b')).toHaveText('Advisor');
  await expect(panel.locator('.chat-turn-work summary > span')).toHaveText(/^worked for \d/);
  await expect(panel.locator('.chat-turn-work .chat-work-line')).toHaveCount(2);
  const tableRegion = panel.getByRole('region', { name: 'Reply table' });
  expect(await tableRegion.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
    true,
  );
  await tableRegion.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => tableRegion.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await tableRegion.evaluate((element) => {
    element.scrollLeft = 0;
    element.blur();
  });
  await panel.getByRole('region', { name: 'Chat messages' }).evaluate((element) => {
    element.scrollTop = 0;
  });
  await panel.locator('table').nth(1).scrollIntoViewIfNeeded();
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
