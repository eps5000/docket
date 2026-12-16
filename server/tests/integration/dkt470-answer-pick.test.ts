import { afterEach, beforeEach, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN, parseSetCookies } from './harness.js';
import { asRead } from './harness.js';

let h: ContractHarness;
type HeadlineDetail = {
  answer_pick?: { question_id: string; item_id: string };
  headline: { state: string; text: string; detail?: string };
};
type OwnerActions = { owner_actions?: { sources: string[] }[] };
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

function fixture(epicId: string, ticketId: string, name: string) {
  const db = h.server.runtime.db.sqlite;
  const at = h.server.clock.now().toISOString();
  const insert = db.prepare(
    `INSERT INTO items
       (id, project_key, type, title, description_md, outcome_md, status,
        priority, imported, version, epic_id, created_at, updated_at)
     VALUES (?, 'RCP', ?, ?, '', '', 'ready', 2, 0, 1, ?, ?, ?)`,
  );
  insert.run(epicId, 'Epic', `${name} epic`, null, at, at);
  insert.run(ticketId, 'Implementation', `${name} ticket`, epicId, at, at);
  db.prepare(
    `INSERT INTO roadmap_entries
       (epic_id, rank, promoted_inbox, committed_at, updated_at)
     VALUES (?, ?, 0, ?, ?)`,
  ).run(epicId, Number(epicId.split('-')[1]), at, at);
}

function extraTicket(ticketId: string, epicId: string, name: string) {
  const at = h.server.clock.now().toISOString();
  h.server.runtime.db.sqlite
    .prepare(
      `INSERT INTO items
         (id, project_key, type, title, description_md, outcome_md, status,
          priority, imported, version, epic_id, created_at, updated_at)
       VALUES (?, 'RCP', 'Implementation', ?, '', '', 'ready', 2, 0, 1, ?, ?, ?)`,
    )
    .run(ticketId, `${name} follow-up`, epicId, at, at);
}

async function ownerPost(path: string, body: unknown) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const response = await h.server.app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

async function answer(ticketId: string, questionId: string) {
  await ownerPost(
    `/api/items/${ticketId}/answer`,
    asRead(h.server.runtime.db.sqlite, {
      question_id: questionId,
      text: 'Use the requested answer.',
    }),
  );
}

async function closeAsker() {
  const askingSession = String(
    (expectOk(await h.call('whoami')).structured as { session_id: string }).session_id,
  );
  await h.a.close();
  await h.server.app.request(`${ORIGIN}/mcp`, {
    method: 'DELETE',
    headers: {
      'mcp-session-id': askingSession,
      authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
    },
  });
}

it.each([
  ['RCP-801', 'RCP-802', 'Cedar'],
  ['RCP-811', 'RCP-812', 'Juniper'],
])(
  '%s shows a lost ticket answer on its epic and list headlines',
  async (epicId, ticketId, name) => {
    fixture(epicId, ticketId, name);
    const questionId = String(
      expectOk(await h.call('ask_owner', { id: ticketId, ...askForm(`Which ${name} route?`) }))
        .structured.question_id,
    );
    await answer(ticketId, questionId);
    await closeAsker();
    expectOk(await h.call('claim_lead', { id: epicId, agent_label: `${name} producer` }, h.b));
    const successor = await h.server.request(`/api/questions/${questionId}/successor`);
    expect(successor.status).toBe(200);
    expect(await successor.json()).toMatchObject({
      status: 'lost',
      candidates: [expect.objectContaining({ item_id: epicId })],
    });
    const needs = await h.server.request('/api/needs-you?scope=RCP');
    expect(needs.status).toBe(200);
    expect(((await needs.json()) as OwnerActions).owner_actions).toContainEqual(
      expect.objectContaining({ sources: expect.arrayContaining([questionId]) }),
    );
    const page = await h.server.request(`/api/items/${epicId}`);
    expect(page.status).toBe(200);
    const detail = (await page.json()) as HeadlineDetail;
    expect(detail.answer_pick).toEqual({ question_id: questionId, item_id: ticketId });
    expect(detail.headline).toMatchObject({
      state: 'pick',
      text: 'The agent that asked you is gone. Who should get your answer?',
      detail: 'You answered on Nov 6. 1 other agent is on this epic now.',
      action: { label: 'Choose', href: `/items/${ticketId}` },
    });
    for (const layout of ['board', 'list']) {
      const response = await h.server.request(
        `/api/work?scope=RCP&level=epics&layout=${layout}&quick=active`,
      );
      expect(response.status).toBe(200);
      const work = (await response.json()) as {
        epics: { id: string; headline?: { text: string; verdict: string } }[];
      };
      expect(work.epics.find((epic: { id: string }) => epic.id === epicId)?.headline).toMatchObject(
        {
          verdict: 'needs_you',
          text: detail.headline.text,
        },
      );
    }
    const roadmap = await h.server.request('/api/roadmap?project=RCP&limit=20&candidate_limit=20');
    expect(roadmap.status).toBe(200);
    expect(
      (
        (await roadmap.json()) as {
          ranked: { rows: { id: string; headline?: { text: string; verdict: string } }[] };
        }
      ).ranked.rows.find((epic) => epic.id === epicId)?.headline,
    ).toMatchObject({ verdict: 'needs_you', text: detail.headline.text });
  },
);

