import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateTaskBudget, taskDecisionRecorded } from '../../src/domain/task-budget-stop.js';
import type { TaskUsageObservation } from '../../src/domain/usage.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

const budget = {
  fresh_input_tokens: 100,
  cached_input_tokens: 200,
  output_tokens: 40,
  active_minutes: 30,
};
const sample = (fresh_input: number, status: TaskUsageObservation['status'] = 'complete') =>
  ({
    status,
    task_id: 'DKT-1',
    observed_at: '2026-12-07T00:00:00.000Z',
    source_age_ms: 0,
    elapsed_ms: 60_000,
    turns: status === 'complete' ? 1 : null,
    fresh_input: status === 'complete' ? fresh_input : null,
    cached_input: status === 'complete' ? 0 : null,
    output: status === 'complete' ? 0 : null,
    collection_lag_ms: status === 'complete' ? 0 : null,
  }) satisfies TaskUsageObservation;

describe('task budget decision', () => {
  it('distinguishes below, warning, at hard limit and over hard limit', () => {
    expect(evaluateTaskBudget(budget, sample(79)).state).toBe('within_budget');
    expect(evaluateTaskBudget(budget, sample(80)).state).toBe('warning');
    expect(evaluateTaskBudget(budget, sample(149)).state).toBe('warning');
    expect(evaluateTaskBudget(budget, sample(150)).state).toBe('stop');
    expect(evaluateTaskBudget(budget, sample(151)).state).toBe('stop');
  });

  it.each(['off', 'stale', 'incomplete', 'unmatched', 'zero_turn'] as const)(
    'never passes %s coverage as zero',
    (status) => expect(evaluateTaskBudget(budget, sample(0, status)).state).toBe('unknown'),
  );

  it('stops at a zero cached allowance and the active time cap', () => {
    expect(
      evaluateTaskBudget(
        { ...budget, cached_input_tokens: 0 },
        {
          ...sample(0),
          cached_input: 1,
        },
      ).state,
    ).toBe('stop');
    expect(evaluateTaskBudget(budget, sample(0), 30 * 60_000).state).toBe('stop');
  });
  it('accepts a measured pilot multiplier as a policy input', () => {
    expect(evaluateTaskBudget(budget, sample(124), null, 1.25).state).toBe('warning');
    expect(evaluateTaskBudget(budget, sample(125), null, 1.25).state).toBe('stop');
  });
});

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const branch = 'eps5000/rcp-17-budget';
const path = 'C:/work/rcp-17-budget';
let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(async () => {
  await d.cleanup();
});

function task(version = 1, model_tier: 'economy' | 'quality' = 'economy') {
  const contract = {
    contract_id: 'rcp-17-budget',
    version,
    task_id: 'RCP-17',
    parent_slice: 'RCP-1',
    fr_ids: ['FR-004'],
    outcome: 'Stop a budgeted task.',
    acceptance: ['Stop exact overrun.', 'Return partial handoff.'],
    allowed_files: [
      {
        path: 'server/src/domain/example.ts',
        part: 'file:server/src/domain/example.ts',
        owner: 'RCP-17',
      },
    ],
    input: { name: 'source', version: '1', shape: 'Current source.' },
    output: { name: 'result', version: '1', shape: 'Task output.' },
    tests: { focused: ['tests/unit/example.test.ts'], integration_owner: 'RCP-17' },
    spec_sections: [{ document: 'docs/BUILD_SPEC.md' as const, section: '§5.3' }],
    workspace: { branch, base_ref: 'origin/main', base_sha: base },
    model_tier,
    budget,
    stop_action: 'Stop and re-slice.',
    handoff_recipients: ['RCP-17'],
  };
  const document = d.write(d.agent(), (w, s) =>
    s.documents.put(w, {
      item_id: 'RCP-17',
      name: 'budget-task.json',
      kind: 'other',
      content_text: JSON.stringify(contract),
    }),
  ).document_version_id;
  return { contract, document };
}

