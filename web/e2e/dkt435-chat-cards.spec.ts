import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';
import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { CONTAINER } from './fixtures/container';
import { connectAgent, type McpAgent } from './fixtures/mcp';

useSeededContainer();

const HOST_KEY = 'docket-e2e-host-capability-only-435';
async function hostPost(page: Page, path: string, data: object, lease?: string) {
  const response = await page.request.post(path, {
    data,
    headers: {
      'x-docket-host-capability': HOST_KEY,
      ...(lease ? { 'x-docket-turn-lease': lease } : {}),
    },
  });
  expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
  return response.json();
}

async function startScriptedTurn(page: Page, agent: McpAgent, epicId: string, ownerWords: string) {
  await hostPost(page, '/agent/chats/runner-heartbeat', {
    version: 'dkt435-e2e',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  await page.goto(`/items/${epicId}?tab=chat`);
  const input = page.getByRole('textbox', { name: 'Message the planner' });
  await expect(input).toBeVisible();
  const sentResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/chats/ch_e_${epicId}/messages`) &&
      response.request().method() === 'POST',
  );
  await input.fill(ownerWords);
  await input.press('Enter');
  const sent = await (await sentResponse).json();
  const turnId = String(sent.turn.id);
  const messageId = String(sent.message.id);
  const claimed = await hostPost(page, `/agent/chats/turns/${turnId}/claim`, {
    idempotency_key: `dkt435-claim-${turnId}`,
  });
  expect(agent.sessionId).toBeTruthy();
  await hostPost(
    page,
    `/agent/chats/turns/${turnId}/session`,
    { mcp_session_id: agent.sessionId, agent_session_id: `dkt435-${turnId}`, agent: 'codex' },
    String(claimed.lease_token),
  );
  return { turnId, messageId };
}

function chatRead(epicId: string, cards: object[]) {
  const chatId = `ch_e_${epicId}`;
  return {
    chat: {
      id: chatId,
      project_key: 'RCP',
      scope: 'epic',
      item_id: epicId,
      role: 'planner',
      agent: null,
      model: null,
      agent_session_id: null,
      session_agent: null,
      status: 'idle',
      totals_json: '{}',
      version: 1,
      created_at: '2026-12-12T01:00:00Z',
      updated_at: '2026-12-12T01:01:00Z',
    },
    messages: [
      {
        id: 'cm_agent',
        chat_id: chatId,
        author: 'agent',
        turn_id: 'ct_1',
        kind: 'text',
        body: 'I recorded these for you.',
        ref_json: null,
        created_at: '2026-12-12T01:01:00Z',
      },
      {
        id: 'cm_owner',
        chat_id: chatId,
        author: 'owner',
        turn_id: null,
        kind: 'text',
        body: 'Please record my answer.',
        ref_json: null,
        created_at: '2026-12-12T01:00:00Z',
      },
    ],
    cards,
    cards_next_after: null,
    next_before: null,
  };
}

function card(kind: string, recordId: string, eventSeq: number, href: string) {
  return {
    kind,
    record_id: recordId,
    title: `${kind} from the chat`,
    href,
    source_message_id: 'cm_owner',
    turn_id: 'ct_1',
    event_seq: eventSeq,
  };
}

test('all seven cards fit the epic chat and source links highlight messages in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Record cards fit proof',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const epicId = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${epicId}?tab=planning`);
  await page.getByRole('button', { name: 'Start planning' }).click();
  const cards = [
    card('decision', 'dec_1', 1, `/items/${epicId}?tab=details`),
    card('question', 'q_1', 2, `/items/${epicId}`),
    card('planning_form', 'q_2', 3, `/items/${epicId}`),
    card('owner_step', epicId, 4, `/items/${epicId}`),
    card('document', 'doc_1', 5, '/documents/dv_1/view?name=spec.md'),
    card('item', 'RCP-17', 6, '/items/RCP-17'),
    card('link', 'lnk_1', 7, '/items/RCP-17'),
  ];
  await page.route(`**/api/items/${epicId}/chat`, (route) =>
    route.fulfill({ json: chatRead(epicId, cards) }),
  );
  await page.goto(`/items/${epicId}?tab=chat&message=cm_owner`);
  const log = page.getByRole('region', { name: 'Chat messages' });
  await expect(log.locator('[data-card-kind]')).toHaveCount(7);
  await expect(page.locator('#chat-message-cm_owner')).toHaveClass(/chat-message-highlight/);
  for (const record of cards) {
    const row = log.locator(`[data-card-kind="${record.kind}"]`);
    await expect(row).toContainText(record.record_id);
    await expect(row.locator(`a[href="${record.href}"]`)).toBeVisible();
    await expect(row.getByRole('link', { name: /From your chat message/ })).toHaveAttribute(
      'href',
      new RegExp(`message=cm_owner$`),
    );
  }
  const fit = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    composerBottom: document.querySelector('.chat-composer')!.getBoundingClientRect().bottom,
    height: innerHeight,
  }));
  expect(fit.width).toBeLessThanOrEqual(fit.viewport + 1);
  expect(fit.composerBottom).toBeLessThanOrEqual(fit.height);
  await expectAxeClean(page, 'DKT-435 chat record cards at 1440x900');
});

