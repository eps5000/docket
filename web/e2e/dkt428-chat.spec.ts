import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('epic chat has idle, replying and new states in both themes without remote requests', async ({ agent, ownerPage: page }) => {
  const created = await agent.call('create_item', {
    project: 'RCP', type: 'Epic', title: 'Chat screen proof', status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  await page.getByRole('button', { name: 'Start planning' }).click();
  const remote: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) remote.push(request.url());
  });
  const chat = { id: `ch_e_${id}`, project_key: 'RCP', scope: 'epic', item_id: id,
    role: 'planner', agent: null, model: null, agent_session_id: null, session_agent: null,
    status: 'idle', totals_json: '{}', version: 0, created_at: '', updated_at: '' };
  let response = { chat, messages: [] as unknown[], next_before: null as string | null };
  await page.route(`**/api/items/${id}/chat`, (route) => route.fulfill({ json: response }));
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  for (const [state, next] of [
    ['new chat', response],
    ['idle', { ...response, chat: { ...chat, status: 'idle', version: 1 } }],
    ['replying', { ...response, chat: { ...chat, status: 'running', version: 2 },
      messages: [{ id: 'cm_1', chat_id: chat.id, author: 'agent', kind: 'text', body: 'A partial answer',
        turn_id: 'ct_1', ref_json: null, created_at: '2026-12-12T01:00:00Z' }] }],
  ] as const) {
    response = next;
    await page.reload();
    await expect(page.getByRole('region', { name: 'Chat messages' })).toBeVisible();
    await expectAxeClean(page, `epic chat ${state}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
    expect(remote, `remote requests during ${state}`).toEqual([]);
  }
});