const exclusions = [
  'asker_live',
  'delivered',
  'withdrawn',
  'run_bound',
  'no_candidate',
  'ticket_done',
  'ticket_canceled',
  'project_paused',
  'epic_done',
  'epic_canceled',
] as const;

it.each(
  exclusions.flatMap((scenario, index) =>
    ['Birch', 'Willow'].map((name, set) => ({
      scenario,
      name,
      epicId: `RCP-${900 + index * 20 + set * 10 + 1}`,
      ticketId: `RCP-${900 + index * 20 + set * 10 + 2}`,
    })),
  ),
)(
  '$scenario: $name does not pick a lost ticket answer',
  async ({ scenario, name, epicId, ticketId }) => {
    fixture(epicId, ticketId, `${name} ${scenario}`);
    const runBound = scenario === 'run_bound';
    if (runBound)
      expectOk(await h.call('claim_lead', { id: epicId, agent_label: `${name} producer` }, h.b));
    const ticketRun = runBound
      ? String(
          expectOk(await h.call('claim_lead', { id: ticketId, agent_label: `${name} builder` }))
            .structured.run_id,
        )
      : null;
    const questionId = String(
      expectOk(
        await h.call('ask_owner', {
          id: ticketId,
          ...(ticketRun ? { run_id: ticketRun } : {}),
          ...askForm(`Which ${name} ${scenario.replaceAll('_', ' ')} route?`),
        }),
      ).structured.question_id,
    );
    await answer(ticketId, questionId);
    const sql = h.server.runtime.db.sqlite;
    if (scenario === 'delivered') expectOk(await h.call('get_item', { id: ticketId }));
    if (scenario !== 'asker_live') await closeAsker();
    if (scenario !== 'no_candidate' && !runBound)
      expectOk(await h.call('claim_lead', { id: epicId, agent_label: `${name} producer` }, h.b));
    if (scenario === 'withdrawn')
      sql
        .prepare('UPDATE questions SET withdrawn_at = ? WHERE id = ?')
        .run(h.server.clock.now().toISOString(), questionId);
    if (scenario === 'ticket_done' || scenario === 'ticket_canceled')
      sql
        .prepare('UPDATE items SET status = ? WHERE id = ?')
        .run(scenario === 'ticket_done' ? 'done' : 'canceled', ticketId);
    if (scenario === 'epic_done' || scenario === 'epic_canceled')
      sql
        .prepare('UPDATE items SET status = ? WHERE id = ?')
        .run(scenario === 'epic_done' ? 'done' : 'canceled', epicId);
    if (scenario === 'project_paused')
      h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
        h.server.runtime.services.projects.pause(w, { key: 'RCP', reason: 'Fixture pause' }),
      );

    const page = await h.server.request(`/api/items/${epicId}`);
    expect(page.status).toBe(200);
    const detail = (await page.json()) as HeadlineDetail;
    expect(detail.headline.state).not.toBe('pick');
    expect(detail.answer_pick).toBeUndefined();
    if (scenario === 'project_paused') expect(detail.headline.state).toBe('projpause');
    if (scenario === 'epic_done') expect(detail.headline.state).toBe('building');
    if (scenario === 'epic_canceled') expect(detail.headline.state).toBe('canceled');
    if (!['project_paused', 'epic_done', 'epic_canceled'].includes(scenario)) {
      const needs = await h.server.request('/api/needs-you?scope=RCP');
      expect(needs.status).toBe(200);
      expect(((await needs.json()) as OwnerActions).owner_actions ?? []).not.toContainEqual(
        expect.objectContaining({ sources: expect.arrayContaining([questionId]) }),
      );
    }
  },
);

