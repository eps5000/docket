import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('chat states fit 1440x900 and pass axe in both themes', async ({ agent, ownerPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Status view proof',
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
  const runner = {
    version: 'test',
    last_seen_at: new Date().toISOString(),
    agents: [{ name: 'codex', state: 'ready' }],
  };
  let state: { name: string; status: string; reason?: string; runner: typeof runner | null } = {
    name: 'idle',
    status: 'idle',
    runner,
  };
  await page.route(`**/api/items/${id}/chat`, (route) =>
    route.fulfill({
      json: {
        chat: { ...chat, status: state.status, wait_reason: state.reason ?? null },
        messages: [
          {
            id: 'cm_reply',
            chat_id: chat.id,
            author: 'agent',
            turn_id: null,
            kind: 'text',
            body: 'A stored reply stays visible.',
            ref_json: null,
            created_at: '2026-12-12T10:00:00Z',
          },
        ],
        next_before: null,
      },
    }),
  );
  await page.route(`**/api/chats/${chat.id}/status`, (route) =>
    route.fulfill({
      json: {
        chat: { ...chat, status: state.status, wait_reason: state.reason ?? null },
        unread_count: 0,
        latest_agent_message_id: 'cm_reply',
        runner: state.runner,
        default_agent: 'codex',
      },
    }),
  );
  for (const next of [
    { name: 'idle', status: 'idle', runner },
    { name: 'replying', status: 'running', runner },
    {
      name: 'waiting',
      status: 'waiting',
      reason: 'codex usage limit until 2026-12-13T14:00:00Z',
      runner,
    },
    { name: 'runner off', status: 'queued', runner: null },
  ]) {
    state = next;
    await page.goto(`/items/${id}?tab=chat`);
    await expect(page.getByText('A stored reply stays visible.')).toBeVisible();
    if (next.name === 'runner off')
      await expect(page.getByText("This chat can't run right now")).toBeVisible();
    const fit = await page.evaluate(() => ({
      composerBottom: document.querySelector('.chat-composer')!.getBoundingClientRect().bottom,
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    }));
    expect(fit.composerBottom, `${next.name} composer`).toBeLessThanOrEqual(fit.viewportHeight);
    expect(fit.pageWidth, `${next.name} width`).toBeLessThanOrEqual(fit.viewportWidth + 1);
    await expectAxeClean(page, `${next.name} chat status`);
  }
});

test('unread reply appears on the Chat tab and roll-up, then clears on opening', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Unread proof',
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
    agent: null,
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'idle',
    totals_json: '{}',
    version: 1,
    created_at: '',
    updated_at: '',
  };
  let unread = 1;
  await page.route(`**/api/chats/${chat.id}/status`, (route) =>
    route.fulfill({
      json: {
        chat: { ...chat, version: unread ? 1 : 2 },
        unread_count: unread,
        latest_agent_message_id: 'cm_reply',
        runner: null,
        default_agent: null,
      },
    }),
  );
  await page.route(`**/api/items/${id}/chat`, (route) =>
    route.fulfill({
      json: {
        chat,
        messages: [
          {
            id: 'cm_reply',
            chat_id: chat.id,
            author: 'agent',
            turn_id: null,
            kind: 'text',
            body: 'The new reply',
            ref_json: null,
            created_at: '2026-12-12T10:00:00Z',
          },
        ],
        next_before: null,
      },
    }),
  );
  await page.route(`**/api/chats/${chat.id}/read`, async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      message_id: 'cm_reply',
      expected_version: 1,
    });
    unread = 0;
    await route.fulfill({ json: { chat: { ...chat, version: 2 }, mutation_id: 'mut_read' } });
  });
  await page.goto(`/items/${id}?tab=map`);
  await expect(page.getByRole('tab', { name: 'Chat (1 new reply)' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chat (1 new reply)' })).toHaveText(
    'Chat (1 new reply)',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  await expectAxeClean(page, 'unread epic before opening Chat');
  await page.getByRole('tab', { name: 'Chat (1 new reply)' }).click();
  await expect(page.getByText('The new reply')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chat' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chat (1 new reply)' })).toHaveCount(0);
  const fit = await page.evaluate(() => ({
    composerBottom: document.querySelector('.chat-composer')!.getBoundingClientRect().bottom,
    pageWidth: document.documentElement.scrollWidth,
    viewportHeight: innerHeight,
    viewportWidth: innerWidth,
  }));
  expect(fit.composerBottom).toBeLessThanOrEqual(fit.viewportHeight);
  expect(fit.pageWidth).toBeLessThanOrEqual(fit.viewportWidth + 1);
  await expectAxeClean(page, 'unread epic after opening Chat');
});
