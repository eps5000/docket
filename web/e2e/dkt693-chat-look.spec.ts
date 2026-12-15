import { mkdirSync } from 'node:fs';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

const pictures =
  process.env.DKT693_CAPTURE_DIR ?? 'C:/Users/erics/orca/workspaces/task-lite/_producer/p307/pr693';
type Variant =
  | 'messy'
  | 'switch-wait'
  | 'wait-all'
  | 'failed'
  | 'interrupted'
  | 'queued'
  | 'withdrawn'
  | 'outcomes'
  | 'approval'
  | 'done'
  | 'no-agent'
  | 'message-link'
  | 'planner';

test('epic chat widths, themes, recovery states, and Advisor match the conversation layout', async ({
  agent,
  ownerPage: page,
}) => {
  const captureNames = new Set(
    process.env.DKT693_CAPTURE_FILES?.split(',')
      .map((name) => name.trim())
      .filter(Boolean),
  );
  const capture = async (name: string) => {
    if (process.env.DKT693_CAPTURE !== '1') return;
    if (captureNames.size && !captureNames.has(name)) return;
    await page.screenshot({ path: `${pictures}/${name}` });
  };
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'A real-looking chat with documents and decisions',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();
  const chatId = `ch_e_${id}`;
  let variant: Variant = 'messy';
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const done = variant === 'done';
    const planning = variant === 'planner' || variant === 'outcomes' || variant === 'approval';
    body.item.status = done ? 'done' : planning ? 'planning' : 'progress';
    body.headline = {
      state: done ? 'done' : planning ? 'planning' : 'building',
      verdict: done ? 'done' : variant === 'no-agent' ? 'waiting' : 'agents_on_it',
      verdict_word: done ? 'Done' : variant === 'no-agent' ? 'Waiting' : 'Agents on it',
      text: done
        ? 'This epic is complete.'
        : variant === 'no-agent'
          ? 'The chat is waiting for a working agent.'
          : planning
            ? 'The planning chat is reviewing this epic.'
            : 'The producer is working through this epic.',
      detail: done ? 'Its chat remains readable.' : 'The conversation and saved records are below.',
      owner_rows: [],
      counts: { later: 0, problems: 0, waiting_epics: 0 },
    };
    await route.fulfill({ response, json: body });
  });
  const chat = () => ({
    id: chatId,
    project_key: 'RCP',
    scope: 'epic',
    item_id: id,
    role: variant === 'planner' ? 'planner' : 'producer',
    agent: 'Codex',
    model: null,
    agent_session_id: null,
    session_agent: null,
    status:
      variant === 'failed'
        ? 'failed'
        : variant === 'interrupted'
          ? 'interrupted'
          : variant === 'queued'
            ? 'queued'
            : 'idle',
    retry_turn_id: variant === 'failed' ? 'ct_2' : null,
    wait_reason:
      variant === 'failed' ? 'Codex is signed out. Run codex login in PowerShell.' : null,
    totals_json: '{}',
    cost_usd: 0.31,
    version: 3,
    created_at: '',
    updated_at: '',
  });
  const message = (
    key: string,
    author: 'owner' | 'agent' | 'docket',
    kind: 'text' | 'line',
    body: string,
    minute: number,
    turn: string | null = null,
  ) => ({
    id: `cm_${key}`,
    chat_id: chatId,
    author,
    kind,
    body,
    turn_id: turn,
    ref_json: null,
    created_at: new Date(Date.UTC(2026, 11, 14, 3, minute)).toISOString(),
    ...(turn
      ? {
          turn_role: variant === 'planner' ? 'planner' : 'producer',
          turn_state:
            turn === 'ct_2' && variant === 'interrupted'
              ? 'interrupted'
              : turn === 'ct_2' && variant === 'failed'
                ? 'failed'
                : 'done',
          turn_agent: 'Codex',
          turn_model: 'gpt-6',
          turn_first_agent_message_id: turn === 'ct_1' ? 'cm_agent1' : 'cm_agent2',
          turn_trigger_json: JSON.stringify(
            turn === 'ct_1'
              ? [{ type: 'owner_message' }]
              : [
                  {
                    type: 'wake',
                    events: [
                      { item_id: 'RCP-19', reason: 'Run finished' },
                      { item_id: 'RCP-20', reason: 'Question answered' },
                    ],
                  },
                ],
          ),
        }
      : {}),
  });
  const messages = () => {
    const all = [
      message(
        'owner1',
        'owner',
        'text',
        'Please plan this epic.\nKeep the explanation readable.',
        10,
      ),
      message(
        'agent1',
        'agent',
        'text',
        'I reviewed the current work and found two constraints. The first needs a short experiment.\n\nThe second is already settled in the project rules.',
        11,
        'ct_1',
      ),
      message(
        'tool1',
        'agent',
        'line',
        'used tool Docket: get_context\nused tool Docket: get_item',
        12,
        'ct_1',
      ),
      {
        ...message(
          'agent1end',
          'agent',
          'text',
          'I saved the proposed plan and the decision record.\n\n- Keep the first slice small.\n- Check the open dependency before build.\n- Ask the owner about the unresolved choice.',
          13,
          'ct_1',
        ),
        turn_started_at: '2026-12-14T03:10:00Z',
        turn_ended_at: '2026-12-14T03:13:00Z',
        turn_usage_json: '{"input_tokens":1400,"output_tokens":500}',
        turn_cost_usd: 0.12,
      },
      message('owner2', 'owner', 'text', 'Please continue after the ticket finishes.', 20),
      message(
        'agent2',
        'agent',
        'text',
        'The ticket is finished. I checked the merged result and updated the plan.',
        21,
        'ct_2',
      ),
      message('tool2', 'agent', 'line', 'used tool Docket: get_item', 22, 'ct_2'),
      {
        ...message(
          'agent2end',
          'agent',
          'text',
          'The remaining choice is yours.\nI have left the question open.',
          23,
          'ct_2',
        ),
        turn_started_at: '2026-12-14T03:21:37Z',
        turn_ended_at: '2026-12-14T03:23:00Z',
        turn_usage_json: '{"input_tokens":1200,"output_tokens":350}',
        turn_cost_usd: 0.19,
      },
    ];
    if (variant === 'switch-wait' || variant === 'wait-all')
      all.splice(
        6,
        0,
        message(
          'switch',
          'agent',
          'line',
          'Switching to Claude while Codex is usage limited.',
          21,
          'ct_2',
        ),
      );
    if (variant === 'wait-all')
      all.splice(
        7,
        0,
        message(
          'wait',
          'agent',
          'line',
          'Waiting for usage reset at 2026-12-15T14:00:00Z.',
          22,
          'ct_2',
        ),
      );
    if (variant === 'queued')
      all.push(message('waiting', 'owner', 'text', 'This message is waiting for its turn.', 24));
    if (variant === 'interrupted')
      all.push(
        message(
          'interrupted',
          'docket',
          'line',
          'Interrupted. The agent process ended during the turn.',
          24,
        ),
      );
    return all.reverse();
  };
  const cards = () => [
    {
      kind: 'document',
      record_id: 'dv_spec',
      title: 'spec.md',
      href: '/documents/dv_spec/view?name=spec.md',
      source_message_id: 'cm_agent1end',
      turn_id: 'ct_1',
      event_seq: 1,
    },
    {
      kind: 'item',
      record_id: 'RCP-19',
      title: 'RCP-19 Build the chat',
      href: '/items/RCP-19',
      source_message_id: 'cm_agent1end',
      turn_id: 'ct_1',
      event_seq: 2,
    },
    {
      kind: 'decision',
      record_id: 'dec_chat',
      title: 'Keep the plan small',
      href: '/items/RCP-19',
      source_message_id: 'cm_owner1',
      turn_id: 'ct_1',
      event_seq: 3,
      state: 'active',
    },
    {
      kind: variant === 'outcomes' || variant === 'approval' ? 'planning_form' : 'question',
      record_id: 'q_chat',
      title:
        variant === 'outcomes'
          ? 'Confirm the outcomes'
          : variant === 'approval'
            ? 'Approve the planning set'
            : 'Which option should we choose?',
      href: `/items/${id}`,
      source_message_id: 'cm_agent2end',
      turn_id: 'ct_2',
      event_seq: 4,
      state: variant === 'withdrawn' ? 'withdrawn' : 'open',
    },
  ];
  await page.route(`**/api/items/${id}/chat`, (route) =>
    route.fulfill({
      json: {
        chat: chat(),
        messages: messages(),
        cards: cards(),
        next_before: null,
        cards_next_after: null,
      },
    }),
  );
  await page.route(`**/api/chats/${chatId}/status`, (route) =>
    route.fulfill({
      json: {
        chat: chat(),
        unread_count: 0,
        runner:
          variant === 'no-agent'
            ? null
            : {
                version: 'fake',
                last_seen_at: new Date().toISOString(),
                agents: [
                  { name: 'Codex', state: 'ready' },
                  { name: 'Claude', state: 'ready' },
                ],
              },
        default_agent: 'Codex',
      },
    }),
  );
  await page.route('**/api/needs-you**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.for_you_now.push({
      kind: 'question',
      project: 'RCP',
      item_id: id,
      question_id: 'q_chat',
      asked_by: 'producer',
      text: 'Which option should we choose?',
      form:
        variant === 'outcomes'
          ? {
              form: { kind: 'confirm_outcomes', outcomes: 'Ship the small plan.' },
              options: [{ label: 'Confirm outcomes' }, { label: 'Request changes' }],
            }
          : variant === 'approval'
            ? {
                form: {
                  kind: 'approve_planning_set',
                  documents: [{ name: 'spec.md', document_version_id: 'dv_spec' }],
                },
                options: [{ label: 'Approve planning set' }, { label: 'Request changes' }],
              }
            : null,
    });
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/decisions**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.items.push({
      id: 'dec_chat',
      status: 'active',
      version: 1,
      authority: 'agent',
      chat_provenance: { kind: 'owner_words_via_chat', message_id: 'cm_owner1', chat_id: chatId },
    });
    await route.fulfill({ response, json: body });
  });

  mkdirSync(pictures, { recursive: true });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    for (const theme of ['dark', 'light'] as const) {
      for (const width of ['Narrow', 'Full width'] as const) {
        await page.goto(`/items/${id}?tab=chat`);
        await setTheme(page, theme);
        const button = page
          .getByRole('group', { name: 'Chat width' })
          .getByRole('button', { name: width });
        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        const log = page.getByRole('region', { name: 'Chat messages' });
        await expect(log.getByText('The remaining choice is yours.')).toBeVisible();
        await expect(page.getByText('The producer is working through this epic.')).toBeVisible();
        const dimensions = await page.evaluate(() => ({
          page: document.documentElement.scrollWidth,
          viewport: innerWidth,
          composer: document.querySelector('.chat-composer')!.getBoundingClientRect().bottom,
          height: innerHeight,
          column: document.querySelector('.chat-message-assistant')!.getBoundingClientRect().width,
        }));
        expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
        expect(dimensions.composer).toBeLessThanOrEqual(dimensions.height);
        if (width === 'Narrow') expect(dimensions.column).toBeLessThanOrEqual(821);
        else expect(dimensions.column).toBeGreaterThan(820);
        if (viewport.width === 1440 && theme === 'dark' && width === 'Narrow') {
          const firstTurn = log
            .locator('.chat-message-assistant')
            .filter({ hasText: 'I saved the proposed plan' });
          const order = await firstTurn.evaluate((row) =>
            Boolean(
              row
                .querySelector('.chat-turn-work')!
                .compareDocumentPosition(row.querySelector('.md')!) &
              Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          );
          expect(order, 'folded work comes before the final reply').toBe(true);
          const folded = log.locator('.chat-turn-work').last();
          await expect(folded.locator('summary > b')).toHaveText('Producer');
          await expect(folded.locator('summary > span')).toHaveText('worked for 1 min 23 s');
          await expect(folded.locator('summary > time')).toHaveAttribute(
            'datetime',
            '2026-12-14T03:23:00.000Z',
          );
          const foldedStyle = await folded.locator('summary').evaluate((summary) => ({
            gap: getComputedStyle(summary).gap,
            roleWeight: getComputedStyle(summary.querySelector('b')!).fontWeight,
            replyGap:
              summary.parentElement!.nextElementSibling!.getBoundingClientRect().top -
              summary.parentElement!.getBoundingClientRect().bottom,
          }));
          expect(foldedStyle.gap).toBe('7px');
          expect(Number(foldedStyle.roleWeight)).toBeGreaterThanOrEqual(600);
          expect(foldedStyle.replyGap).toBeGreaterThanOrEqual(7);
          const tops = await page
            .locator('.chat-heading')
            .evaluate((header) =>
              ['h2', '.seg', '.chat-agent-controls'].map(
                (selector) => header.querySelector(selector)!.getBoundingClientRect().top,
              ),
            );
          expect(
            Math.max(...tops) - Math.min(...tops),
            'header controls stay on one row',
          ).toBeLessThan(12);
        }
        await capture(
          `epic-${viewport.width}x${viewport.height}-${theme}-${width === 'Narrow' ? 'narrow' : 'full'}.png`,
        );
      }
    }
  }
  await page.reload();
  await expect(page.getByRole('button', { name: 'Full width' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expectAxeClean(page, 'DKT-693 epic chat both themes');

  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, 'dark');
  await page.getByRole('button', { name: 'Narrow' }).click();
  await page.getByRole('region', { name: 'Chat messages' }).evaluate((log) => (log.scrollTop = 0));
  await capture('state-messy-top.png');
  const openedWork = page.locator('.chat-turn-work').first();
  await openedWork.locator('summary').click();
  await expect(openedWork.getByText('Your message')).toHaveCount(0);
  await expect(openedWork.getByText('Docket: get_context')).toBeInViewport();
  await expect(openedWork.getByText('Docket: get_item')).toBeInViewport();
  const stepStyle = await openedWork.evaluate((work) => {
    const steps = work.querySelector('.chat-turn-steps')!;
    const tool = work.querySelector('.chat-work-tool')!;
    return {
      size: getComputedStyle(steps).fontSize,
      gap: getComputedStyle(steps).gap,
      line: getComputedStyle(steps).borderLeftWidth,
      toolSize: getComputedStyle(tool).fontSize,
    };
  });
  expect(stepStyle).toEqual({ size: '13px', gap: '7px', line: '2px', toolSize: '12.5px' });
  const goToLatest = page.getByRole('button', { name: 'Go to latest' });
  await expect(goToLatest).toBeVisible();
  const clearance = await page.locator('.chat-log-wrap').evaluate((wrap) => {
    const log = wrap.querySelector('.chat-log')!.getBoundingClientRect();
    const button = wrap.querySelector('.chat-go-latest')!.getBoundingClientRect();
    return button.top - log.bottom;
  });
  expect(clearance, 'Go to latest stays outside message boxes').toBeGreaterThanOrEqual(0);
  await capture('state-messy-work-open.png');
  await setTheme(page, 'light');
  await capture('state-messy-work-open-light.png');
  await setTheme(page, 'dark');
  await page.getByRole('button', { name: 'Full width' }).click();
  const second = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Another epic shares the chat width preference',
    status: 'inbox',
  });
  expect(second.isError, second.text).toBe(false);
  const secondId = (second.structured.item as { id: string }).id;
  await page.goto(`/items/${secondId}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();
  await page.goto(`/items/${secondId}?tab=chat`);
  await expect(page.getByRole('button', { name: 'Full width' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  for (const state of [
    'switch-wait',
    'wait-all',
    'failed',
    'interrupted',
    'queued',
    'withdrawn',
    'outcomes',
    'approval',
    'done',
    'no-agent',
    'message-link',
    'planner',
  ] as const) {
    variant = state;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/items/${id}?tab=chat${state === 'message-link' ? '&message=cm_tool2' : ''}`);
    const log = page.getByRole('region', { name: 'Chat messages' });
    await expect(log).toBeVisible();
    if (state === 'switch-wait') {
      await expect(log.getByText(/Switching to Claude/)).toBeVisible();
      await expect(log.getByText(/Every agent is at its usage limit/)).toHaveCount(0);
    }
    if (state === 'wait-all') {
      const switching = log.getByText(/Switching to Claude/);
      const waiting = log.getByText(/Every agent is at its usage limit\. Waiting until/);
      await expect(switching).toBeVisible();
      await expect(waiting).toBeVisible();
      await expect(log.getByText(/2026-12-15T14:00:00Z/)).toHaveCount(0);
      const switchY = await switching.evaluate((element) => element.getBoundingClientRect().top);
      const waitY = await waiting.evaluate((element) => element.getBoundingClientRect().top);
      expect(switchY, 'switch line comes before the all-agent wait').toBeLessThan(waitY);
    }
    if (state === 'failed')
      await expect(page.getByRole('button', { name: 'Retry with selected agent' })).toBeVisible();
    if (state === 'interrupted')
      await expect(
        log.getByText('Interrupted. The agent process ended during the turn.'),
      ).toBeVisible();
    if (state === 'interrupted') await expect(log.getByText(/Interrupted/)).toHaveCount(1);
    if (state === 'queued') {
      await expect(log.getByText('Waiting to reply')).toBeVisible();
      await expect(log.getByRole('button', { name: 'Stop reply' })).toBeVisible();
    }
    if (state === 'withdrawn') await expect(log.getByText(/Withdrawn question/)).toBeVisible();
    if (state === 'outcomes')
      await expect(log.getByRole('button', { name: 'Confirm outcomes' })).toBeVisible();
    if (state === 'approval') {
      await expect(log.getByRole('button', { name: 'Approve planning set' })).toBeVisible();
      const documents = log.getByRole('list', { name: 'Planning set documents' });
      expect(await documents.evaluate((list) => getComputedStyle(list).listStyleType)).toBe('none');
      expect(await documents.evaluate((list) => getComputedStyle(list).paddingLeft)).toBe('0px');
    }
    if (state === 'done')
      await expect(page.getByText('This epic’s chat is read only.')).toBeVisible();
    if (state === 'no-agent') {
      const block = page.locator('.chat-outside-state');
      await expect(block.getByText("This chat can't run right now")).toBeVisible();
      await log.evaluate((element) => (element.scrollTop = 0));
      await expect(block).toBeInViewport();
      expect(await block.evaluate((element) => element.closest('.chat-log'))).toBeNull();
    }
    if (state === 'message-link') await expect(log.locator('.chat-turn-work[open]')).toBeVisible();
    if (state === 'planner')
      await expect(page.getByRole('heading', { name: 'Chat with the planner' })).toBeVisible();
    if (state === 'failed') {
      const tops = await page
        .locator('.chat-heading')
        .evaluate((header) =>
          ['h2', '.seg', '.chat-agent-controls'].map(
            (selector) => header.querySelector(selector)!.getBoundingClientRect().top,
          ),
        );
      expect(
        Math.max(...tops) - Math.min(...tops),
        'failed header controls stay on one row',
      ).toBeLessThan(12);
    }
    await capture(`state-${state}.png`);
  }

  variant = 'messy';
  const advisorText: Record<string, string> = {
    cm_owner1: 'Across Recipe App, what needs attention before the release?',
    cm_agent1:
      'I checked the active epics and the open owner questions. Two dependencies need a closer look before release.',
    cm_agent1end:
      'The project has three priorities this week.\n\n- Review the open dependency on RCP-19.\n- Answer the planning question on RCP-20.\n- Check the release notes after those two items settle.',
    cm_owner2: 'Which dependency should I review first?',
    cm_agent2:
      'I compared the two open dependencies with the current release plan and checked their owners.',
    cm_agent2end:
      'Start with RCP-19 because it blocks the next build step.\n\nAfter that, review the RCP-20 planning answer and the release notes.',
  };
  await page.route('**/api/projects/RCP/chats/advisor', (route) =>
    route.fulfill({
      json: {
        chat: { ...chat(), id: 'ch_a_RCP', scope: 'advisor', item_id: null, role: 'advisor' },
        messages: messages().map((entry) => ({
          ...entry,
          chat_id: 'ch_a_RCP',
          body: advisorText[entry.id] ?? entry.body,
          ...(entry.author === 'agent' ? { turn_role: 'advisor' } : {}),
        })),
        cards: [],
        next_before: null,
        cards_next_after: null,
      },
    }),
  );
  await page.route('**/api/chats/ch_a_RCP/status', (route) =>
    route.fulfill({
      json: {
        chat: { ...chat(), id: 'ch_a_RCP', scope: 'advisor', item_id: null, role: 'advisor' },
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
  await page.goto('/work');
  await page.locator('.scopebtn').click();
  await page.getByRole('menuitemradio', { name: 'Recipe App' }).click();
  await page.getByRole('button', { name: 'Advisor' }).click();
  const advisor = page.getByRole('complementary', { name: /Advisor · RCP/ });
  await expect(advisor.getByText(/Knows the whole RCP project/)).toBeVisible();
  await expect(advisor.locator('.chat-turn-work summary > b').first()).toHaveText('Advisor');
  await expect(advisor.locator('.chat-turn-work summary > span').first()).toContainText(
    'worked for',
  );
  await expect(advisor.getByRole('group', { name: 'Chat width' })).toHaveCount(0);
  const panelFit = await advisor.evaluate((panel) => {
    const log = panel.querySelector('.chat-log')!.getBoundingClientRect();
    const composer = panel.querySelector('.chat-composer')!.getBoundingClientRect();
    return {
      lowerGap: panel.getBoundingClientRect().bottom - composer.bottom,
      listGap: composer.top - log.bottom,
    };
  });
  expect(panelFit.lowerGap, 'Advisor composer reaches the panel bottom').toBeLessThanOrEqual(24);
  expect(panelFit.listGap, 'Advisor list and composer have space').toBeGreaterThanOrEqual(8);
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await expectAxeClean(page, `DKT-693 Advisor ${theme}`, { themes: [theme] });
    await capture(`advisor-1440x900-${theme}.png`);
  }
});
