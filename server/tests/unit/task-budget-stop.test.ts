import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  evaluateTaskBudget,
  pilotPairingRecorded,
  taskDecisionRecorded,
} from '../../src/domain/task-budget-stop.js';
import type { TaskUsageObservation } from '../../src/domain/usage.js';
import { ownerManualStatusMove } from '../../src/domain/workflow/transitions.js';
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
    const measured = { ...budget, warning_multiplier: 0.7, hard_multiplier: 1.25 };
    expect(evaluateTaskBudget(measured, sample(69)).state).toBe('within_budget');
    expect(evaluateTaskBudget(measured, sample(70)).state).toBe('warning');
    expect(evaluateTaskBudget(measured, sample(124)).state).toBe('warning');
    expect(evaluateTaskBudget(measured, sample(125)).state).toBe('stop');
  });
});

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const branch = 'eps5000/rcp-17-budget';
const path = 'C:/work/rcp-17-budget';
const orcaRef = {
  name: 'orca',
  dispatch_id: 'ctx_exact',
  task_id: 'task_exact',
  run_id: 'run_exact',
  worker_session_id: 'structured:session_exact',
};
let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(async () => {
  await d.cleanup();
});

function task(
  version = 1,
  model_tier: 'economy' | 'balanced' | 'quality' = 'economy',
  resliced = false,
  budgetOnly = false,
) {
  const contract = {
    contract_id: 'rcp-17-budget',
    version,
    task_id: 'RCP-17',
    parent_slice: 'RCP-1',
    fr_ids: ['FR-004'],
    outcome: 'Stop a budgeted task.',
    acceptance: [
      'Stop exact overrun.',
      resliced ? 'Return re-sliced handoff.' : 'Return partial handoff.',
    ],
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
    budget: budgetOnly ? { ...budget, output_tokens: budget.output_tokens + 10 } : budget,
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

function claimTask(
  document: string,
  session = 'task-session-1',
  orchestrator?: typeof orcaRef,
  client = 'codex',
) {
  const actor = d.agent(client, { session_id: session });
  const input = {
    id: 'RCP-17',
    agent_label: 'task-worker',
    branch,
    ...(orchestrator ? { orchestrator } : {}),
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
  async function usagePass(complete = true) {
    return d.server.request('/api/sync/usage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        records: [],
        run: {
          ok: true,
          partial: !complete,
          interval_ms: 300_000,
          coverage_complete: complete,
          backlog_files: complete ? 0 : 1,
        },
      }),
    });
  }

  it('ends an unattended over-budget task from a complete usage pass', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    attributedSample(runId);
    const response = await usagePass();
    expect(response.status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('stopped');
    expect((await usagePass()).status).toBe(200);
    expect(
      d
        .rows<{ type: string; actor_kind: string }>(
          "SELECT type, actor_kind FROM events WHERE item_id = 'RCP-17' AND summary LIKE '%Budget stop:%'",
        )
        .filter((event) => event.type === 'run.ended' && event.actor_kind === 'system'),
    ).toHaveLength(1);
  });

  it('stops on attributed totals despite a later unlinked turn in the workspace', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    attributedSample(runId);
    d.clock.advance(minutes(1));
    d.services.usage.ingest(d.read(), {
      records: [
        {
          key: 'codex:unlinked:1',
          client: 'codex',
          session_id: 'other-session',
          at: d.clock.now().toISOString(),
          workspace: path,
          model: 'gpt-6.2-sol',
          fresh_input: 1,
          cached_input: 0,
          cache_write: 0,
          cache_write_1h: 0,
          output: 0,
        },
      ],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    d.sql
      .prepare(
        "UPDATE usage_turns SET link = 'overhead', item_id = NULL WHERE key = 'codex:unlinked:1'",
      )
      .run();
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it('counts a collector turn at claim time when its session differs from the MCP session', async () => {
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
    );
    expect((await usagePass()).status).toBe(200);
    const { document } = task();
    const { runId } = claimTask(document);
    const root = mkdtempSync(join(tmpdir(), 'dkt-322-collector-'));
    try {
      const codex = join(root, 'codex');
      mkdirSync(codex);
      const logSession = '019b8c83-0e27-7dcb-9cab-742cd82eb779';
      writeFileSync(
        join(codex, 'session.jsonl'),
        [
          { type: 'session_meta', payload: { id: logSession, cwd: path } },
          {
            type: 'event_msg',
            timestamp: d.clock.now().toISOString(),
            payload: {
              type: 'token_count',
              info: {
                last_token_usage: { input_tokens: 150, cached_input_tokens: 0, output_tokens: 0 },
                total_token_usage: { total_tokens: 150 },
              },
            },
          },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n') + '\n',
      );
      const { collect } = await import(
        /* @vite-ignore */ pathToFileURL(
          join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'usage.mjs'),
        ).href
      );
      const collected = await collect(
        { state: null, settings: { enabled: true, workspaces: [path] } },
        {
          roots: { codex, claude: join(root, 'claude') },
          now: Date.now(),
          limits: { maxBytes: 4096, maxMs: 1000, maxRecords: 10, maxFiles: 10 },
        },
      );
      expect(collected.records).toHaveLength(1);
      expect(collected.records[0].session_id).toBe(logSession);
      expect(logSession).not.toBe('task-session-1');
      const response = await d.server.request('/api/sync/usage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          records: collected.records,
          run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
        }),
      });
      expect(response.status).toBe(200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it('stops from a real Claude collector turn with a separate MCP session', async () => {
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
    );
    expect((await usagePass()).status).toBe(200);
    const { document } = task();
    const { runId } = claimTask(document, 'mcp-claude-session', undefined, 'claude-code');
    const root = mkdtempSync(join(tmpdir(), 'dkt-322-claude-'));
    try {
      const claude = join(root, 'claude');
      mkdirSync(claude);
      const logSession = '66fa439c-b509-4634-aad8-82019ea6d4e5';
      writeFileSync(
        join(claude, 'session.jsonl'),
        `${JSON.stringify({
          timestamp: d.clock.now().toISOString(),
          sessionId: logSession,
          cwd: path,
          message: {
            id: 'msg_claude_budget_1',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 150, cache_read_input_tokens: 0, output_tokens: 0 },
          },
        })}\n`,
      );
      const { collect } = await import(
        /* @vite-ignore */ pathToFileURL(
          join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'usage.mjs'),
        ).href
      );
      const collected = await collect(
        { state: null, settings: { enabled: true, workspaces: [path] } },
        {
          roots: { codex: join(root, 'codex'), claude },
          now: Date.now(),
          limits: { maxBytes: 4096, maxMs: 1000, maxRecords: 10, maxFiles: 10 },
        },
      );
      expect(collected.records).toHaveLength(1);
      expect(collected.records[0]).toMatchObject({
        client: 'claude-code',
        session_id: logSession,
        fresh_input: 150,
      });
      expect(logSession).not.toBe('mcp-claude-session');
      const response = await d.server.request('/api/sync/usage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          records: collected.records,
          run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
        }),
      });
      expect(response.status).toBe(200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it('does not inspect an untouched over-budget run on an empty pass', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
    );
    expect((await usagePass()).status).toBe(200);
    d.clock.advance(minutes(1));
    d.sql
      .prepare(
        `INSERT INTO usage_turns
      (key, project_key, item_id, link, client, session_id, at, workspace, model,
       fresh_input, cached_input, cache_write, cache_write_1h, output, received_at)
      VALUES ('codex:unseen:1', 'RCP', 'RCP-17', 'ticket', 'codex', 'task-session-1', ?, ?,
        'gpt-6.2-sol', 150, 0, 0, 0, 0, ?)`,
      )
      .run(d.clock.now().toISOString(), path.toLowerCase(), d.clock.now().toISOString());
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'open',
    );
  });

  it('backfills a live task run when migration 0055 reaches an existing database', () => {
    const { document } = task();
    const { runId } = claimTask(document);
    d.sql.exec('DROP TABLE usage_budget_pending');
    d.sql.exec('DROP INDEX runs_item_state');
    d.sql.exec(
      readFileSync(join(process.cwd(), 'src/db/migrations/0055_usage_budget_pending.sql'), 'utf8'),
    );
    expect(
      d.rows<{ run_id: string }>("SELECT run_id FROM usage_budget_pending WHERE state = 'pending'"),
    ).toEqual([{ run_id: runId }]);
  });

  it('settles at most 128 queued runs per pass and records terminal and pin reasons', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
    );
    expect((await usagePass()).status).toBe(200);
    d.sql
      .prepare(
        "UPDATE items SET status_pin = 'progress', status_pin_by = 'owner' WHERE id = 'RCP-17'",
      )
      .run();
    d.sql.prepare('INSERT INTO usage_budget_pending (run_id) VALUES (?)').run(runId);
    const now = d.clock.now().toISOString();
    const insertRun = d.sql.prepare(`INSERT INTO runs
      (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at)
      VALUES (?, 'RCP-17', 'codex', 0, 'finished', ?, 'report', ?, ?)`);
    const insertPending = d.sql.prepare('INSERT INTO usage_budget_pending (run_id) VALUES (?)');
    for (let i = 0; i < 129; i++) {
      const id = `run_terminal_${String(i).padStart(3, '0')}`;
      insertRun.run(id, now, now, now);
      insertPending.run(id);
    }
    expect((await usagePass()).status).toBe(200);
    expect(
      d.rows<{ run_id: string }>("SELECT run_id FROM usage_budget_pending WHERE state = 'pending'"),
    ).toHaveLength(2);
    expect(
      d.row<{ reason: string }>('SELECT reason FROM usage_budget_pending WHERE run_id = ?', runId)
        .reason,
    ).toBe('owner_pin');
    expect((await usagePass()).status).toBe(200);
    expect(
      d.rows<{ run_id: string }>("SELECT run_id FROM usage_budget_pending WHERE state = 'pending'"),
    ).toEqual([]);
    expect(
      d.row<{ reason: string }>(
        "SELECT reason FROM usage_budget_pending WHERE run_id = 'run_terminal_128'",
      ).reason,
    ).toBe('run_finished');
  });

  it('uses the item and state index to find only live task runs for ingestion', () => {
    const plan = d.rows<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT id, workspace, created_at
      FROM runs WHERE item_id = 'RCP-17' AND state IN ('open', 'needs_input', 'parked')
      AND json_type(external, '$.docket_task') IS NOT NULL`);
    expect(plan.map((row) => row.detail).join(' ')).toContain('runs_item_state');
  });

  it('clears a below-limit candidate and requeues a corrected higher sample', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    attributedSample(runId, 80);
    expect((await usagePass()).status).toBe(200);
    expect(
      d.rows<{ run_id: string }>("SELECT run_id FROM usage_budget_pending WHERE state = 'pending'"),
    ).toEqual([]);
    d.services.usage.ingest(d.read(), {
      records: [
        {
          key: 'codex:budget:1',
          client: 'codex',
          session_id: 'task-session-1',
          at: d.clock.now().toISOString(),
          workspace: path,
          model: 'gpt-6.2-sol',
          fresh_input: 150,
          cached_input: 0,
          cache_write: 0,
          cache_write_1h: 0,
          output: 0,
        },
      ],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it.each(['incomplete', 'unmatched', 'nonbuild', 'owner_pin'] as const)(
    'does not auto stop %s usage or custody',
    async (mode) => {
      const { document } = task();
      const { runId } = claimTask(document);
      attributedSample(runId);
      if (mode === 'unmatched')
        d.sql
          .prepare(
            "UPDATE usage_turns SET link = 'overhead', item_id = NULL WHERE key = 'codex:budget:1'",
          )
          .run();
      if (mode === 'nonbuild')
        d.sql.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-17'").run();
      if (mode === 'owner_pin')
        d.sql
          .prepare(
            "UPDATE items SET status_pin = 'progress', status_pin_by = 'owner' WHERE id = 'RCP-17'",
          )
          .run();
      expect((await usagePass(mode !== 'incomplete')).status).toBe(200);
      expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
        'open',
      );
    },
  );

  it('reevaluates a pinned over-budget task after the owner clears its pin', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    attributedSample(runId);
    d.sql
      .prepare(
        "UPDATE items SET status_pin = 'progress', status_pin_by = 'owner' WHERE id = 'RCP-17'",
      )
      .run();
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'open',
    );
    expect(
      d.row<{ state: string; reason: string }>(
        'SELECT state, reason FROM usage_budget_pending WHERE run_id = ?',
        runId,
      ),
    ).toEqual({ state: 'released', reason: 'owner_pin' });
    d.write(OWNER_ACTOR, (w, s) => s.items.clearStatusPin(w, { id: 'RCP-17' }));
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it.each(['review decision', 'packet withdrawal', 'design review return'])(
    'requeues a held task through the shared %s owner status move',
    async (route) => {
      const { document } = task();
      const { runId } = claimTask(document);
      attributedSample(runId);
      d.sql
        .prepare(
          "UPDATE items SET status_pin = 'progress', status_pin_by = 'owner' WHERE id = 'RCP-17'",
        )
        .run();
      expect((await usagePass()).status).toBe(200);
      expect(
        d.row<{ reason: string }>('SELECT reason FROM usage_budget_pending WHERE run_id = ?', runId)
          .reason,
      ).toBe('owner_pin');

      // All three owner recovery routes call ownerManualStatusMove, which
      // decides and writes the replacement pin in the same transaction.
      d.write(OWNER_ACTOR, (w) => {
        const inverse = ownerManualStatusMove(w, 'RCP-17', 'progress', d.server.runtime.config);
        w.event({
          type: 'item.status_changed',
          item_id: 'RCP-17',
          project_key: 'RCP',
          summary: `Owner ${route} resumed RCP-17`,
          inverse,
        });
      });
      expect(
        d.row<{ status_pin: string | null }>("SELECT status_pin FROM items WHERE id = 'RCP-17'")
          .status_pin,
      ).toBeNull();
      expect((await usagePass()).status).toBe(200);
      expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
        'finished',
      );
    },
  );

  it('requeues a held task when Undo reverses an owner pin', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    attributedSample(runId);
    const mutation = d.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test-owner-pin', args: {} },
      (w) => {
        const inverse = w.update('items', 'RCP-17', {
          status_pin: 'progress',
          status_pin_at: w.now,
          status_pin_by: 'owner',
        });
        w.event({
          type: 'item.updated',
          item_id: 'RCP-17',
          project_key: 'RCP',
          summary: 'Owner pinned RCP-17',
          inverse: [inverse],
        });
      },
    ).mutation_id;
    expect((await usagePass()).status).toBe(200);
    expect(
      d.row<{ reason: string }>('SELECT reason FROM usage_budget_pending WHERE run_id = ?', runId)
        .reason,
    ).toBe('owner_pin');
    d.write(OWNER_ACTOR, (w, s) => s.undo.undo(w, { mutation_id: mutation }));
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it('stops an over-budget task child while its ordinary ticket lead stays open', async () => {
    const { document } = task();
    const parent = d.write(d.agent('codex', { session_id: 'lead-session' }), (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'lead',
        branch,
        workspace: { branch, base_sha: base },
      }),
    ).run_id;
    const worker = d.agent('codex', { session_id: 'task-session-1' });
    const child = d.write(worker, (w, s) =>
      s.runs.startRun(w, {
        parent_run_id: parent,
        id: 'RCP-17',
        agent_label: 'task-worker',
        workspace: { path, branch, base_sha: base },
        external: {
          docket_task: {
            contract_document_version_id: document,
            phase: 'implementation',
            head_sha: head,
            changed_files: [],
            focused_tests: ['focused proof pending'],
            unresolved_facts: [],
            next_action: 'Stop at budget.',
            evidence: [],
          },
        },
      }),
    ).run_id;
    attributedSample(child);
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', child).state).toBe(
      'finished',
    );
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', parent).state).toBe(
      'open',
    );
  });

  it('a stale or incomplete pass cannot stop or permanently suppress a later fresh stop', async () => {
    const { document } = task();
    const { runId } = claimTask(document);
    attributedSample(runId);
    d.clock.advance(minutes(21));
    expect(d.write(SYSTEM_ACTOR, (w, s) => s.taskBudget.stopFromUsage(w)).stopped).toBe(0);
    expect((await usagePass(false)).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'open',
    );
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
  });

  it.each(['parked', 'needs_input'] as const)(
    'late complete usage stops an over-budget %s task before it resumes',
    async (state) => {
      const { document } = task();
      const { runId } = claimTask(document);
      attributedSample(runId);
      d.sql.prepare('UPDATE runs SET state = ? WHERE id = ?').run(state, runId);
      expect((await usagePass()).status).toBe(200);
      expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
        'finished',
      );
    },
  );

  it('lets a different contract on the same ticket claim after a task stop', async () => {
    const first = task();
    const { runId, input } = claimTask(first.document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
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
    // A later row update must not move the authoritative end-event boundary.
    d.sql
      .prepare('UPDATE runs SET updated_at = ? WHERE id = ?')
      .run(new Date(d.clock.now().getTime() + 1).toISOString(), runId);
    const other = {
      ...first.contract,
      contract_id: 'rcp-17-other-task',
      version: 1,
      outcome: 'Complete a different task on the same ticket.',
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'other-task.json',
        kind: 'other',
        content_text: JSON.stringify(other),
      }),
    ).document_version_id;
    const second = d.agent('codex', { session_id: 'task-session-2' });
    expect(() => d.write(second, (w, s) => s.runs.claim(w, input))).toThrow('budget-stopped');
    const next = {
      ...input,
      external: {
        docket_task: { ...input.external.docket_task, contract_document_version_id: document },
      },
    };
    expect(() =>
      d.write(second, (w, s) => s.runs.claim(w, { ...next, orchestrator: orcaRef })),
    ).toThrow('budget-stopped');
    const replacementRun = d.write(second, (w, s) => s.runs.claim(w, next)).run_id;
    expect(replacementRun).toMatch(/^run_/);
    const replacementPass = await usagePass();
    expect(replacementPass.status, await replacementPass.text()).toBe(200);
    expect(
      d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', replacementRun).state,
    ).toBe('open');
  });

  it('allows an unrelated ticket to reuse a stopped contract label', () => {
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO runs
      (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind,
       external, created_at, updated_at)
      VALUES ('run_other_ticket_stop', 'RCP-12', 'codex', 0, 'finished', ?, 'report', ?, ?, ?)`,
      )
      .run(
        now,
        JSON.stringify({
          docket_budget_stop: {
            item_id: 'RCP-12',
            contract_id: 'rcp-17-budget',
            task_id: 'task_reused_label',
            orca_task_id: 'task_reused_label',
          },
        }),
        now,
        now,
      );
    const { document } = task();
    expect(claimTask(document).runId).toMatch(/^run_/);
  });

  it('fences a recorded Orca task ID even without optional worker session custody', async () => {
    const first = task();
    const { runId, input } = claimTask(first.document);
    const partial = {
      name: orcaRef.name,
      dispatch_id: orcaRef.dispatch_id,
      task_id: orcaRef.task_id,
      run_id: orcaRef.run_id,
    };
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(partial), runId);
    attributedSample(runId);
    expect((await usagePass()).status).toBe(200);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'finished',
    );
    const other = {
      ...first.contract,
      contract_id: 'rcp-17-new-contract',
      outcome: 'Resliced outcome.',
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'new-contract.json',
        kind: 'other',
        content_text: JSON.stringify(other),
      }),
    ).document_version_id;
    const next = {
      ...input,
      orchestrator: partial,
      external: {
        docket_task: { ...input.external.docket_task, contract_document_version_id: document },
      },
    };
    const actor = d.agent('codex', { session_id: 'task-session-2' });
    expect(() => d.write(actor, (w, s) => s.runs.claim(w, next))).toThrow('budget-stopped');
    const replacement = d.write(actor, (w, s) =>
      s.runs.claim(w, {
        ...next,
        orchestrator: { ...partial, task_id: 'task_resliced' },
      }),
    ).run_id;
    expect(replacement).toMatch(/^run_/);
  });

  function splitPilotPairing(source: 'planning' | 'stopped' | 'stopped_ancestor' | 'forged_stop') {
    d.sql.prepare("UPDATE items SET split_from = 'RCP-12' WHERE id = 'RCP-17'").run();
    if (source === 'stopped_ancestor')
      d.sql.prepare("UPDATE items SET split_from = 'RCP-11' WHERE id = 'RCP-12'").run();
    if (source !== 'planning') {
      const sourceId = source === 'stopped_ancestor' ? 'RCP-11' : 'RCP-12';
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          `INSERT INTO runs
           (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind,
            external, created_at, updated_at)
           VALUES ('run_stopped_source', ?, 'codex', 1, 'finished', ?, 'report', ?, ?, ?)`,
        )
        .run(
          sourceId,
          now,
          JSON.stringify(
            source === 'forged_stop'
              ? {}
              : { docket_budget_stop: { stop_request_id: 'recorded-stop' } },
          ),
          now,
          now,
        );
      if (source === 'stopped_ancestor')
        d.sql.prepare("UPDATE runs SET is_lead = 0 WHERE id = 'run_stopped_source'").run();
      if (source === 'forged_stop') {
        d.sql
          .prepare(
            "UPDATE runs SET state = 'open', lease_expires_at = ? WHERE id = 'run_stopped_source'",
          )
          .run(new Date(d.clock.now().getTime() + minutes(60)).toISOString());
        d.services.runs.heartbeat(d.read(d.agent('codex')), {
          run_id: 'run_stopped_source',
          note: 'Forged budget stop namespace in a normal worker heartbeat.',
          external: { docket_budget_stop: { stop_request_id: 'forged-stop' } },
        });
      } else
        d.write(SYSTEM_ACTOR, (w) =>
          w.event({
            type: 'run.ended',
            summary: `${source === 'stopped_ancestor' ? 'Child run worker' : 'Lead run'} finished: Budget stop: fresh_input_hard_limit; Dispatch fenced.`,
            item_id: sourceId,
            project_key: 'RCP',
            data: {
              run_id: 'run_stopped_source',
              end_reason: 'finished',
              is_lead: source !== 'stopped_ancestor',
            },
          }),
        );
    }
    const initial = task();
    const contract = {
      ...initial.contract,
      version: 2,
      model_tier: 'quality' as const,
      task_class: 'api-route',
      trial_arm: 'B' as const,
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify(contract),
      }),
    ).document_version_id;
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO decision_records
         (id, project_key, scope_kind, scope_id, title, decision_md,
          authority, author, status, created_at, updated_at)
         VALUES ('dec_split_pairing', 'RCP', 'item', 'RCP-17', 'Split pilot pairing', ?,
                 'owner', 'owner', 'active', ?, ?)`,
      )
      .run(
        JSON.stringify({
          kind: 'model_pilot_pairing',
          arm: 'B',
          pilot_task_id: 'RCP-17',
          contract_document_version_id: document,
          task_class: 'api-route',
          contract_ref: 'https://example.com/frozen-contract',
          baseline_ref: 'https://example.com/arm-a',
          candidate_ref: 'https://example.com/arm-b',
          reason: 'The owner paired this exact split pilot contract for arm B.',
        }),
        now,
        now,
      );
    return { contract, document };
  }

  it('allows an exact-version arm B pairing after a planning split without a budget stop', () => {
    const { document } = splitPilotPairing('planning');
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', document)).toBe(true);
    expect(claimTask(document).runId).toMatch(/^run_/);
  });

  it('requires a measured paired result after a budget-stopped source is split', () => {
    const { contract, document } = splitPilotPairing('stopped');
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', document)).toBe(false);
    expect(() => claimTask(document)).toThrow('paired model evidence');
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO decision_records
         (id, project_key, scope_kind, scope_id, title, decision_md,
          authority, author, status, created_at, updated_at)
         VALUES ('dec_measured_split', 'RCP', 'item', 'RCP-17', 'Measured split result', ?,
                 'owner', 'owner', 'active', ?, ?)`,
      )
      .run(
        JSON.stringify({
          kind: 'model_escalation_pilot',
          task_class: 'api-route',
          baseline_ref: 'https://example.com/measured-baseline',
          candidate_ref: 'https://example.com/measured-candidate',
          quality: 'same_or_better',
          metric: 'total_time_ms',
          baseline_value: 100,
          candidate_value: 70,
          reason: 'Measured paired result authorizes the replacement model tier.',
        }),
        now,
        now,
      );
    const measuredDocument = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify({
          ...contract,
          version: 3,
          trial_arm: undefined,
          model_escalation_decision_id: 'dec_measured_split',
        }),
      }),
    ).document_version_id;
    expect(claimTask(measuredDocument).runId).toMatch(/^run_/);
  });

  it('requires measured evidence when any split ancestor was budget-stopped', () => {
    const { document } = splitPilotPairing('stopped_ancestor');
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', document)).toBe(false);
    expect(() => claimTask(document)).toThrow('paired model evidence');
  });

  it('ignores a forged stop marker without a server-authored stop event', () => {
    const { document } = splitPilotPairing('forged_stop');
    expect(
      d.row<{ external: string }>("SELECT external FROM runs WHERE id = 'run_stopped_source'")
        .external,
    ).toContain('forged-stop');
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', document)).toBe(true);
    expect(claimTask(document).runId).toMatch(/^run_/);
  });

  it('holds a pairing when the split ancestry cycles', () => {
    const { document } = splitPilotPairing('planning');
    d.sql.prepare("UPDATE items SET split_from = 'RCP-17' WHERE id = 'RCP-12'").run();
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', document)).toBe(false);
  });

  it.each(['balanced', 'quality'] as const)(
    'requires paired evidence for every %s task contract, without split_from',
    (tier) => {
      const higher = task(1, tier);
      expect(() => claimTask(higher.document)).toThrow('Task contract document');
      const referenced = d.write(d.agent(), (w, s) =>
        s.documents.put(w, {
          item_id: 'RCP-17',
          name: 'budget-task.json',
          kind: 'other',
          content_text: JSON.stringify({
            ...higher.contract,
            version: 2,
            task_class: 'api-route',
            model_escalation_decision_id: 'dec_missing',
          }),
        }),
      ).document_version_id;
      expect(() => claimTask(referenced)).toThrow('paired model evidence');
    },
  );

  it('accepts a producer-run pairing record scoped to the epic for a higher-tier trial arm', () => {
    const higher = task(1, 'quality');
    const contract = {
      ...higher.contract,
      task_class: 'api-route',
      trial_arm: 'B' as const,
      version: 2,
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify(contract),
      }),
    ).document_version_id;
    expect(() => claimTask(document)).toThrow('paired model evidence');
    d.sql.prepare("UPDATE items SET producer = 'producer' WHERE id = 'RCP-1'").run();
    const producer = d.agent('codex', { session_id: 'producer-session' });
    const producerRun = d.write(producer, (w, s) =>
      s.runs.claim(w, { id: 'RCP-1', agent_label: 'producer' }),
    ).run_id;
    const pairing = d.write({ ...producer, run_id: producerRun }, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'epic', id: 'RCP-1' },
        title: 'Paired model trial',
        building_ticket_id: 'RCP-17',
        decision: JSON.stringify({
          kind: 'model_pilot_pairing',
          arm: 'B',
          pilot_task_id: 'RCP-17',
          contract_document_version_id: document,
          task_class: 'api-route',
          contract_ref: 'https://example.com/frozen-contract',
          baseline_ref: 'https://example.com/arm-a',
          candidate_ref: 'https://example.com/arm-b',
          reason: 'Producer recorded the frozen matched contract for the paired arm B trial.',
        }),
        provenance: 'agent',
      }),
    );
    const { runId, actor } = claimTask(document);
    expect(runId).toMatch(/^run_/);
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', document)).toBe(true);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        pairing.id,
        'model_pilot_pairing',
        'api-route',
        undefined,
        document,
      ),
    ).toBe(true);
    expect(
      d.row<{ epic_id: string }>("SELECT epic_id FROM items WHERE id = 'RCP-12'").epic_id,
    ).toBe('RCP-1');
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-12', 'api-route', document)).toBe(false);
    d.write(actor, (w, s) =>
      s.runs.finish(w, {
        run_id: runId,
        result: 'finished',
        summary: 'Pilot trial completed.',
      }),
    );
    const revised = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify({
          ...contract,
          version: 3,
          outcome: 'A different pilot outcome.',
        }),
      }),
    ).document_version_id;
    expect(pilotPairingRecorded(d.server.runtime.db, 'RCP-17', 'api-route', revised)).toBe(false);
    expect(() => claimTask(revised, 'task-session-2')).toThrow('paired model evidence');
  });

  it('lets an economy-tier trial contract run before its pairing is recorded', () => {
    const initial = task();
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify({
          ...initial.contract,
          version: 2,
          trial_arm: 'B',
          task_class: 'api-route',
        }),
      }),
    ).document_version_id;
    expect(claimTask(document).runId).toMatch(/^run_/);
  });

  it('refuses an agent pairing without a producer or pilot run provenance', () => {
    const { document } = task();
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO decision_records
      (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,provenance,created_at,updated_at)
      VALUES ('dec_unbound_pairing','RCP','epic','RCP-1','Unbound pairing',?,'agent','codex','active','agent',?,?)`,
      )
      .run(
        JSON.stringify({
          kind: 'model_pilot_pairing',
          arm: 'B',
          pilot_task_id: 'RCP-17',
          contract_document_version_id: document,
          task_class: 'api-route',
          contract_ref: 'https://example.com/frozen-contract',
          baseline_ref: 'https://example.com/arm-a',
          candidate_ref: 'https://example.com/arm-b',
          reason: 'This decision has no source run or decision publication event.',
        }),
        now,
        now,
      );
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        'dec_unbound_pairing',
        'model_pilot_pairing',
        'api-route',
        undefined,
        document,
      ),
    ).toBe(false);
  });

  it('accepts a pilot-ticket run pairing on the epic, but not a relayed instruction', () => {
    const { document } = task();
    const { actor, runId } = claimTask(document, 'pilot-session');
    const input = {
      project: 'RCP',
      scope: { kind: 'epic' as const, id: 'RCP-1' },
      title: 'Arm B pairing',
      building_ticket_id: 'RCP-17',
      decision: JSON.stringify({
        kind: 'model_pilot_pairing',
        arm: 'B',
        pilot_task_id: 'RCP-17',
        contract_document_version_id: document,
        task_class: 'api-route',
        contract_ref: 'https://example.com/frozen-contract',
        baseline_ref: 'https://example.com/arm-a',
        candidate_ref: 'https://example.com/arm-b',
        reason: 'Pilot run recorded the frozen matched contract for arm B.',
      }),
    };
    const pairing = d.write({ ...actor, run_id: runId }, (w, s) =>
      s.decisions.publish(w, { ...input, provenance: 'agent' }),
    );
    const relayed = d.write({ ...actor, run_id: runId }, (w, s) =>
      s.decisions.publish(w, {
        ...input,
        title: 'Relayed arm B pairing',
        provenance: 'relayed',
        relayed_from: 'Unconfirmed instruction from another person',
      }),
    );
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        pairing.id,
        'model_pilot_pairing',
        'api-route',
        undefined,
        document,
      ),
    ).toBe(true);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        relayed.id,
        'model_pilot_pairing',
        'api-route',
        undefined,
        document,
      ),
    ).toBe(false);
  });

  it('does not dispatch a task contract on an epic producer run', () => {
    const { document } = task();
    d.sql
      .prepare(
        "UPDATE items SET type = 'Epic', epic_id = NULL, status = 'planning' WHERE id = 'RCP-17'",
      )
      .run();
    expect(() => claimTask(document)).toThrow('Build ticket');
  });

  it('accepts only typed active policy decisions with valid scope and authority', () => {
    const insert = d.sql.prepare(
      `INSERT INTO decision_records
       (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, status, created_at, updated_at)
       VALUES (?, 'RCP', 'item', 'RCP-17', 'Budget pilot', 'Measured policy', ?, 'test', ?, ?, ?)`,
    );
    const now = d.clock.now().toISOString();
    insert.run('dec_agent', 'agent', 'active', now, now);
    insert.run('dec_withdrawn', 'owner', 'withdrawn', now, now);
    insert.run('dec_owner', 'owner', 'active', now, now);
    const evidence = JSON.stringify({
      kind: 'model_escalation_pilot',
      task_class: 'api-route',
      baseline_ref: 'https://example.com/baseline',
      candidate_ref: 'https://example.com/candidate',
      quality: 'same_or_better',
      metric: 'total_time_ms',
      baseline_value: 100,
      candidate_value: 70,
      reason: 'Paired pilot shows the same quality with less total time.',
    });
    d.sql
      .prepare(
        "INSERT INTO decision_records (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, status, created_at, updated_at) VALUES ('dec_pilot', 'RCP', 'item', 'RCP-17', 'Paired pilot', ?, 'owner', 'owner', 'active', ?, ?)",
      )
      .run(evidence, now, now);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        'dec_agent',
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(false);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        'dec_withdrawn',
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(false);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        'dec_owner',
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(false);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        'dec_pilot',
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(true);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        'dec_pilot',
        'model_escalation_pilot',
        'different-class',
      ),
    ).toBe(false);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-12',
        'dec_pilot',
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(false);
  });

  it.each(['producer', 'pilot_ticket'] as const)(
    'accepts paired-result and budget-calibration decisions from the %s run',
    (source) => {
      const initial = task();
      if (source === 'producer')
        d.sql.prepare("UPDATE items SET producer = 'producer' WHERE id = 'RCP-1'").run();
      const actor = d.agent('codex', { session_id: `${source}-session` });
      const runId =
        source === 'producer'
          ? d.write(actor, (w, s) => s.runs.claim(w, { id: 'RCP-1', agent_label: 'producer' }))
              .run_id
          : claimTask(initial.document, `${source}-session`).runId;
      const evidenceActor = { ...actor, run_id: runId };
      const common = {
        project: 'RCP',
        scope: { kind: 'epic' as const, id: 'RCP-1' },
        building_ticket_id: 'RCP-17',
        provenance: 'agent' as const,
      };
      const result = d.write(evidenceActor, (w, s) =>
        s.decisions.publish(w, {
          ...common,
          title: 'Measured model result',
          decision: JSON.stringify({
            kind: 'model_escalation_pilot',
            task_class: 'api-route',
            baseline_ref: 'https://example.com/model-baseline',
            candidate_ref: 'https://example.com/model-candidate',
            quality: 'same_or_better',
            metric: 'total_time_ms',
            baseline_value: 100,
            candidate_value: 70,
            reason: 'Paired measurements support the higher model tier for this task class.',
          }),
        }),
      );
      const calibration = d.write(evidenceActor, (w, s) =>
        s.decisions.publish(w, {
          ...common,
          title: 'Measured budget calibration',
          decision: JSON.stringify({
            kind: 'budget_calibration_pilot',
            task_class: 'api-route',
            successful_ref: 'https://example.com/successful-run',
            stopped_ref: 'https://example.com/stopped-run',
            collector_lag_ms: 500,
            false_stop_rate: 0.05,
            warning_multiplier: 0.75,
            hard_multiplier: 1.25,
            reason: 'Paired successful and stopped runs calibrate the budget multipliers.',
          }),
        }),
      );
      expect(
        taskDecisionRecorded(
          d.server.runtime.db,
          'RCP-17',
          result.id,
          'model_escalation_pilot',
          'api-route',
        ),
      ).toBe(true);
      expect(
        taskDecisionRecorded(
          d.server.runtime.db,
          'RCP-17',
          calibration.id,
          'budget_calibration_pilot',
          'api-route',
          {
            warning_multiplier: 0.75,
            hard_multiplier: 1.25,
          },
        ),
      ).toBe(true);
      if (source === 'pilot_ticket')
        d.write(actor, (w, s) =>
          s.runs.finish(w, {
            run_id: runId,
            result: 'finished',
            summary: 'Pilot measurements complete.',
          }),
        );
      const elevated = d.write(d.agent(), (w, s) =>
        s.documents.put(w, {
          item_id: 'RCP-17',
          name: 'budget-task.json',
          kind: 'other',
          content_text: JSON.stringify({
            ...initial.contract,
            version: 2,
            model_tier: 'quality',
            task_class: 'api-route',
            model_escalation_decision_id: result.id,
            budget: {
              ...budget,
              warning_multiplier: 0.75,
              hard_multiplier: 1.25,
              policy_decision_id: calibration.id,
            },
          }),
        }),
      ).document_version_id;
      expect(claimTask(elevated, 'elevated-session').runId).toMatch(/^run_/);
    },
  );

  it('refuses paired-result and calibration records from a run other than the named pilot', () => {
    const initial = task();
    const { actor, runId } = claimTask(initial.document, 'unrelated-session');
    const common = {
      project: 'RCP',
      scope: { kind: 'epic' as const, id: 'RCP-1' },
      building_ticket_id: 'RCP-12',
      provenance: 'agent' as const,
    };
    const result = d.write({ ...actor, run_id: runId }, (w, s) =>
      s.decisions.publish(w, {
        ...common,
        title: 'Unrelated model result',
        decision: JSON.stringify({
          kind: 'model_escalation_pilot',
          task_class: 'api-route',
          baseline_ref: 'https://example.com/model-baseline',
          candidate_ref: 'https://example.com/model-candidate',
          quality: 'same_or_better',
          metric: 'total_time_ms',
          baseline_value: 100,
          candidate_value: 70,
          reason: 'This record was published from a run other than its named pilot.',
        }),
      }),
    );
    const calibration = d.write({ ...actor, run_id: runId }, (w, s) =>
      s.decisions.publish(w, {
        ...common,
        title: 'Unrelated budget calibration',
        decision: JSON.stringify({
          kind: 'budget_calibration_pilot',
          task_class: 'api-route',
          successful_ref: 'https://example.com/successful-run',
          stopped_ref: 'https://example.com/stopped-run',
          collector_lag_ms: 500,
          false_stop_rate: 0.05,
          warning_multiplier: 0.75,
          hard_multiplier: 1.25,
          reason: 'This record was published from a run other than its named pilot.',
        }),
      }),
    );
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        result.id,
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(false);
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        calibration.id,
        'budget_calibration_pilot',
        'api-route',
        {
          warning_multiplier: 0.75,
          hard_multiplier: 1.25,
        },
      ),
    ).toBe(false);
  });

  it.each(['model_escalation_pilot', 'budget_calibration_pilot', 'model_pilot_pairing'] as const)(
    'refuses %s published by an epic child verifier instead of the producer lead',
    (kind) => {
      const { document } = task();
      d.sql.prepare("UPDATE items SET producer = 'producer' WHERE id = 'RCP-1'").run();
      const producer = d.agent('codex', { session_id: 'producer-session' });
      const lead = d.write(producer, (w, s) =>
        s.runs.claim(w, {
          id: 'RCP-1',
          agent_label: 'producer',
        }),
      ).run_id;
      const verifier = d.agent('codex', { session_id: 'verifier-session' });
      const child = d.write(verifier, (w, s) =>
        s.runs.startRun(w, {
          id: 'RCP-1',
          parent_run_id: lead,
          agent_label: 'verifier',
        }),
      ).run_id;
      const data =
        kind === 'model_escalation_pilot'
          ? {
              kind,
              task_class: 'api-route',
              baseline_ref: 'https://example.com/model-baseline',
              candidate_ref: 'https://example.com/model-candidate',
              quality: 'same_or_better',
              metric: 'total_time_ms',
              baseline_value: 100,
              candidate_value: 70,
              reason: 'A child verifier cannot authorize the measured model tier result.',
            }
          : kind === 'budget_calibration_pilot'
            ? {
                kind,
                task_class: 'api-route',
                successful_ref: 'https://example.com/successful-run',
                stopped_ref: 'https://example.com/stopped-run',
                collector_lag_ms: 500,
                false_stop_rate: 0.05,
                warning_multiplier: 0.75,
                hard_multiplier: 1.25,
                reason: 'A child verifier cannot authorize the budget calibration result.',
              }
            : {
                kind,
                arm: 'B',
                pilot_task_id: 'RCP-17',
                contract_document_version_id: document,
                task_class: 'api-route',
                contract_ref: 'https://example.com/frozen-contract',
                baseline_ref: 'https://example.com/arm-a',
                candidate_ref: 'https://example.com/arm-b',
                reason: 'A child verifier cannot authorize the paired trial arm.',
              };
      const decision = d.write({ ...verifier, run_id: child }, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'epic', id: 'RCP-1' },
          title: 'Child verifier pilot authority',
          decision: JSON.stringify(data),
          building_ticket_id: 'RCP-17',
          provenance: 'agent',
        }),
      );
      expect(
        taskDecisionRecorded(
          d.server.runtime.db,
          'RCP-17',
          decision.id,
          kind,
          'api-route',
          kind === 'budget_calibration_pilot'
            ? { warning_multiplier: 0.75, hard_multiplier: 1.25 }
            : undefined,
          kind === 'model_pilot_pairing' ? document : undefined,
        ),
      ).toBe(false);
    },
  );

  it('refuses an epic lead whose label is not the recorded producer', () => {
    d.sql.prepare("UPDATE items SET producer = 'producer' WHERE id = 'RCP-1'").run();
    const actor = d.agent('codex', { session_id: 'other-lead-session' });
    const runId = d.write(actor, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-1',
        agent_label: 'other-lead',
      }),
    ).run_id;
    const result = d.write({ ...actor, run_id: runId }, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'epic', id: 'RCP-1' },
        title: 'Other lead result',
        provenance: 'agent',
        decision: JSON.stringify({
          kind: 'model_escalation_pilot',
          task_class: 'api-route',
          baseline_ref: 'https://example.com/model-baseline',
          candidate_ref: 'https://example.com/model-candidate',
          quality: 'same_or_better',
          metric: 'total_time_ms',
          baseline_value: 100,
          candidate_value: 70,
          reason: 'An epic lead with a different label is not the recorded producer.',
        }),
      }),
    );
    expect(
      taskDecisionRecorded(
        d.server.runtime.db,
        'RCP-17',
        result.id,
        'model_escalation_pilot',
        'api-route',
      ),
    ).toBe(false);
  });

  it('requires paired policy evidence before a measured multiplier can govern a run', () => {
    const initial = task();
    const contract = {
      ...initial.contract,
      task_class: 'api-route',
      budget: {
        ...budget,
        warning_multiplier: 0.7,
        hard_multiplier: 1.25,
        policy_decision_id: 'dec_budget',
      },
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify(contract),
      }),
    ).document_version_id;
    expect(() => claimTask(document)).toThrow('measured budget multiplier');
    const now = d.clock.now().toISOString();
    const decision = JSON.stringify({
      kind: 'budget_calibration_pilot',
      task_class: 'api-route',
      successful_ref: 'https://example.com/successful',
      stopped_ref: 'https://example.com/stopped',
      collector_lag_ms: 3000,
      false_stop_rate: 0.01,
      warning_multiplier: 0.7,
      hard_multiplier: 1.25,
      reason: 'Measured paired distributions support these limits.',
    });
    d.sql
      .prepare(
        `INSERT INTO decision_records
      (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,created_at,updated_at)
      VALUES ('dec_budget','RCP','item','RCP-17','Budget pilot',?,'owner','owner','active',?,?)`,
      )
      .run(decision, now, now);
    const { runId } = claimTask(document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
    expect(attributedSample(runId, 125)).toMatchObject({
      state: 'stop',
      limits: { warning_multiplier: 0.7, hard_multiplier: 1.25 },
    });
  });

  it('records one partial exit with exact counters and producer note, then replays safely', () => {
    const { document } = task();
    const { runId } = claimTask(document, 'task-session-1', orcaRef);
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
      d.row<{ actor_kind: string; summary: string }>(
        "SELECT actor_kind, summary FROM events WHERE item_id = 'RCP-17' AND type = 'run.ended' AND json_extract(data, '$.run_id') = ?",
        runId,
      ),
    ).toMatchObject({
      actor_kind: 'system',
      summary: expect.stringContaining('Lead run finished: Budget stop:'),
    });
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

  it('holds when the Docket task lacks a complete recorded Orca identity', () => {
    const { document } = task();
    const { runId } = claimTask(document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify({ name: 'orca', dispatch_id: 'ctx_exact', run_id: 'run_exact' }), runId);
    expect(attributedSample(runId).state).toBe('unknown');
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify({ ...orcaRef, worker_session_id: null }), runId);
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('unknown');
  });

  it('refuses unowned custody, stale coverage, wrong dispatch, and a concurrent finish', () => {
    const { document } = task();
    const { runId, actor } = claimTask(document);
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('unknown');
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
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

  it.each(['epic', 'owner_override'] as const)('never stops a %s run', (mode) => {
    const { document } = task();
    const { runId } = claimTask(document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
    attributedSample(runId);
    if (mode === 'epic') d.sql.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-17'").run();
    else
      d.sql
        .prepare(
          "UPDATE items SET status_pin = 'progress', status_pin_by = 'owner' WHERE id = 'RCP-17'",
        )
        .run();
    expect(d.services.taskBudget.observe(d.read(), runId).state).toBe('unknown');
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', runId).state).toBe(
      'open',
    );
  });

  it('keeps the stopped task closed despite new versions, budget, punctuation, or scope edits', () => {
    const { document } = task();
    const { runId, input } = claimTask(document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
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
    const stoppedItem = d.services.items.get(d.read(), { id: 'RCP-17', view: 'standard' }).item;
    expect(stoppedItem.status).toBe('progress');
    expect(() =>
      d.write(d.agent('codex', { session_id: 'task-session-2' }), (w, s) =>
        s.items.setStatus(w, {
          id: 'RCP-17',
          status: 'canceled',
          reason: 'Producer is re-slicing.',
        }),
      ),
    ).toThrow('successor custody');
    expect(d.row<{ status: string }>("SELECT status FROM items WHERE id = 'RCP-17'").status).toBe(
      'progress',
    );
    const next = d.agent('codex', { session_id: 'task-session-2' });
    expect(() => d.write(next, (w, s) => s.runs.claim(w, input))).toThrow('Re-slice');
    const versionOnly = task(2);
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...input,
          external: {
            docket_task: {
              ...input.external.docket_task,
              contract_document_version_id: versionOnly.document,
            },
          },
        }),
      ),
    ).toThrow('Re-slice');
    const budgetOnly = task(3, 'economy', false, true);
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...input,
          external: {
            docket_task: {
              ...input.external.docket_task,
              contract_document_version_id: budgetOnly.document,
            },
          },
        }),
      ),
    ).toThrow('Re-slice');
    const revised = task(4, 'economy', true);
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...input,
          external: {
            docket_task: {
              ...input.external.docket_task,
              contract_document_version_id: revised.document,
            },
          },
        }),
      ),
    ).toThrow('Re-slice');
    const punctuation = {
      ...revised.contract,
      version: 5,
      acceptance: revised.contract.acceptance.map((criterion) => `${criterion}!`),
    };
    const punctuated = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify(punctuation),
      }),
    ).document_version_id;
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...input,
          external: {
            docket_task: {
              ...input.external.docket_task,
              contract_document_version_id: punctuated,
            },
          },
        }),
      ),
    ).toThrow('Re-slice');
  });

  it.each(['ready', 'done', 'canceled'] as const)(
    'lets the owner override a budget stop by moving the ticket to %s',
    (status) => {
      const { document } = task();
      const { runId } = claimTask(document);
      d.sql
        .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
        .run(JSON.stringify(orcaRef), runId);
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
      d.write(OWNER_ACTOR, (w, s) =>
        s.items.setStatus(w, {
          id: 'RCP-17',
          status,
          reason: 'Owner override after reviewing the stopped work.',
        }),
      );
      expect(d.row<{ status: string }>("SELECT status FROM items WHERE id = 'RCP-17'").status).toBe(
        status,
      );
    },
  );

  it('does not reopen the stopped task even with paired model evidence', () => {
    const first = task();
    const { runId, input } = claimTask(first.document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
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
    const higher = task(2, 'quality', true);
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
    ).toThrow('Task contract document does not satisfy');
    const now = d.clock.now().toISOString();
    const evidence = JSON.stringify({
      kind: 'model_escalation_pilot',
      task_class: 'api-route',
      baseline_ref: 'https://example.com/baseline',
      candidate_ref: 'https://example.com/candidate',
      quality: 'same_or_better',
      metric: 'total_time_ms',
      baseline_value: 100,
      candidate_value: 70,
      reason: 'Paired pilot shows the same quality with less total time.',
    });
    d.sql
      .prepare(
        `INSERT INTO decision_records
      (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,created_at,updated_at)
      VALUES ('dec_pilot','RCP','item','RCP-17','Model pilot',?,'owner','owner','active',?,?)`,
      )
      .run(evidence, now, now);
    const allowed = {
      ...higher.contract,
      task_class: 'api-route',
      model_escalation_decision_id: 'dec_pilot',
      version: 3,
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: 'RCP-17',
        name: 'budget-task.json',
        kind: 'other',
        content_text: JSON.stringify(allowed),
      }),
    ).document_version_id;
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...input,
          external: {
            docket_task: { ...input.external.docket_task, contract_document_version_id: document },
          },
        }),
      ),
    ).toThrow('Re-slice');
  });

  it('requires paired pilot evidence when a split replacement raises model tier', () => {
    const first = task();
    const { runId, input } = claimTask(first.document);
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(JSON.stringify(orcaRef), runId);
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
    const criterion = d.sql.prepare(`INSERT INTO acceptance_criteria
      (id,item_id,position,text,created_at,updated_at) VALUES (?,'RCP-17',?,?,?,?)`);
    const at = d.clock.now().toISOString();
    criterion.run('acr_budget_1', 1, 'Finish the smaller outcome.', at, at);
    criterion.run('acr_budget_2', 2, 'Report the partial handoff.', at, at);
    const originalVersion = d.row<{ version: number }>(
      "SELECT version FROM items WHERE id = 'RCP-17'",
    ).version;
    const replacement = d.write(d.agent(), (w, s) =>
      s.items.create(w, {
        project: 'RCP',
        type: 'Implementation',
        title: 'Smaller replacement task',
        outcome_md: 'Finish the remaining budget stop outcome.',
        status: 'planning',
        priority: 2,
        split_from: {
          id: 'RCP-17',
          expected_version: originalVersion,
          move: [1],
          copy: [2],
          relation: 'none',
        },
      }),
    ).id;
    // DKT-561: a Build split now needs producer triage and a scope pass before
    // this Ready replacement can reach the paired model evidence gate.
    d.sql
      .prepare(
        `UPDATE items SET status = 'ready', shared_none_at = ?,
        midflight_reason = 'planning_miss', midflight_note = 'Original task exceeded its budget.',
        estimate = '{"build":1,"review":0.5,"land":0.5}' WHERE id = ?`,
      )
      .run(at, replacement);
    d.sql
      .prepare(
        `INSERT INTO scope_results
        (id, item_id, result, reasons_json, label, item_version, note_event_seq, created_at, updated_at)
        SELECT 'scope_replacement', id, 'pass', '["letter"]', 'verifier', version,
          (SELECT max(seq) FROM events WHERE item_id = items.id), ?, ?
        FROM items WHERE id = ?`,
      )
      .run(at, at, replacement);
    const contract = {
      ...first.contract,
      contract_id: `${replacement.toLowerCase()}-budget`,
      task_id: replacement,
      model_tier: 'quality' as const,
      task_class: 'api-route',
      model_escalation_decision_id: 'dec_missing',
      acceptance: ['Finish the smaller outcome.', 'Report the partial handoff.'],
      allowed_files: first.contract.allowed_files.map((file) => ({ ...file, owner: replacement })),
      tests: { ...first.contract.tests, integration_owner: replacement },
      handoff_recipients: [replacement],
    };
    const document = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: replacement,
        name: 'replacement-task.json',
        kind: 'other',
        content_text: JSON.stringify(contract),
      }),
    ).document_version_id;
    const next = d.agent('codex', { session_id: 'replacement-session' });
    const replacementInput = {
      ...input,
      id: replacement,
      external: {
        docket_task: { ...input.external.docket_task, contract_document_version_id: document },
      },
    };
    expect(() => d.write(next, (w, s) => s.runs.claim(w, replacementInput))).toThrow(
      'paired model evidence',
    );
    const now = d.clock.now().toISOString();
    const pairingDocument = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: replacement,
        name: 'replacement-task.json',
        kind: 'other',
        content_text: JSON.stringify({
          ...contract,
          version: 2,
          trial_arm: 'B',
          model_escalation_decision_id: undefined,
        }),
      }),
    ).document_version_id;
    const pairing = JSON.stringify({
      kind: 'model_pilot_pairing',
      arm: 'B',
      pilot_task_id: replacement,
      contract_document_version_id: pairingDocument,
      task_class: 'api-route',
      contract_ref: 'https://example.com/replacement-contract',
      baseline_ref: 'https://example.com/replacement-arm-a',
      candidate_ref: 'https://example.com/replacement-arm-b',
      reason: 'A trial pairing alone cannot authorize a split replacement task.',
    });
    d.sql
      .prepare(
        `INSERT INTO decision_records
      (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,building_ticket_id,created_at,updated_at)
      VALUES ('dec_replacement_pairing','RCP','epic','RCP-1','Replacement pairing',?,'owner','owner','active',?,?,?)`,
      )
      .run(pairing, replacement, now, now);
    expect(() =>
      d.write(next, (w, s) =>
        s.runs.claim(w, {
          ...replacementInput,
          external: {
            docket_task: {
              ...replacementInput.external.docket_task,
              contract_document_version_id: pairingDocument,
            },
          },
        }),
      ),
    ).toThrow('paired model evidence');
    const evidence = JSON.stringify({
      kind: 'model_escalation_pilot',
      task_class: 'api-route',
      baseline_ref: 'https://example.com/baseline',
      candidate_ref: 'https://example.com/candidate',
      quality: 'same_or_better',
      metric: 'total_time_ms',
      baseline_value: 100,
      candidate_value: 70,
      reason: 'Paired pilot shows the same quality with less total time.',
    });
    d.sql
      .prepare(
        `INSERT INTO decision_records
      (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,created_at,updated_at)
      VALUES ('dec_replacement','RCP','item',?,'Model pilot',?,'owner','owner','active',?,?)`,
      )
      .run(replacement, evidence, now, now);
    const approved = d.write(d.agent(), (w, s) =>
      s.documents.put(w, {
        item_id: replacement,
        name: 'replacement-task.json',
        kind: 'other',
        content_text: JSON.stringify({
          ...contract,
          version: 3,
          model_escalation_decision_id: 'dec_replacement',
        }),
      }),
    ).document_version_id;
    const successor = d.write(next, (w, s) =>
      s.runs.claim(w, {
        ...replacementInput,
        external: {
          docket_task: {
            ...replacementInput.external.docket_task,
            contract_document_version_id: approved,
          },
        },
      }),
    );
    expect(successor.run_id).not.toBe(runId);
    d.sql
      .prepare("UPDATE runs SET workspace = json_set(workspace, '$.path', 'C:/wrong') WHERE id = ?")
      .run(successor.run_id);
    expect(() =>
      d.write(next, (w, s) =>
        s.items.setStatus(w, {
          id: 'RCP-17',
          status: 'canceled',
          reason: 'Wrong successor custody.',
        }),
      ),
    ).toThrow('successor custody');
    d.sql
      .prepare("UPDATE runs SET workspace = json_set(workspace, '$.path', ?) WHERE id = ?")
      .run(path, successor.run_id);
    expect(
      d.write(OWNER_ACTOR, (w, s) =>
        s.items.setStatus(w, {
          id: 'RCP-17',
          status: 'canceled',
          reason: 'Successor has exact custody.',
        }),
      ).status,
    ).toBe('canceled');
  });
});
