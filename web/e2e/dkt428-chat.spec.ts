import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('epic chat has idle, replying and new states in both themes without remote requests', async ({
  agent,
  ownerPage: page,
}) => {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Chat screen proof',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  expect(
    await page.evaluate(() =>
      performance.getEntriesByType('resource').some((entry) => /ChatView-.*\.js/.test(entry.name)),
    ),
  ).toBe(false);
  const remote: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) remote.push(request.url());
  });
  await page.getByRole('button', { name: 'Start planning' }).click();
  await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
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
    version: 0,
    created_at: '',
    updated_at: '',
  };
  let response = { chat, messages: [] as unknown[], next_before: null as string | null };
  await page.route(`**/api/items/${id}/chat`, (route) => route.fulfill({ json: response }));
  const sent: string[] = [];
  await page.route(`**/api/chats/${chat.id}/messages`, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON() as {
      body: string;
      expected_version: number;
      idempotency_key: string;
    };
    expect(body.expected_version).toBe(response.chat.version);
    expect(body.idempotency_key).toBeTruthy();
    sent.push(body.body);
    const ownerMessage = {
      id: 'cm_owner1',
      chat_id: chat.id,
      author: 'owner',
      kind: 'text',
      body: body.body,
      turn_id: null,
      ref_json: null,
      created_at: '2026-12-12T01:01:00Z',
    };
    response = {
      ...response,
      chat: { ...response.chat, version: response.chat.version + 1 },
      messages: [ownerMessage, ...response.messages],
    };
    return route.fulfill({
      json: {
        mutation_id: 'mut_1',
        chat: response.chat,
        message: ownerMessage,
        turn: {
          id: 'ct_1',
          chat_id: chat.id,
          trigger_json: '{}',
          agent: null,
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
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  const scenarios: Array<[string, typeof response]> = [
    ['new chat', response],
    ['idle', { ...response, chat: { ...chat, status: 'idle', version: 1 } }],
    [
      'replying',
      {
        ...response,
        chat: { ...chat, status: 'running', version: 2 },
        messages: [
          {
            id: 'cm_1',
            chat_id: chat.id,
            author: 'agent',
            kind: 'text',
            body: 'A partial answer',
            turn_id: 'ct_1',
            ref_json: null,
            created_at: '2026-12-12T01:00:00Z',
          },
        ],
      },
    ],
  ];
  for (const [state, next] of scenarios) {
    let releaseStream: (() => void) | undefined;
    let streamRequested = false;
    if (state === 'replying') {
      let fired = false;
      const gate = new Promise<void>((resolve) => {
        releaseStream = resolve;
      });
      await page.route('**/api/stream', async (route) => {
        if (fired) return route.continue();
        streamRequested = true;
        await gate;
        fired = true;
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `event: change\ndata: ${JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] })}\n\n`,
        });
      });
    }
    response = next;
    await page.reload();
    await expect(page.getByRole('region', { name: 'Chat messages' })).toBeVisible();
    const input = page.getByRole('textbox', { name: 'Message the planner' });
    if (state === 'new chat') {
      await input.focus();
      await input.fill('First line');
      await input.press('Shift+Enter');
      await input.type('Second line');
      await expect(input).toHaveValue('First line\nSecond line');
      expect(sent).toEqual([]);
      await input.press('Enter');
      await expect.poll(() => sent).toEqual(['First line\nSecond line']);
      await expect(page.getByText('First line\nSecond line')).toBeVisible();
      await expect(input).toBeFocused();
    }
    if (state === 'replying') {
      await expect(page.getByText('A partial answer')).toBeVisible();
      await input.focus();
      response = {
        ...response,
        messages: [{ ...(response.messages[0] as object), body: 'A partial answer grows' }],
      };
      await expect.poll(() => streamRequested).toBe(true);
      releaseStream?.();
      await expect(page.getByText('A partial answer grows')).toBeVisible();
      await expect(input).toBeFocused();
    }
    await expectAxeClean(page, `epic chat ${state}`);
    const fit = await page.evaluate(() => ({
      pageWidth: document.documentElement.scrollWidth,
      pageHeight: document.documentElement.scrollHeight,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      chatScrolls: document.querySelector('.chat-log')!.scrollHeight >
        document.querySelector('.chat-log')!.clientHeight,
    }));
    expect(fit.pageWidth, `${state} horizontal fit`).toBeLessThanOrEqual(fit.viewportWidth + 1);
    expect(fit.pageHeight, `${state} vertical fit`).toBeLessThanOrEqual(fit.viewportHeight + 1);
    expect(remote, `remote requests during ${state}`).toEqual([]);
  }
});