function claimTask(document: string, session = 'task-session-1') {
  const actor = d.agent('codex', { session_id: session });
  const input = {
    id: 'RCP-17',
    agent_label: 'task-worker',
    branch,
    workspace: { path, branch, base_sha: base },
    external: {
      docket_task: {
        contract_document_version_id: document,
        phase: 'implementation' as const,
        head_sha: head,
        changed_files: [],
        focused_tests: ['focused proof pending'],
        unresolved_facts: [],
        next_action: 'Stop at budget.',
        evidence: [],
      },
    },
  };
  const runId = d.write(actor, (w, s) => s.runs.claim(w, input)).run_id;
  return { actor, runId, input };
}

function attributedSample(runId: string, tokens = 150) {
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
  );
  d.services.usage.ingest(d.read(), {
    records: [],
    run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
  });
  d.clock.advance(minutes(1));
  d.services.usage.ingest(d.read(), {
    records: [
      {
        key: 'codex:budget:1',
        client: 'codex',
        session_id: 'task-session-1',
        at: d.clock.now().toISOString(),
        workspace: path,
        model: 'gpt-6.2-sol',
        fresh_input: tokens,
        cached_input: 0,
        cache_write: 0,
        cache_write_1h: 0,
        output: 0,
      },
    ],
    run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
  });
  return d.services.taskBudget.observe(d.read(), runId);
}