test('real chat decision Undo and question and planning Answer use owner routes', async ({
  ownerPage: page,
}) => {
  const agent = await connectAgent('codex');
  try {
    const created = await agent.call('create_item', {
      project: 'RCP',
      type: 'Epic',
      title: 'Owner route chat proof',
      status: 'planning',
    });
    expect(created.isError, created.text).toBe(false);
    const epicId = (created.structured.item as { id: string }).id;
    const claim = await agent.call('claim_lead', { id: epicId, agent_label: 'codex' });
    expect(claim.isError, claim.text).toBe(false);
    const runId = String(claim.structured.run_id);
    const { messageId } = await startScriptedTurn(
      page,
      agent,
      epicId,
      'My choice is the current week. Please record it.',
    );
    const published = await agent.call('publish_decision', {
      project: 'RCP',
      scope: { kind: 'item', id: epicId },
      title: 'Use the owner chat choice',
      decision: 'Open the current week.',
      provenance: 'relayed',
      relayed_from: `chat:${messageId}`,
    });
    expect(published.isError, published.text).toBe(false);
    const decisionId = (published.structured.decision as { id: string }).id;
    const ordinaryQuestion = 'Which week should the planner show?';
    const baseQuestion = {
      id: epicId,
      run_id: runId,
      question: ordinaryQuestion,
      context: 'The planner can remember one week.',
      why_it_matters: 'It determines the first screen after reload.',
      options: [
        {
          label: 'Current week',
          description: 'Start with today.',
          consequences: 'Older plans need navigation.',
          recommended: true,
        },
        {
          label: 'Last week',
          description: 'Keep prior view.',
          consequences: 'The current plan may be hidden.',
        },
      ],
      recommendation_reason: 'The current week is most useful.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Opening week',
        boundary: 'The owner chooses which week the planner shows after reload.',
      },
    };
    const asked = await agent.call('ask_owner', baseQuestion);
    expect(asked.isError, asked.text).toBe(false);
    const questionId = String(asked.structured.question_id);

    const needsResponse = await page.request.get('/api/needs-you?scope=RCP');
    expect(needsResponse.ok()).toBe(true);
    const needs = await needsResponse.json();
    expect(needs.for_you_now).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'question',
          item_id: epicId,
          question_id: questionId,
          text: ordinaryQuestion,
        }),
      ]),
    );
    expect(needs.owner_actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'question',
          item_id: epicId,
          epic: expect.objectContaining({ id: epicId }),
        }),
      ]),
    );
    const digest = await agent.call('get_digest', { project: 'RCP' });
    expect(digest.isError, digest.text).toBe(false);
    expect(digest.structured.owner).toEqual(
      expect.objectContaining({
        rows: expect.arrayContaining([
          expect.objectContaining({
            item_id: epicId,
            text: expect.stringContaining(ordinaryQuestion),
          }),
        ]),
      }),
    );

    await page.reload();
    const records = page.getByRole('region', { name: 'Chat messages' });
    await records.getByRole('button', { name: `Answer ${questionId}` }).click();
    await page
      .getByRole('dialog')
      .getByRole('radio', { name: /Current week/ })
      .check();
    const answered = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/items/${epicId}/answer`) &&
        response.request().method() === 'POST',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Send answer' }).click();
    expect((await answered).status()).toBe(200);
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/needs-you?scope=RCP');
        return (await response.json()).for_you_now.some(
          (row: { question_id?: string }) => row.question_id === questionId,
        );
      })
      .toBe(false);
    const readAnswer = await agent.call('get_item', { id: epicId, run_id: runId });
    expect(readAnswer.isError, readAnswer.text).toBe(false);

    const planningQuestion = 'Confirm these chat outcomes?';
    const planning = await agent.call('ask_owner', {
      ...baseQuestion,
      question: planningQuestion,
      options: [
        {
          label: 'Confirm outcomes',
          description: 'Approve the outcome.',
          consequences: 'Planning continues.',
          recommended: true,
        },
        {
          label: 'Request changes',
          description: 'Revise the outcome.',
          consequences: 'Planning waits.',
        },
      ],
      recommendation_reason: 'The owner stated this outcome in chat.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Chat outcome',
        boundary: 'The owner confirms the recorded outcome.',
      },
      form: { kind: 'confirm_outcomes', outcomes: 'Open the current week.' },
    });
    expect(planning.isError, planning.text).toBe(false);
    const formId = String(planning.structured.question_id);
    await page.reload();
    const confirm = records.getByRole('button', { name: 'Confirm outcomes' });
    await expect(confirm).toBeVisible();
    const approved = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/items/${epicId}/answer`) &&
        response.request().method() === 'POST',
    );
    await confirm.click();
    expect((await approved).status()).toBe(200);
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/needs-you?scope=RCP');
        return (await response.json()).for_you_now.some(
          (row: { question_id?: string }) => row.question_id === formId,
        );
      })
      .toBe(false);

    const beforeUndo = await page.request.get('/api/decisions?project=RCP&include_inactive=true');
    expect(
      (await beforeUndo.json()).items.find(
        (decision: { id: string }) => decision.id === decisionId,
      ),
    ).toMatchObject({ chat_provenance: { kind: 'owner_words_via_chat', message_id: messageId } });
    await records.getByRole('button', { name: `Undo ${decisionId}` }).click();
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/decisions?project=RCP&include_inactive=true');
        return (await response.json()).items.find(
          (decision: { id: string }) => decision.id === decisionId,
        )?.status;
      })
      .toBe('withdrawn');
  } finally {
    await agent.close();
  }
});

