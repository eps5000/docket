/**
 * docket-relay (owner decision 46) against the real app: the summaries it
 * matches, the routes it reads, and the promise that reading an item never
 * uses up an agent's one-time delivery. Orca is a stub here; nothing is sent.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitCheckOnce } from '../../src/jobs/sweeper.js';
import { askForm, tempDir, type TempDir } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

const TOOL = join(import.meta.dirname, '..', '..', '..', 'tools', 'docket-relay', 'lib');
const lib = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(TOOL, name)).href);

const { classifyEvent } = await lib('classify.mjs');
const { createDocket } = await lib('docket.mjs');
const { createRelay } = await lib('relay.mjs');
const { openStore } = await lib('store.mjs');

const SECRET = 'PRIVATE-OWNER-TEXT';
const ORCHESTRATOR = { name: 'producer-x', dispatch_id: 'ctx_real1', run_id: 'run_home1' };
let coordinatorSessionId: string;

interface Sent {
  to: string;
  subject: string;
  body: string;
  requestId?: string;
}

interface Relay {
  pollOnce: (signal?: AbortSignal, timeoutS?: number) => Promise<unknown>;
  flushDue: () => Promise<void>;
  state: {
    cursor: string | null;
    hold: { reason: string } | null;
    counters: Record<string, number>;
    undelivered: unknown[];
  };
}

interface FeedRow {
  type: string;
  item_id: string | null;
  actor: string;
  summary: string;
}

let h: ContractHarness | undefined;
let dir: TempDir | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  dir?.cleanup();
  dir = undefined;
});

const api = async (method: string, path: string, body?: unknown) => {
  const response = await h!.server.request(path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.status, `${method} ${path}: ${text}`).toBe(200);
  return JSON.parse(text) as Record<string, unknown>;
};

const detail = async (id: string) =>
  (await api('GET', `/api/items/${id}`)) as {
    item: { version: number; priority: number; runs: { run_state: string }[] };
    answer_unread: boolean;
    links: { link_id: string; from: string; to: string }[];
  };

const fetchImpl = (url: string, init: RequestInit) =>
  h!.server.request(url.slice(ORIGIN.length), init);

function makeRelay(
  sent: Sent[],
  sendResult = { ok: true, code: 'sent', transient: false },
  beforeSend?: () => void,
): Relay {
  dir ??= tempDir('docket-relay-real-');
  return createRelay({
    docket: createDocket({ baseUrl: ORIGIN, fetchImpl }),
    orca: {
      showDispatch: () => Promise.resolve({ found: true, runId: 'run_home1' }),
      send: (message: Sent) => {
        beforeSend?.();
        sent.push(message);
        return Promise.resolve(sendResult);
      },
    },
    store: openStore(dir.dir),
    now: () => h!.server.clock.now().getTime(),
    sleep: () => Promise.resolve(),
  });
}

const step = async (relay: Relay) => {
  await relay.pollOnce(undefined, 0);
  await relay.flushDue();
};

const cursorNow = async () =>
  ((await api('GET', '/agent/changes/wait?timeout_s=0')) as { next_cursor: string }).next_cursor;

const feedSince = async (cursor: string) =>
  (
    (await api('GET', `/agent/changes/wait?cursor=${cursor}&timeout_s=0&limit=200`)) as {
      events: FeedRow[];
    }
  ).events;

const claim = async (id = 'RCP-17') => {
  coordinatorSessionId = (
    expectOk(await h!.call('whoami', {}, h!.b)).structured as { session_id: string }
  ).session_id;
  return expectOk(
    await h!.call('claim_lead', {
      id,
      agent_label: 'orca-w3',
      orchestrator: { ...ORCHESTRATOR, session_id: coordinatorSessionId },
    }),
  );
};

describe('docket-relay on the real server', () => {
  it('refuses unknown or closed coordinator sessions before claim or child start', async () => {
    h = await startHarness();
    const count = () =>
      (
        h!.server.runtime.db.sqlite
          .prepare("SELECT count(*) AS n FROM runs WHERE item_id = 'RCP-17'")
          .get() as { n: number }
      ).n;
    const before = count();
    expectToolError(
      await h.call('claim_lead', { id: 'RCP-17', orchestrator: ORCHESTRATOR }),
      'validation',
    );
    expectToolError(
      await h.call('claim_lead', { id: 'RCP-17', orchestrator: { name: 'producer-x' } }),
      'validation',
    );
    expect(count()).toBe(before);
    const liveId = (expectOk(await h.call('whoami', {}, h.b)).structured as { session_id: string })
      .session_id;
    const originalHasStream = h.server.runtime.mcp.hasStream.bind(h.server.runtime.mcp);
    const stream = vi
      .spyOn(h.server.runtime.mcp, 'hasStream')
      .mockImplementation((id) => (id === liveId ? false : originalHasStream(id)));
    try {
      expectToolError(
        await h.call('claim_lead', {
          id: 'RCP-17',
          orchestrator: { ...ORCHESTRATOR, session_id: liveId },
        }),
        'validation',
      );
      expect(count()).toBe(before);
    } finally {
      stream.mockRestore();
    }
    const unknown = 'unknown-coordinator-session';
    const unknownClaim = await h.call('claim_lead', {
      id: 'RCP-17',
      orchestrator: { ...ORCHESTRATOR, session_id: unknown },
    });
    expectToolError(unknownClaim, 'validation');
    expect(JSON.stringify(unknownClaim)).not.toContain(unknown);
    expect(count()).toBe(before);

    const closedClient = await h.connect({ name: 'codex-mcp-client', version: '1.0.0' });
    const closedId = (
      expectOk(await h.call('whoami', {}, closedClient)).structured as { session_id: string }
    ).session_id;
    await closedClient.close();
    const closed = await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
        'Mcp-Session-Id': closedId,
      },
    });
    expect(closed.ok, await closed.text()).toBe(true);
    expect(h.server.runtime.mcp.session(closedId)).toBeUndefined();
    const closedClaim = await h.call('claim_lead', {
      id: 'RCP-17',
      orchestrator: { ...ORCHESTRATOR, session_id: closedId },
    });
    expectToolError(closedClaim, 'validation');
    expect(JSON.stringify(closedClaim)).not.toContain(closedId);
    expect(count()).toBe(before);

    const claimed = await claim();
    expectToolError(
      await h.call('start_run', {
        id: 'RCP-17',
        parent_run_id: claimed.structured.run_id,
        orchestrator: ORCHESTRATOR,
      }),
      'validation',
    );
    const child = await h.call('start_run', {
      id: 'RCP-17',
      parent_run_id: claimed.structured.run_id,
      orchestrator: { ...ORCHESTRATOR, session_id: unknown },
    });
    expectToolError(child, 'validation');
    expect(JSON.stringify(child)).not.toContain(unknown);
    const closedChild = await h.call('start_run', {
      id: 'RCP-17',
      parent_run_id: claimed.structured.run_id,
      orchestrator: { ...ORCHESTRATOR, session_id: closedId },
    });
    expectToolError(closedChild, 'validation');
    expect(JSON.stringify(closedChild)).not.toContain(closedId);
    expect(count()).toBe(before + 1);
  });

  it('recovers one-time answer only with the prior session proof and a new live stream', async () => {
    h = await startHarness();
    const claimed = await claim();
    const runId = claimed.structured.run_id as string;
    const oldImplementer = (expectOk(await h.call('whoami')).structured as { session_id: string })
      .session_id;
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    const next = await h.connect({ name: 'claude-code', version: '1.0.0' });
    const readArgs = { id: 'RCP-17', run_id: runId, agent_label: 'orca-w3' };
    const before = expectOk(await h.call('get_item', readArgs, next));
    expect(JSON.stringify(before.structured)).not.toContain(SECRET);
    expect((await detail('RCP-17')).answer_unread).toBe(true);
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: oldImplementer,
          role: 'implementer',
          agent_label: 'orca-w3',
          run_id: runId,
        },
        next,
      ),
      'validation',
    );
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: oldImplementer,
          role: 'implementer',
          agent_label: 'orca-w3',
        },
        next,
      ),
      'forbidden',
    );
    await h.a.close();
    const implementerClosed = await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
        'Mcp-Session-Id': oldImplementer,
      },
    });
    expect(implementerClosed.ok).toBe(true);
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: 'wrong-session',
          role: 'implementer',
          agent_label: 'orca-w3',
        },
        next,
      ),
      'forbidden',
    );
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: oldImplementer,
          role: 'implementer',
          agent_label: 'wrong',
        },
        next,
      ),
      'forbidden',
    );
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: oldImplementer,
          role: 'implementer',
          agent_label: 'orca-w3',
        },
        h.b,
      ),
      'forbidden',
    );
    const nextId = (expectOk(await h.call('whoami', {}, next)).structured as { session_id: string })
      .session_id;
    const liveStream = h.server.runtime.mcp.hasStream.bind(h.server.runtime.mcp);
    const noStream = vi
      .spyOn(h.server.runtime.mcp, 'hasStream')
      .mockImplementation((id) => (id === nextId ? false : liveStream(id)));
    try {
      expectToolError(
        await h.call(
          'recover_run_session',
          {
            target_run_id: runId,
            previous_session_id: oldImplementer,
            role: 'implementer',
            agent_label: 'orca-w3',
          },
          next,
        ),
        'forbidden',
      );
    } finally {
      noStream.mockRestore();
    }
    const recovered = expectOk(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: oldImplementer,
          role: 'implementer',
          agent_label: 'orca-w3',
        },
        next,
      ),
    );
    expect(recovered.structured).toMatchObject({ target_run_id: runId, recovered: true });
    expect(JSON.stringify(recovered)).not.toContain(oldImplementer);
    const read = expectOk(await h.call('get_item', readArgs, next));
    expect(read.text).toContain(SECRET);
    expect((await detail('RCP-17')).answer_unread).toBe(false);
  });

  it('recovers a named coordinator without resuming or signaling its parked run', async () => {
    h = await startHarness();
    const claimed = await claim();
    const runId = claimed.structured.run_id as string;
    const shown = expectOk(await h.call('get_item', { id: 'RCP-17', view: 'full' }));
    expect(JSON.stringify(shown.structured)).not.toContain(coordinatorSessionId);
    expect(JSON.stringify(shown.structured)).not.toContain('session_client');
    const name = 'c'.repeat(100);
    h.server.runtime.db.sqlite.prepare('UPDATE runs SET orchestrator = ? WHERE id = ?').run(
      JSON.stringify({
        ...ORCHESTRATOR,
        name,
        session_id: coordinatorSessionId,
        session_client: 'codex',
      }),
      runId,
    );
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    expectOk(
      await h.call('park_run', {
        run_id: runId,
        reason: 'Waiting for owner answer',
        waiting_on: { orchestrator: true },
      }),
    );
    const row = () =>
      h!.server.runtime.db.sqlite
        .prepare(
          'SELECT state, lease_expires_at, last_signal_at, orchestrator FROM runs WHERE id = ?',
        )
        .get(runId) as {
        state: string;
        lease_expires_at: string | null;
        last_signal_at: string;
        orchestrator: string;
      };
    const before = row();
    await h.b.close();
    const coordinatorClosed = await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
        'Mcp-Session-Id': coordinatorSessionId,
      },
    });
    expect(coordinatorClosed.ok).toBe(true);
    const next = await h.connect({ name: 'codex-mcp-client', version: '1.0.0' });
    const readArgs = {
      id: 'RCP-17',
      run_id: runId,
      agent_label: name,
      coordinator_dispatch_id: 'ctx_real1',
    };
    const denied = expectOk(await h.call('get_item', readArgs, next));
    expect(JSON.stringify(denied.structured)).not.toContain(SECRET);
    const wrongClient = await h.connect({ name: 'claude-code', version: '1.0.0' });
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: coordinatorSessionId,
          role: 'coordinator',
          agent_label: name,
          dispatch_id: 'ctx_real1',
        },
        wrongClient,
      ),
      'forbidden',
    );
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: coordinatorSessionId,
          role: 'coordinator',
          agent_label: name,
          dispatch_id: 'ctx_wrong',
        },
        next,
      ),
      'forbidden',
    );
    expect(row()).toEqual(before);
    expectOk(
      await h.call(
        'recover_run_session',
        {
          target_run_id: runId,
          previous_session_id: coordinatorSessionId,
          role: 'coordinator',
          agent_label: name,
          dispatch_id: 'ctx_real1',
        },
        next,
      ),
    );
    const after = row();
    expect(after.state).toBe('parked');
    expect(after.lease_expires_at).toBe(before.lease_expires_at);
    expect(after.last_signal_at).toBe(before.last_signal_at);
    expect(JSON.parse(after.orchestrator).session_id).not.toBe(coordinatorSessionId);
    const read = expectOk(await h.call('get_item', readArgs, next));
    expect(read.text).toContain(SECRET);
    expect(row().state).toBe('parked');
  });

  it('tells the coordinator of an answer, which stays unread until the agent reads it', async () => {
    h = await startHarness();
    const claimed = await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);

    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await step(relay);
    expect(sent).toEqual([]);

    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await step(relay);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('run:run_home1');
    expect(sent[0]!.body).toContain('RCP-17 was updated from the owner side in Docket (answer).');
    expect(sent[0]!.body).toContain('dispatch ctx_real1');
    expect(sent[0]!.body).toContain("Don't call get_item RCP-17");
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    const attempts = h.server.runtime.db.sqlite
      .prepare('SELECT attempt_count, state FROM question_relays WHERE question_id = ?')
      .get(asked.structured.question_id) as { attempt_count: number; state: string };
    expect(attempts).toEqual({ attempt_count: 1, state: 'pending' });

    // The relay's read delivered nothing, and left the run as it was. DKT-662: with several
    // questions on, that is live: the run went on when the answer was saved (DKT-650).
    const after = await detail('RCP-17');
    expect(after.answer_unread).toBe(true);
    expect(after.item.runs[0]!.run_state).toBe('live');

    const read = expectOk(
      await h.call('get_item', { id: 'RCP-17', run_id: claimed.structured.run_id }),
    );
    expect(read.text).toContain(SECRET);
    expect((await detail('RCP-17')).answer_unread).toBe(false);
  });

  it('routes a child-run answer to that child run’s recorded coordinator', async () => {
    h = await startHarness();
    const parent = await claim();
    const child = expectOk(
      await h.call('start_run', {
        id: 'RCP-17',
        parent_run_id: parent.structured.run_id,
        agent_label: 'child-worker',
        orchestrator: {
          name: 'child-coordinator',
          dispatch_id: 'ctx_child1',
          run_id: 'run_childhome1',
          session_id: coordinatorSessionId,
        },
      }),
    );
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(
      await h.call('ask_owner', {
        id: 'RCP-17',
        run_id: child.structured.run_id,
        ...askForm('Which unit?'),
      }),
    );
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await step(relay);
    expect(relay.state.hold).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain(`Docket run ${child.structured.run_id}`);
    expect(sent[0]!.body).toContain('dispatch ctx_child1');
    expect(sent[0]!.body).not.toContain(`Docket run ${parent.structured.run_id}`);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    expect((await detail('RCP-17')).answer_unread).toBe(true);
  });

  it('undelivers one answer when its ended asking run falls outside the item run list', async () => {
    h = await startHarness();
    const claimed = await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    const sql = h.server.runtime.db.sqlite;
    sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(claimed.structured.run_id);
    const addEnded = sql.prepare(
      `INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at,
         last_signal_kind, created_at, updated_at)
       VALUES (?, 'RCP-17', 'claude', 1, 'finished', ?, 'session', ?, ?)`,
    );
    for (let n = 0; n < 6; n += 1) {
      h.server.clock.advance(1_000);
      const at = h.server.clock.now().toISOString();
      addEnded.run(`run_later${n}`, at, at, at);
    }
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    const shown = await detail('RCP-17');
    expect(shown.item.runs).toHaveLength(5);
    await step(relay);
    expect(sent).toEqual([]);
    expect(relay.state.hold).toBeNull();
    expect(relay.state.undelivered).toContainEqual(
      expect.objectContaining({ reason: 'answer_relay_run_missing', item: 'RCP-17' }),
    );
    expect((await detail('RCP-17')).answer_unread).toBe(true);
  });

  it('wakes the recorded coordinator after the asking run ended, without reading the answer', async () => {
    h = await startHarness();
    const claimed = await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    h.server.runtime.db.sqlite
      .prepare("UPDATE runs SET state = 'finished' WHERE id = ?")
      .run(claimed.structured.run_id);
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await step(relay);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('run:run_home1');
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    expect((await detail('RCP-17')).answer_unread).toBe(true);
  });

  it('keeps an ended-run answer separate from a replacement lead update', async () => {
    h = await startHarness();
    const first = await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    h.server.runtime.db.sqlite
      .prepare("UPDATE runs SET state = 'finished' WHERE id = ?")
      .run(first.structured.run_id);
    await claim();
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await api('POST', '/api/items/RCP-17/notes', { text: 'A second owner update.' });
    await step(relay);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain(`Docket run ${first.structured.run_id}`);
    expect(sent[0]!.body).toContain('(answer)');
    expect(sent[0]!.body).not.toContain('(note)');
    expect((await detail('RCP-17')).answer_unread).toBe(true);

    h.server.clock.advance(60_000);
    await relay.flushDue();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toContain('(note)');
    expect(sent[1]!.body).not.toContain('(answer)');
    expect(sent[1]!.requestId).not.toBe(sent[0]!.requestId);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  it('records a failed send attempt without claiming delivery or reading the answer', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent, { ok: false, code: 'send_refused', transient: false }, () => {
      const row = h!.server.runtime.db.sqlite
        .prepare('SELECT attempt_count AS n FROM question_relays')
        .get() as { n: number };
      expect(row.n).toBe(1);
    });
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await step(relay);
    expect(sent).toHaveLength(1);
    const row = h.server.runtime.db.sqlite
      .prepare(
        'SELECT attempt_count, state, acknowledged_at FROM question_relays WHERE question_id = ?',
      )
      .get(asked.structured.question_id) as {
      attempt_count: number;
      state: string;
      acknowledged_at: string | null;
    };
    expect(row).toEqual({ attempt_count: 1, state: 'pending', acknowledged_at: null });
    expect((await detail('RCP-17')).answer_unread).toBe(true);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  it('records an attempt without resuming the original parked run', async () => {
    h = await startHarness();
    const claimed = await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    h.server.runtime.db.sqlite
      .prepare("UPDATE runs SET state = 'parked' WHERE id = ?")
      .run(claimed.structured.run_id);
    const qrl = h.server.runtime.db.sqlite
      .prepare('SELECT id FROM question_relays WHERE question_id = ?')
      .get(asked.structured.question_id) as { id: string };
    const relayClient = await h.connect({ name: 'docket-relay', version: '1.0' });
    expectToolError(
      await h.call(
        'record_question_relay_attempt',
        {
          relay_id: qrl.id,
          attempt_key: 'must-reject-run-signal',
          dispatch_id: 'ctx_real1',
          run_id: claimed.structured.run_id,
        },
        relayClient,
      ),
      'validation',
    );
    await step(relay);
    expect(sent).toHaveLength(1);
    expectToolError(
      await h.call(
        'ack_question_relay',
        {
          question_id: asked.structured.question_id,
          coordinator: 'producer-x',
          agent_label: 'producer-x',
          dispatch_id: 'ctx_real1',
          run_id: claimed.structured.run_id,
        },
        relayClient,
      ),
      'validation',
    );
    const state = h.server.runtime.db.sqlite
      .prepare('SELECT state FROM runs WHERE id = ?')
      .get(claimed.structured.run_id) as { state: string };
    expect(state.state).toBe('parked');
    expect((await detail('RCP-17')).answer_unread).toBe(true);
  });

  it('delivers a bounded relay for a synthetic 100-character recorded coordinator', async () => {
    h = await startHarness();
    const name = 'c'.repeat(100);
    const claimed = await claim();
    h.server.runtime.db.sqlite
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(
        JSON.stringify({ ...ORCHESTRATOR, name, session_id: coordinatorSessionId }),
        claimed.structured.run_id,
      );
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await step(relay);
    expect(sent).toHaveLength(1);
    const coordinator = h.b;
    expectToolError(
      await h.call(
        'ack_question_relay',
        {
          question_id: asked.structured.question_id,
          coordinator: name,
          agent_label: 'wrong',
          dispatch_id: 'ctx_real1',
        },
        coordinator,
      ),
      'forbidden',
    );
    expectToolError(
      await h.call(
        'ack_question_relay',
        {
          question_id: asked.structured.question_id,
          coordinator: name,
          agent_label: name,
          dispatch_id: 'ctx_other',
        },
        coordinator,
      ),
      'forbidden',
    );
    const ack = {
      question_id: asked.structured.question_id,
      coordinator: name,
      agent_label: name,
      dispatch_id: 'ctx_real1',
    };
    expectOk(await h.call('ack_question_relay', ack, coordinator));
    expectOk(await h.call('ack_question_relay', ack, coordinator));
    expectToolError(
      await h.call('ack_question_relay', { ...ack, dispatch_id: 'ctx_other' }, coordinator),
      'forbidden',
    );
    for (const fields of [
      { run_id: 'run_other', agent_label: name, coordinator_dispatch_id: 'ctx_real1' },
      {
        run_id: claimed.structured.run_id,
        agent_label: name,
        coordinator_dispatch_id: 'ctx_other',
      },
      {
        run_id: claimed.structured.run_id,
        agent_label: 'wrong',
        coordinator_dispatch_id: 'ctx_real1',
      },
    ]) {
      const denied = expectOk(await h.call('get_item', { id: 'RCP-17', ...fields }, coordinator));
      expect(JSON.stringify(denied.structured)).not.toContain(SECRET);
      expect(denied.text).not.toContain(SECRET);
    }
    const otherSession = await h.connect({ name: 'codex-mcp-client', version: '1.0.0' });
    const spoofed = {
      id: 'RCP-17',
      run_id: claimed.structured.run_id,
      agent_label: name,
      coordinator_dispatch_id: 'ctx_real1',
    };
    const deniedOther = expectOk(await h.call('get_item', spoofed, otherSession));
    expect(JSON.stringify(deniedOther.structured)).not.toContain(SECRET);
    expect(deniedOther.text).not.toContain(SECRET);
    expectToolError(await h.call('ack_question_relay', ack, otherSession), 'forbidden');
    expect((await detail('RCP-17')).answer_unread).toBe(true);
    const read = expectOk(
      await h.call(
        'get_item',
        {
          id: 'RCP-17',
          run_id: claimed.structured.run_id,
          agent_label: name,
          coordinator_dispatch_id: 'ctx_real1',
        },
        coordinator,
      ),
    );
    expect(read.text).toContain(SECRET);
  });

  it('reuses one Docket attempt when an uncertain send retries the same Orca request', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const result = { ok: false, code: 'runtime_unavailable', transient: true };
    const relay = makeRelay(sent, result);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    await step(relay);
    expect(sent).toHaveLength(3);
    result.ok = true;
    result.code = 'sent';
    result.transient = false;
    h.server.clock.advance(5_000);
    await relay.flushDue();
    expect(sent).toHaveLength(4);
    const count = h.server.runtime.db.sqlite
      .prepare('SELECT attempt_count AS n FROM question_relays WHERE question_id = ?')
      .get(asked.structured.question_id) as { n: number };
    expect(count.n).toBe(1);
    expect(new Set(sent.map((row) => `${row.to}:${row.subject}:${row.body}`)).size).toBe(1);
  });

  it('holds a relay when the named coordinator changes before send', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    h.server.runtime.db.sqlite.prepare('UPDATE runs SET orchestrator = ? WHERE item_id = ?').run(
      JSON.stringify({
        ...ORCHESTRATOR,
        name: 'different-producer',
        session_id: coordinatorSessionId,
      }),
      'RCP-17',
    );
    await step(relay);
    expect(sent).toEqual([]);
    expect(relay.state.hold?.reason).toBe('answer_relay_target_changed');
    const count = h.server.runtime.db.sqlite
      .prepare('SELECT attempt_count AS n FROM question_relays WHERE question_id = ?')
      .get(asked.structured.question_id) as { n: number };
    expect(count.n).toBe(0);
    expect((await detail('RCP-17')).answer_unread).toBe(true);
  });

  it('sends nothing when Docket refuses the record-before-send attempt', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    await api(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: asked.structured.question_id,
        text: SECRET,
      }),
    );
    h.server.runtime.db.sqlite
      .prepare("UPDATE question_relays SET state = 'withdrawn' WHERE question_id = ?")
      .run(asked.structured.question_id);
    await step(relay);
    expect(sent).toEqual([]);
    expect(relay.state.undelivered).toContainEqual(
      expect.objectContaining({ reason: 'send_failed' }),
    );
    expect((await detail('RCP-17')).answer_unread).toBe(true);
  });

  it('batches an owner note for the coordinator, naming the dispatch as information', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    await api('POST', '/api/items/RCP-17/notes', { text: SECRET });
    await step(relay);
    expect(sent).toEqual([]);
    h.server.clock.advance(60_000);
    await step(relay);
    expect(sent.map((message) => message.to)).toEqual(['run:run_home1']);
    expect(sent[0]!.body).toContain('for information only: Docket run');
    expect(sent[0]!.body).toContain('dispatch ctx_real1.');
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  it('classifies what the owner really writes', async () => {
    h = await startHarness();
    const cursor = await cursorNow();
    const before = await detail('RCP-17');

    await api('PATCH', '/api/items/RCP-17', {
      expected_version: before.item.version,
      title: 'A new title',
      acceptance: ['One thing is true'],
    });
    const edited = await detail('RCP-17');
    await api('PATCH', '/api/items/RCP-17', {
      expected_version: edited.item.version,
      outcome_md: 'A new outcome',
      description_md: 'A new description',
    });
    const again = await detail('RCP-17');
    await api('PATCH', '/api/items/RCP-17', {
      expected_version: again.item.version,
      priority: again.item.priority === 2 ? 1 : 2,
    });
    await api('POST', '/api/items/RCP-17/notes', { text: SECRET });
    await api('POST', '/api/decisions', {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      title: 'A decision',
      decision: 'Decided.',
    });

    expectOk(await h.call('link_items', { from: 'RCP-19', to: 'RCP-17', type: 'blocks' }));
    const linked = await detail('RCP-17');
    const link = linked.links.find((row) => row.from === 'RCP-19' && row.to === 'RCP-17');
    await api('DELETE', `/api/links/${link!.link_id}`);

    const row = await detail('RCP-14');
    await api('POST', '/api/items/RCP-14/cancel', {
      expected_version: row.item.version,
      reason: SECRET,
    });

    const seen = (await feedSince(cursor)).map((event) => ({
      type: event.type,
      item: event.item_id,
      kinds: classifyEvent(event)?.kinds ?? null,
    }));
    const kindsOf = (type: string, item = 'RCP-17') =>
      seen.filter((event) => event.type === type && event.item === item).map((e) => e.kinds);

    expect(kindsOf('item.updated')).toEqual([
      ['title', 'acceptance'],
      ['description', 'outcome'],
      null,
    ]);
    expect(kindsOf('owner_note.added')).toEqual([['note']]);
    expect(kindsOf('decision.published')).toEqual([['decision']]);
    // Added by an agent, removed by the owner.
    expect(kindsOf('link.added')).toEqual([null]);
    expect(kindsOf('link.removed')).toEqual([['blocker']]);
    expect(kindsOf('item.status_changed', 'RCP-14')).toContainEqual(['canceled']);
  });

  it('ignores what agents write, including on a ticket with a live lead', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    const cursor = await cursorNow();

    expectOk(await h.call('add_note', { id: 'RCP-17', text: 'An agent note.' }));
    const row = await detail('RCP-17');
    expectOk(
      await h.call('update_item', {
        id: 'RCP-17',
        expected_version: row.item.version,
        outcome_md: 'An agent outcome.',
      }),
    );

    const events = await feedSince(cursor);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map(classifyEvent)).toEqual(events.map(() => null));
    h.server.clock.advance(5 * 60_000);
    await step(relay);
    expect(sent).toEqual([]);
  });

  it('sends nothing for a ticket with no live lead', async () => {
    h = await startHarness();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);
    await api('POST', '/api/items/RCP-16/notes', { text: SECRET });
    await step(relay);
    h.server.clock.advance(60_000);
    await step(relay);
    expect(sent).toEqual([]);
    expect(relay.state.counters.no_live_lead).toBe(1);
    expect(relay.state.undelivered).toEqual([]);
  });

  it('tells the coordinator of the real run.resume_ready, and leaves the lead parked', async () => {
    h = await startHarness();
    await claim();
    const runId = (
      (await detail('RCP-17')).item.runs[0] as unknown as {
        run_id: string;
      }
    ).run_id;
    expectOk(
      await h.call('park_run', {
        run_id: runId,
        reason: 'Waiting for RCP-16.',
        waiting_on: { items: ['RCP-16'] },
      }),
    );
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await relay.pollOnce(undefined, 0);

    h.server.clock.advance(60_000);
    const doneAt = h.server.clock.now().toISOString();
    h.server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'done', closed_at = ?, updated_at = ? WHERE id = ?")
      .run(doneAt, doneAt, 'RCP-16');
    h.server.clock.advance(60_000);
    waitCheckOnce(h.server.runtime);

    const events = await feedSince('0');
    const ready = events.filter((event) => event.type === 'run.resume_ready');
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ item_id: 'RCP-17', actor: 'system' });

    await step(relay);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'run:run_home1', subject: 'Docket: RCP-17 can resume' });
    expect(sent[0]!.body).toMatch(/^What RCP-17 was waiting for has cleared in Docket\. /);
    expect((await detail('RCP-17')).item.runs[0]!.run_state).toBe('parked');
  });

  it('holds on the real feed when its cursor is ahead, without moving it', async () => {
    h = await startHarness();
    await claim();
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await step(relay);
    const cursor = relay.state.cursor!;
    relay.state.cursor = String(Number(cursor) + 50);
    await api('POST', '/api/items/RCP-17/notes', { text: SECRET });
    await step(relay);
    expect(relay.state.hold?.reason).toBe('cursor_ahead');
    expect(relay.state.cursor).toBe(String(Number(cursor) + 50));
    expect(sent).toEqual([]);
  });

  it('starts at the end of the real feed', async () => {
    h = await startHarness();
    await claim();
    await api('POST', '/api/items/RCP-17/notes', { text: SECRET });
    const sent: Sent[] = [];
    const relay = makeRelay(sent);
    await step(relay);
    h.server.clock.advance(5 * 60_000);
    await step(relay);
    expect(sent).toEqual([]);
  });
});