it('keeps Done for an epic with no open ticket', async () => {
  fixture('RCP-1191', 'RCP-1192', 'Finished');
  h.server.runtime.db.sqlite
    .prepare("UPDATE items SET status='done' WHERE id IN ('RCP-1191', 'RCP-1192')")
    .run();
  const page = await h.server.request('/api/items/RCP-1191');
  expect(page.status).toBe(200);
  const detail = (await page.json()) as HeadlineDetail;
  expect(detail.headline.state).toBe('done');
  expect(detail.answer_pick).toBeUndefined();
});

it.each([
  ['RCP-1201', 'RCP-1202', 'RCP-1203', 'Aspen'],
  ['RCP-1211', 'RCP-1212', 'RCP-1213', 'Maple'],
])(
  '%s chooses the oldest lost answer, then the next after review',
  async (epicId, first, second, name) => {
    fixture(epicId, first, name);
    extraTicket(second, epicId, name);
    const firstQuestion = String(
      expectOk(await h.call('ask_owner', { id: first, ...askForm(`Which ${name} first route?`) }))
        .structured.question_id,
    );
    await answer(first, firstQuestion);
    h.server.clock.advance(60_000);
    const secondQuestion = String(
      expectOk(await h.call('ask_owner', { id: second, ...askForm(`Which ${name} second route?`) }))
        .structured.question_id,
    );
    await answer(second, secondQuestion);
    await closeAsker();
    expectOk(await h.call('claim_lead', { id: epicId, agent_label: `${name} producer` }, h.b));
    const page = async () =>
      (await (await h.server.request(`/api/items/${epicId}`)).json()) as {
        answer_pick?: { question_id: string; item_id: string };
        headline: { state: string; detail: string };
      };
    expect((await page()).answer_pick).toEqual({ question_id: firstQuestion, item_id: first });
    const successor = await h.server.request(`/api/questions/${firstQuestion}/successor`);
    const choice = (await successor.json()) as { candidates: { handle: string }[] };
    expect(choice.candidates).toHaveLength(1);
    await ownerPost(`/api/questions/${firstQuestion}/successor`, {
      handle: choice.candidates[0]!.handle,
    });
    expect((await page()).answer_pick).toEqual({ question_id: secondQuestion, item_id: second });
    expect((await page()).headline.state).toBe('pick');
    const needs = await h.server.request('/api/needs-you?scope=RCP');
    const actions =
      ((await needs.json()) as { owner_actions?: { sources: string[] }[] }).owner_actions ?? [];
    expect(actions.some((row) => row.sources.includes(firstQuestion))).toBe(false);
    expect(actions.some((row) => row.sources.includes(secondQuestion))).toBe(true);
    const delivery = expectOk(await h.call('get_item', { id: first }, h.b));
    expect(
      (delivery.structured.item as { open_question?: { answer: string | null } }).open_question,
    ).toMatchObject({ answer: 'Use the requested answer.' });
  },
);

function silence(runId: string, minutes: number) {
  const now = h.server.clock.now().getTime();
  h.server.runtime.db.sqlite
    .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE id = ?')
    .run(
      new Date(now - minutes * 60_000).toISOString(),
      new Date(now + 60 * 60_000).toISOString(),
      runId,
    );
}

async function claim(epicId: string, ticketId: string, name: string) {
  const producer = String(
    expectOk(await h.call('claim_lead', { id: epicId, agent_label: `${name} producer` })).structured
      .run_id,
  );
  const worker = String(
    expectOk(await h.call('claim_lead', { id: ticketId, agent_label: `${name} worker` }, h.b))
      .structured.run_id,
  );
  h.server.runtime.db.sqlite
    .prepare("UPDATE items SET status = 'progress' WHERE id IN (?, ?)")
    .run(epicId, ticketId);
  return { producer, worker };
}