test('a scripted planning turn saves spec.md with a card and event linked to the owner message', async ({
  ownerPage: page,
}) => {
  const agent = await connectAgent('codex');
  try {
    const created = await agent.call('create_item', {
      project: 'RCP',
      type: 'Epic',
      title: 'Scripted chat planning proof',
      status: 'planning',
    });
    expect(created.isError, created.text).toBe(false);
    const epicId = (created.structured.item as { id: string }).id;
    const claim = await agent.call('claim_lead', { id: epicId, agent_label: 'codex' });
    expect(claim.isError, claim.text).toBe(false);
    const runId = String(claim.structured.run_id);
    const hostHeaders = { 'x-docket-host-capability': 'docket-e2e-host-capability-only-435' };
    const hostPost = async (path: string, data: object, lease?: string) => {
      const response = await page.request.post(path, {
        data,
        headers: { ...hostHeaders, ...(lease ? { 'x-docket-turn-lease': lease } : {}) },
      });
      expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
      return response.json();
    };
    await hostPost('/agent/chats/runner-heartbeat', {
      version: 'dkt435-e2e',
      agents: [{ name: 'codex', state: 'configured' }],
    });

    await page.goto(`/items/${epicId}?tab=chat`);
    const input = page.getByRole('textbox', { name: 'Message the planner' });
    await expect(input).toBeVisible();
    const sentResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/chats/ch_e_${epicId}/messages`) &&
        response.request().method() === 'POST',
    );
    await input.fill('The agreed outcome is a clear spec. Please save spec.md.');
    await input.press('Enter');
    const sent = await (await sentResponse).json();
    const turnId = String(sent.turn.id);
    const messageId = String(sent.message.id);

    const claimed = await hostPost(`/agent/chats/turns/${turnId}/claim`, {
      idempotency_key: 'dkt435-claim',
    });
    expect(agent.sessionId).toBeTruthy();
    await hostPost(
      `/agent/chats/turns/${turnId}/session`,
      { mcp_session_id: agent.sessionId, agent_session_id: 'dkt435-scripted', agent: 'codex' },
      String(claimed.lease_token),
    );
    const stored = await agent.call('put_document', {
      item_id: epicId,
      name: 'spec.md',
      kind: 'planning',
      content_text: '# Clear spec\n\nThe owner chose a clear outcome.',
      run_id: runId,
    });
    expect(stored.isError, stored.text).toBe(false);
    const versionId = String(stored.structured.document_version_id);
    const readResponse = await page.request.get(`/api/items/${epicId}/chat`);
    expect(readResponse.status()).toBe(200);
    const read = await readResponse.json();
    const documentCard = read.cards.find(
      (record: { kind: string; href: string }) =>
        record.kind === 'document' && record.href.includes(versionId),
    );
    expect(documentCard).toMatchObject({
      kind: 'document',
      source_message_id: messageId,
      turn_id: turnId,
    });

    await page.reload();
    const rendered = page.locator(
      `[data-card-kind="document"][data-record-id="${documentCard.record_id}"]`,
    );
    await expect(rendered).toContainText('spec.md');
    await expect(rendered.getByRole('link', { name: /From your chat message/ })).toHaveAttribute(
      'href',
      new RegExp(`message=${messageId}$`),
    );
    const script = [
      "const { DatabaseSync } = require('node:sqlite');",
      "const db = new DatabaseSync('/data/docket.db', { readOnly: true });",
      "const event = db.prepare('SELECT data FROM events WHERE seq = ?').get(Number(process.argv[1]));",
      'console.log(event?.data ?? "null");',
    ].join('');
    const event = JSON.parse(
      execFileSync(
        'docker',
        ['exec', CONTAINER, 'node', '-e', script, String(documentCard.event_seq)],
        {
          encoding: 'utf8',
        },
      ),
    );
    expect(event).toMatchObject({
      document_version_id: versionId,
      chat_turn: turnId,
      chat_message: messageId,
    });
  } finally {
    await agent.close();
  }
});