describe('exact task stop and producer handoff', () => {
  it('accepts only an active owner policy decision on this ticket or epic', () => {
    const insert = d.sql.prepare(
      `INSERT INTO decision_records
       (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, status, created_at, updated_at)
       VALUES (?, 'RCP', 'item', 'RCP-17', 'Budget pilot', 'Measured policy', ?, 'test', ?, ?, ?)`,
    );
    const now = d.clock.now().toISOString();
    insert.run('dec_agent', 'agent', 'active', now, now);
    insert.run('dec_withdrawn', 'owner', 'withdrawn', now, now);
    insert.run('dec_owner', 'owner', 'active', now, now);
    expect(taskDecisionRecorded(d.server.runtime.db, 'RCP-17', 'dec_agent')).toBe(false);
    expect(taskDecisionRecorded(d.server.runtime.db, 'RCP-17', 'dec_withdrawn')).toBe(false);
    expect(taskDecisionRecorded(d.server.runtime.db, 'RCP-17', 'dec_owner')).toBe(true);
    expect(taskDecisionRecorded(d.server.runtime.db, 'RCP-12', 'dec_owner')).toBe(false);
  });

  it('records one partial exit with exact counters and producer note, then replays safely', () => {
    const { document } = task();
    const { runId } = claimTask(document);
    d.sql.prepare('UPDATE runs SET orchestrator = ? WHERE id = ?').run(
      JSON.stringify({
        name: 'orca',
        dispatch_id: 'ctx_exact',
        run_id: 'orca-run',
      }),
      runId,
    );
    const before = attributedSample(runId);
    expect(before).toMatchObject({
      state: 'stop',
      reason: 'fresh_input_hard_limit',
      dispatch_id: 'ctx_exact',
      sample: { fresh_input: 150, status: 'complete' },
    });
    const input = {
      runId,
      dispatch_id: 'ctx_exact',
      contract_document_version_id: document,
      observed_at: before.sample!.observed_at!,
      stop_request_id: `budget-stop-${runId}`,
      stop_latency_ms: 37,
    };
    expect(d.write(SYSTEM_ACTOR, (w, s) => s.taskBudget.stop(w, input)).state).toBe('stopped');
    expect(d.write(SYSTEM_ACTOR, (w, s) => s.taskBudget.stop(w, input)).state).toBe('stopped');
    expect(
      d.row<{ state: string; exit_report: string }>(
        'SELECT state, exit_report FROM runs WHERE id = ?',
        runId,
      ),
    ).toMatchObject({ state: 'finished' });
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = 'RCP-17' AND type = 'producer_note.added'",
      ).n,
    ).toBe(1);
    const note = d.row<{ summary: string }>(
      "SELECT summary FROM events WHERE item_id = 'RCP-17' AND type = 'producer_note.added'",
    ).summary;
    expect(note).toContain('fresh 150');
    expect(note).toContain('stop latency 37 ms');
    expect(note).toContain('Re-slice');
  });

  it('refuses unowned custody, stale coverage, wrong dispatch, and a concurrent finish', () => {
    const { document } = task();
    const { runId, actor } = claimTask(document);
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('unknown');
    d.sql.prepare('UPDATE runs SET orchestrator = ? WHERE id = ?').run(
      JSON.stringify({
        name: 'orca',
        dispatch_id: 'ctx_exact',
        run_id: 'orca-run',
      }),
      runId,
    );
    const before = attributedSample(runId);
    const input = {
      runId,
      dispatch_id: 'ctx_wrong',
      contract_document_version_id: document,
      observed_at: before.sample!.observed_at!,
      stop_request_id: `budget-stop-${runId}`,
      stop_latency_ms: 37,
    };
    expect(() => d.write(SYSTEM_ACTOR, (w, s) => s.taskBudget.stop(w, input))).toThrow('changed');
    expect(() =>
      d.write(SYSTEM_ACTOR, (w, s) =>
        s.taskBudget.stop(w, {
          ...input,
          dispatch_id: 'ctx_exact',
          stop_request_id: 'unrelated-request',
        }),
      ),
    ).toThrow('changed');
    d.clock.advance(minutes(21));
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('unknown');
    expect(() =>
      d.write(SYSTEM_ACTOR, (w, s) => s.taskBudget.stop(w, { ...input, dispatch_id: 'ctx_exact' })),
    ).toThrow('changed');
    d.write(actor, (w, s) =>
      s.runs.finish(w, { run_id: runId, result: 'finished', summary: 'Worker finished.' }),
    );
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('ended');
    expect(() =>
      d.write(SYSTEM_ACTOR, (w, s) => s.taskBudget.stop(w, { ...input, dispatch_id: 'ctx_exact' })),
    ).toThrow('changed');
  });

  it('requires a newly versioned contract and a fresh session after the stop', () => {
    const { document } = task();
    const { runId, input } = claimTask(document);
    d.sql.prepare('UPDATE runs SET orchestrator = ? WHERE id = ?').run(
      JSON.stringify({
        name: 'orca',
        dispatch_id: 'ctx_exact',
        run_id: 'orca-run',
      }),
      runId,
    );
    const before = attributedSample(runId);
    d.write(SYSTEM_ACTOR, (w, s) =>
      s.taskBudget.stop(w, {
        runId,
        dispatch_id: 'ctx_exact',
        contract_document_version_id: document,
        observed_at: before.sample!.observed_at!,
        stop_request_id: `budget-stop-${runId}`,
        stop_latency_ms: 37,
      }),
    );
    const next = d.agent('codex', { session_id: 'task-session-2' });
    expect(() => d.write(next, (w, s) => s.runs.claim(w, input))).toThrow('Re-slice');
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          id: 'RCP-17',
          branch,
          workspace: { path, branch, base_sha: base },
        }),
      ),
    ).toThrow('re-sliced');
    const revised = task(2);
    const successor = d.write(next, (w, s) =>
      s.runs.claim(w, {
        ...input,
        external: {
          docket_task: {
            ...input.external.docket_task,
            contract_document_version_id: revised.document,
          },
        },
      }),
    );
    expect(successor.run_id).not.toBe(runId);
  });

  it('does not silently escalate a stopped task to a higher model tier', () => {
    const first = task();
    const { runId, input } = claimTask(first.document);
    d.sql.prepare('UPDATE runs SET orchestrator = ? WHERE id = ?').run(
      JSON.stringify({
        name: 'orca',
        dispatch_id: 'ctx_exact',
        run_id: 'orca-run',
      }),
      runId,
    );
    const before = attributedSample(runId);
    d.write(SYSTEM_ACTOR, (w, s) =>
      s.taskBudget.stop(w, {
        runId,
        dispatch_id: 'ctx_exact',
        contract_document_version_id: first.document,
        observed_at: before.sample!.observed_at!,
        stop_request_id: `budget-stop-${runId}`,
        stop_latency_ms: 37,
      }),
    );
    const higher = task(2, 'quality');
    const next = d.agent('codex', { session_id: 'task-session-2' });
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...input,
          external: {
            docket_task: {
              ...input.external.docket_task,
              contract_document_version_id: higher.document,
            },
          },
        }),
      ),
    ).toThrow('higher model tier');
  });
});
