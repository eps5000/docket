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
    if (state === 'replying') {
      await expect(page.getByText('A partial answer')).toBeVisible();
      response = {
        ...response,
        messages: [{ ...(response.messages[0] as object), body: 'A partial answer grows' }],
      };
      await expect.poll(() => streamRequested).toBe(true);
      releaseStream?.();
      await expect(page.getByText('A partial answer grows')).toBeVisible();
    }
    await expectAxeClean(page, `epic chat ${state}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    expect(remote, `remote requests during ${state}`).toEqual([]);
  }
});
