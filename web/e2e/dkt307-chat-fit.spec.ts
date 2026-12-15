import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

for (const header of ['long', 'short'] as const) {
  test(`${header} epic header keeps the Chat composer in view at 1440x900`, async ({
    agent,
    ownerPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const created = await agent.call('create_item', {
      project: 'RCP',
      type: 'Epic',
      title: `${header} chat fit proof`,
      status: 'inbox',
    });
    expect(created.isError, created.text).toBe(false);
    const id = (created.structured.item as { id: string }).id;
    await page.goto(`/items/${id}?tab=planning`);
    await page
      .getByRole('region', { name: 'Planning' })
      .getByRole('button', { name: 'Start planning' })
      .click();
    await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');

    if (header === 'long') {
      await page.route(`**/api/items/${id}`, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.item.title =
          'A content-heavy epic with a long heading that wraps across the page '.repeat(3);
        const kinds = [
          'question',
          'packet',
          'owner_step',
          'known_gap',
          'problem',
          'outside_blocker',
          'partial_exit',
        ] as const;
        body.rollup = {
          rows: kinds.map((kind, index) => ({
            kind,
            item_id: id,
            item_title: `Oversight ticket ${index + 1}`,
            text: 'A representative action with enough text to wrap in the roll-up.',
            action_label: 'Open ticket',
            action_href: `/items/${id}`,
            ...(kind === 'owner_step' ? { when: 'now' } : {}),
          })),
          counts: Object.fromEntries(kinds.map((kind) => [kind, 1])),
          stalled: null,
        };
        await route.fulfill({ response, json: body });
      });
    }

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
    const messages = Array.from({ length: 16 }, (_, index) => ({
      id: `cm_${index}`,
      chat_id: chat.id,
      author: index === 0 ? 'agent' : 'owner',
      kind: 'text',
      body: `Message ${index + 1}: ${'A stored answer in the epic chat. '.repeat(8)}`,
      turn_id: index === 0 ? 'ct_1' : null,
      turn_agent: 'Codex',
      turn_model: 'gpt-6',
      turn_trigger_json: JSON.stringify([{ type: 'planning_request' }]),
      turn_first_agent_message_id: 'cm_0',
      ...(index === 0
        ? {
            turn_started_at: '2026-12-12T01:00:00Z',
            turn_ended_at: '2026-12-12T01:15:00Z',
            turn_state: 'done',
          }
        : {}),
      ref_json: null,
      created_at: new Date(Date.UTC(2026, 11, 12, 1, index)).toISOString(),
    }));
    await page.route(`**/api/items/${id}/chat`, (route) =>
      route.fulfill({ json: { chat, messages, next_before: null } }),
    );
    const remote: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== new URL(page.url()).origin) remote.push(request.url());
    });
    await page.goto(`/items/${id}?tab=chat`);
    const log = page.getByRole('region', { name: 'Chat messages' });
    const composer = page.getByRole('textbox', { name: 'Message the planner' });
    await expect(log).toBeVisible();
    await expect(composer).toBeVisible();
    await expect(log.getByText('Start planning')).toHaveCount(1);
    await expect(log.getByText(/Ran on Codex gpt-6/)).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Across its tickets' })).toHaveCount(0);
    await expect(page.locator('[data-section="epic-header"] [data-epic-headline]')).toBeVisible();
    const fit = await page.evaluate(() => {
      const log = document.querySelector<HTMLElement>('.chat-log')!;
      const composer = document.querySelector<HTMLElement>('.chat-composer')!;
      return {
        composerBottom: composer.getBoundingClientRect().bottom,
        logScrollHeight: log.scrollHeight,
        logClientHeight: log.clientHeight,
        pageWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      };
    });
    expect(
      fit.composerBottom,
      `${header} header composer visible without manual page scroll`,
    ).toBeLessThanOrEqual(fit.viewportHeight);
    expect(fit.logScrollHeight, `${header} header messages scroll inside the chat`).toBeGreaterThan(
      fit.logClientHeight,
    );
    expect(fit.pageWidth, `${header} header horizontal fit`).toBeLessThanOrEqual(
      fit.viewportWidth + 1,
    );
    await log.focus();
    await expect(log).toBeFocused();
    const pageScroll = await page.evaluate(() => window.scrollY);
    await log.press('End');
    await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
    await expectAxeClean(page, `${header} epic chat at 1440x900`);
    expect(remote, `${header} epic chat remote requests`).toEqual([]);
  });
}
