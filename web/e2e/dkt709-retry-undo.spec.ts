import { mkdirSync } from 'node:fs';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

const pictures = process.env.DKT709_CAPTURE_DIR;

test('Retry and Undo stay readable and keyboard accessible in epic chat', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const capture = async (name: string, theme: 'light' | 'dark') => {
    if (!pictures) return;
    await setTheme(page, theme);
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}` });
  };
  const chatId = 'ch_e_RCP-2';
  let state: 'interrupted' | 'afterRetry' | 'queued' | 'afterUndo' = 'interrupted';
  let retries = 0;
  let undos = 0;
  const chat = () => ({
    id: chatId,
    project_key: 'RCP',
    scope: 'epic',
    item_id: 'RCP-2',
    role: 'planner',
    agent: 'Codex',
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: state === 'interrupted' ? 'interrupted' : state === 'afterUndo' ? 'idle' : 'queued',
    retry_turn_id: state === 'interrupted' ? 'ct_interrupted' : null,
    wait_reason: null,
    totals_json: '{}',
    cost_usd: null,
    version: state === 'afterUndo' || state === 'afterRetry' ? 4 : 3,
    created_at: '',
    updated_at: '',
  });
  const message = (
    id: string,
    author: 'owner' | 'agent',
    kind: 'text' | 'line',
    body: string,
    turn: string,
    turnState: string,
  ) => ({
    id,
    chat_id: chatId,
    author,
    kind,
    body,
    turn_id: turn,
    ref_json: null,
    created_at:
      id === 'cm_owner'
        ? '2026-12-15T02:00:00Z'
        : id === 'cm_interrupted'
          ? '2026-12-15T02:02:00Z'
          : id === 'cm_waiting'
            ? '2026-12-15T02:03:00Z'
            : '2026-12-15T02:01:00Z',
    turn_state: turnState,
  });
  const messages = () =>
    state === 'queued'
      ? [
          message(
            'cm_waiting',
            'owner',
            'text',
            'Please check the second option before you continue.',
            'ct_waiting',
            'queued',
          ),
          message(
            'cm_old_reply',
            'agent',
            'text',
            'I saved the first option for review.',
            'ct_old',
            'done',
          ),
        ]
      : state === 'afterUndo'
        ? [
            message(
              'cm_old_reply',
              'agent',
              'text',
              'I saved the first option for review.',
              'ct_old',
              'done',
            ),
          ]
        : [
            message(
              'cm_interrupted',
              'agent',
              'line',
              'Interrupted. The agent process ended during the turn.',
              'ct_interrupted',
              'interrupted',
            ),
            message(
              'cm_reply',
              'agent',
              'text',
              'I checked the plan and found two constraints.\n\n- The first needs the owner.\n- The second is ready to build.',
              'ct_interrupted',
              'interrupted',
            ),
            message(
              'cm_owner',
              'owner',
              'text',
              'Please review the plan.',
              'ct_interrupted',
              'interrupted',
            ),
          ];
  await page.route('**/api/items/RCP-2', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.headline = {
      state: 'planning',
      verdict: 'agents_on_it',
      verdict_word: 'Agents on it',
      text: 'The planner is reviewing this epic.',
      detail: 'The conversation is below.',
      owner_rows: [],
      counts: { later: 0, problems: 0, waiting_epics: 0 },
    };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/items/RCP-2/chat', (route) =>
    route.fulfill({
      json: {
        chat: chat(),
        messages: messages(),
        cards: [],
        cards_next_after: null,
        next_before: null,
      },
    }),
  );
  await page.route(`**/api/chats/${chatId}/status`, (route) =>
    route.fulfill({
      json: {
        chat: chat(),
        unread_count: 0,
        runner: {
          version: 'fake',
          last_seen_at: new Date().toISOString(),
          agents: [{ name: 'Codex', state: 'ready' }],
        },
        default_agent: 'Codex',
      },
    }),
  );
  await page.route(`**/api/chats/${chatId}/turns/ct_interrupted/retry`, (route) => {
    retries += 1;
    state = 'afterRetry';
    return route.fulfill({
      json: {
        mutation_id: 'm_retry',
        turn: {
          id: 'ct_new',
          chat_id: chatId,
          trigger_json: '[]',
          agent: 'Codex',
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
  await page.route(`**/api/chats/${chatId}/messages/cm_waiting`, (route) => {
    undos += 1;
    state = 'afterUndo';
    return route.fulfill({
      json: { mutation_id: 'm_undo', deleted: true, message_id: 'cm_waiting' },
    });
  });

  await page.goto('/items/RCP-2?tab=chat');
  const epic = page.locator('.chat-view-epic');
  await expect(page.getByText('The planner is reviewing this epic.')).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(epic.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(
      epic.getByText('Interrupted. The agent process ended during the turn.'),
    ).toHaveCount(1);
    const reply = await epic
      .getByText('I checked the plan and found two constraints.')
      .boundingBox();
    const interruption = await epic
      .getByText('Interrupted. The agent process ended during the turn.')
      .boundingBox();
    const retryBox = await epic.getByRole('button', { name: 'Retry' }).boundingBox();
    expect(reply && interruption && retryBox).toBeTruthy();
    expect(reply!.y).toBeLessThan(interruption!.y);
    expect(Math.abs(retryBox!.y - interruption!.y)).toBeLessThan(16);
    await expectAxeClean(page, `interrupted epic chat ${theme}`);
    await capture(`interrupted-retry-${theme}.png`, theme);
  }
  const retry = epic.getByRole('button', { name: 'Retry' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => retries).toBe(1);
  await expect(retry).toHaveCount(0);
  await expect(epic.getByRole('region', { name: 'Chat messages' })).toBeFocused();

  state = 'queued';
  await page.reload();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(epic.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expectAxeClean(page, `queued epic chat ${theme}`);
    await capture(`waiting-undo-${theme}.png`, theme);
  }
  await epic.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => undos).toBe(1);
  await expect(epic.locator('.chat-owner-text')).toHaveCount(0);
  await expect(epic.getByRole('textbox', { name: 'Message the planner' })).toHaveValue(
    'Please check the second option before you continue.',
  );
  await expect(epic.getByRole('textbox', { name: 'Message the planner' })).toBeFocused();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAxeClean(page, `undone epic chat ${theme}`);
    await capture(`after-undo-${theme}.png`, theme);
  }
});

test('Advisor offers the same Retry and Undo actions in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const capture = async (name: string, theme: 'light' | 'dark') => {
    if (!pictures) return;
    await setTheme(page, theme);
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}` });
  };
  const chatId = 'ch_a_RCP';
  let state: 'interrupted' | 'afterRetry' | 'queued' | 'afterUndo' = 'interrupted';
  let retries = 0;
  let undos = 0;
  const chat = () => ({
    id: chatId,
    project_key: 'RCP',
    scope: 'advisor',
    item_id: null,
    role: 'advisor',
    agent: 'Codex',
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: state === 'interrupted' ? 'interrupted' : state === 'afterUndo' ? 'idle' : 'queued',
    retry_turn_id: state === 'interrupted' ? 'ct_advisor' : null,
    wait_reason: null,
    totals_json: '{}',
    cost_usd: null,
    version: state === 'afterUndo' || state === 'afterRetry' ? 4 : 3,
    created_at: '',
    updated_at: '',
  });
  const messages = () =>
    state === 'queued'
      ? [
          {
            id: 'cm_advisor_waiting',
            chat_id: chatId,
            author: 'owner',
            kind: 'text',
            body: 'Check the project priorities.',
            turn_id: 'ct_waiting',
            turn_state: 'queued',
            ref_json: null,
            created_at: '2026-12-15T02:00:00Z',
          },
          {
            id: 'cm_advisor_old',
            chat_id: chatId,
            author: 'agent',
            kind: 'text',
            body: 'I listed the current project choices.',
            turn_id: 'ct_old',
            turn_state: 'done',
            ref_json: null,
            created_at: '2026-12-15T01:00:00Z',
          },
        ]
      : state === 'afterUndo'
        ? [
            {
              id: 'cm_advisor_old',
              chat_id: chatId,
              author: 'agent',
              kind: 'text',
              body: 'I listed the current project choices.',
              turn_id: 'ct_old',
              turn_state: 'done',
              ref_json: null,
              created_at: '2026-12-15T01:00:00Z',
            },
          ]
        : [
            {
              id: 'cm_advisor_reply',
              chat_id: chatId,
              author: 'agent',
              kind: 'text',
              body: 'I found two priorities for this project.',
              turn_id: 'ct_advisor',
              turn_state: 'interrupted',
              ref_json: null,
              created_at: '2026-12-15T02:01:00Z',
            },
          ];
  await page.route('**/api/projects/RCP/chats/advisor', (route) =>
    route.fulfill({
      json: {
        chat: chat(),
        messages: messages(),
        cards: [],
        cards_next_after: null,
        next_before: null,
      },
    }),
  );
  await page.route(`**/api/chats/${chatId}/status`, (route) =>
    route.fulfill({
      json: {
        chat: chat(),
        unread_count: 0,
        runner: {
          version: 'fake',
          last_seen_at: new Date().toISOString(),
          agents: [{ name: 'Codex', state: 'ready' }],
        },
        default_agent: 'Codex',
      },
    }),
  );
  await page.route(`**/api/chats/${chatId}/turns/ct_advisor/retry`, (route) => {
    retries += 1;
    state = 'afterRetry';
    return route.fulfill({
      json: {
        mutation_id: 'm_advisor_retry',
        turn: {
          id: 'ct_advisor_new',
          chat_id: chatId,
          trigger_json: '[]',
          agent: 'Codex',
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
  await page.route(`**/api/chats/${chatId}/messages/cm_advisor_waiting`, (route) => {
    undos += 1;
    state = 'afterUndo';
    return route.fulfill({
      json: { mutation_id: 'm_advisor_undo', deleted: true, message_id: 'cm_advisor_waiting' },
    });
  });

  const openAdvisor = async () => {
    await page.goto('/work');
    await page.locator('.scopebtn').click();
    await page.getByRole('menuitemradio', { name: 'Recipe App' }).click();
    await page.getByRole('button', { name: 'Advisor' }).click();
    return page.getByRole('complementary', { name: 'Advisor · RCP' });
  };
  let advisor = await openAdvisor();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(advisor.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expectAxeClean(page, `interrupted Advisor ${theme}`);
    await capture(`advisor-interrupted-retry-${theme}.png`, theme);
  }
  await advisor.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => retries).toBe(1);
  await expect(advisor.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(advisor.getByRole('region', { name: 'Chat messages' })).toBeFocused();

  state = 'queued';
  advisor = await openAdvisor();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(advisor.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expectAxeClean(page, `queued Advisor ${theme}`);
    await capture(`advisor-waiting-undo-${theme}.png`, theme);
  }
  const undo = advisor.getByRole('button', { name: 'Undo' });
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => undos).toBe(1);
  await expect(advisor.locator('.chat-owner-text')).toHaveCount(0);
  await expect(advisor.getByRole('textbox', { name: 'Message the advisor' })).toHaveValue(
    'Check the project priorities.',
  );
  await expect(advisor.getByRole('textbox', { name: 'Message the advisor' })).toBeFocused();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAxeClean(page, `undone Advisor ${theme}`);
    await capture(`advisor-after-undo-${theme}.png`, theme);
  }
});