it.each([
  ['RCP-1301', 'RCP-1302', 'RCP-1303', 'RCP-1304', 'Cypress'],
  ['RCP-1311', 'RCP-1312', 'RCP-1313', 'RCP-1314', 'Alder'],
])(
  '%s waits when every open agent is silent but leased',
  async (epicId, ticketId, upstreamId, upstreamTicket, name) => {
    fixture(epicId, ticketId, name);
    fixture(upstreamId, upstreamTicket, `${name} upstream`);
    const { producer, worker } = await claim(epicId, ticketId, name);
    const at = h.server.clock.now().toISOString();
    h.server.runtime.db.sqlite
      .prepare(
        `INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at)
              VALUES (?, ?, ?, 'blocks', 'fixture', ?, ?)`,
      )
      .run(`lnk_${epicId}`, upstreamId, epicId, at, at);
    silence(producer, 31);
    silence(worker, 58);
    const page = (await (await h.server.request(`/api/items/${epicId}`)).json()) as HeadlineDetail;
    expect(page.headline).toMatchObject({
      state: 'waits',
      text: expect.stringContaining(upstreamId),
    });
    for (const layout of ['board', 'list']) {
      const work = (await (
        await h.server.request(`/api/work?scope=RCP&level=epics&layout=${layout}&quick=active`)
      ).json()) as {
        epics: { id: string; headline?: { verdict: string; text: string } }[];
      };
      expect(work.epics.find((epic) => epic.id === epicId)?.headline).toMatchObject({
        verdict: 'waiting',
        text: page.headline.text,
      });
    }
    const roadmap = (await (
      await h.server.request('/api/roadmap?project=RCP&limit=20&candidate_limit=1')
    ).json()) as {
      ranked: { rows: { id: string; headline?: { verdict: string; text: string } }[] };
    };
    expect(roadmap.ranked.rows.find((epic) => epic.id === epicId)?.headline).toMatchObject({
      verdict: 'waiting',
      text: page.headline.text,
    });
  },
);

it.each([
  ['RCP-1321', 'RCP-1322', 'Birch'],
  ['RCP-1331', 'RCP-1332', 'Elm'],
])(
  '%s keeps building with one responsive worker beside a silent producer',
  async (epicId, ticketId, name) => {
    fixture(epicId, ticketId, name);
    const { producer } = await claim(epicId, ticketId, name);
    silence(producer, 31);
    const page = (await (await h.server.request(`/api/items/${epicId}`)).json()) as HeadlineDetail;
    expect(page.headline).toMatchObject({
      state: 'building',
      text: 'Being built: 1 ticket in progress.',
    });
  },
);

it.each([
  ['RCP-1341', 'RCP-1342', 'Spruce'],
  ['RCP-1351', 'RCP-1352', 'Larch'],
])('%s keeps a silent parked producer in the waiting rule', async (epicId, ticketId, name) => {
  fixture(epicId, ticketId, name);
  const { producer } = await claim(epicId, ticketId, name);
  h.server.runtime.db.sqlite.prepare("UPDATE runs SET state = 'parked' WHERE id = ?").run(producer);
  silence(producer, 58);
  const page = (await (await h.server.request(`/api/items/${epicId}`)).json()) as HeadlineDetail;
  expect(page.headline.state).toBe('building');
});

it.each([
  ['RCP-1361', 'RCP-1362', 'Pine'],
  ['RCP-1371', 'RCP-1372', 'Fir'],
])(
  '%s preserves quiet for an epic with only silent agents and no wait',
  async (epicId, ticketId, name) => {
    fixture(epicId, ticketId, name);
    const { producer, worker } = await claim(epicId, ticketId, name);
    silence(producer, 31);
    silence(worker, 58);
    const page = (await (await h.server.request(`/api/items/${epicId}`)).json()) as HeadlineDetail;
    expect(page.headline).toMatchObject({
      state: 'quiet',
      text: expect.stringContaining('stopped responding'),
    });
  },
);

it.each([
  ['RCP-1381', 'RCP-1382', 'Ash'],
  ['RCP-1391', 'RCP-1392', 'Oak'],
])(
  '%s stops when its parked producer waits for a silent ticket worker',
  async (epicId, ticketId, name) => {
    fixture(epicId, ticketId, name);
    const { producer, worker } = await claim(epicId, ticketId, name);
    h.server.runtime.db.sqlite
      .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
      .run(JSON.stringify({ items: [ticketId] }), producer);
    silence(producer, 31);
    silence(worker, 58);
    const page = (await (await h.server.request(`/api/items/${epicId}`)).json()) as HeadlineDetail;
    expect(page.headline).toMatchObject({
      state: 'alone',
      text: `Building has stopped: no agent is working on ${ticketId}.`,
    });
  },
);
