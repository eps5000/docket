import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureTaskStart, renderContext } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderTaskHandoff, taskHandoffOf } from '../../src/domain/task-handoff.js';
import { forceStatus, startDomain, type Domain } from '../us1-helpers.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const branch = 'eps5000/rcp-17-task';
const contract = () => ({
  contract_id: 'rcp-17-build',
  version: 2,
  task_id: 'RCP-17',
  parent_slice: 'RCP-1',
  fr_ids: ['FR-003'],
  outcome: 'Build one small task.',
  acceptance: ['The task is done.', 'The interface holds.'],
  allowed_files: [
    {
      path: 'server/src/domain/example.ts',
      part: 'file:server/src/domain/example.ts',
      owner: 'RCP-17',
    },
  ],
  input: { name: 'source', version: '1', shape: 'Current branch source.' },
  output: { name: 'result', version: '2', shape: 'Task result.' },
  tests: { focused: ['unit/example.test.ts'], integration_owner: 'RCP-17' },
  spec_sections: [{ document: 'docs/BUILD_SPEC.md' as const, section: '§5.62' }],
  workspace: { branch, base_ref: 'origin/main', base_sha: base },
  model_tier: 'economy' as const,
  budget: {
    fresh_input_tokens: 1000,
    cached_input_tokens: 2000,
    output_tokens: 500,
    active_minutes: 60,
  },
  stop_action: 'Stop and return facts.',
  handoff_recipients: ['RCP-17'],
});
let contractVersionId: string;
const facts = () => ({
  contract_document_version_id: contractVersionId,
  phase: 'implementation' as const,
  head_sha: head,
  changed_files: ['server/src/domain/example.ts'],
  focused_tests: ['unit/example.test.ts passed'],
  unresolved_facts: ['remote head not observed'],
  next_action: 'Check the exact remote head before delivery.',
  evidence: [],
});
const input = () => ({
  id: 'RCP-17',
  agent_label: 'task-worker',
  branch,
  workspace: { path: 'C:/work/rcp-17', branch, base_sha: base },
  external: { docket_task: facts() },
});

let d: Domain;
const putContractOn = (itemId: string, name: string, value: ReturnType<typeof contract>) =>
  d.write(d.agent(), (w, s) =>
    s.documents.put(w, {
      item_id: itemId,
      name,
      kind: 'other',
      content_text: JSON.stringify(value),
    }),
  ).document_version_id;
const putContract = (value: ReturnType<typeof contract>) =>
  putContractOn('RCP-17', 'task-contract.json', value);
beforeEach(() => {
  d = startDomain();
  contractVersionId = putContract(contract());
});
afterEach(async () => {
  await d.cleanup();
});

describe('bounded task handoff', () => {
  it('renders only the named facts on one screen', () => {
    const brief = renderTaskHandoff(taskHandoffOf({ docket_task: facts() })!, contract());
    expect(brief).toContain('contract rcp-17-build v2');
    expect(brief).toContain(`head ${head}`);
    expect(brief).toContain('unit/example.test.ts passed');
    expect(brief).not.toMatch(/transcript|whole spec/i);
    expect(brief.length).toBeLessThanOrEqual(1800);
  });

  it('stores a generated immutable brief on a fresh claimed run and rejects the reused session', () => {
    const actor = d.agent('codex', { session_id: 'task-session-1' });
    const claimed = d.write(actor, (w, s) => s.runs.claim(w, input()));
    const row = d.row<{ path: string }>(
      `SELECT v.path FROM runs r JOIN document_versions v ON v.id = r.brief_document_version_id WHERE r.id = ?`,
      claimed.run_id,
    );
    const brief = readFileSync(join(d.server.runtime.config.paths.docs, row.path), 'utf8');
    expect(brief).toBe(renderTaskHandoff(facts(), contract()));
    expect(
      d.row<{ session_id: string }>('SELECT session_id FROM runs WHERE id = ?', claimed.run_id)
        .session_id,
    ).toBe('task-session-1');
    const context = d.services.context.getContext(d.read({ ...actor, run_id: claimed.run_id }), {
      id: 'RCP-17',
      budget: 'small',
      run_id: claimed.run_id,
    });
    expect(context.planning_docs).toEqual([]);
    const skill = readFileSync(
      fileURLToPath(new URL('../../../skills/docket-worker/SKILL.md', import.meta.url)),
      'utf8',
    );
    const count = (value: string) => Math.ceil(value.length / 4);
    const measured = measureTaskStart({
      system_tokens: 20, // controlled fixture; the live system envelope is not exposed
      tool_catalog_tokens: 12_578, // separately measured text catalog on DKT-280
      brief_tokens: count(brief),
      skills_tokens: count(skill),
      context_tokens: count(renderContext(context)),
      other_tokens: 0,
    });
    expect(measured.task_specific_tokens).toBe(
      measured.components.brief_tokens +
        measured.components.skills_tokens +
        measured.components.context_tokens,
    );
    expect(measured.task_specific_tokens).toBeLessThan(10_000);
    expect(measured.components.tool_catalog_tokens).toBeGreaterThan(
      measured.components.brief_tokens,
    );
    if (process.env.DOCKET_TOKEN_MEASURE === '1')
      console.info(
        `DKT-281 representative task start (controlled system fixture): ${JSON.stringify(measured)}`,
      );
    expect(() =>
      d.services.runs.heartbeat(d.read({ ...actor, run_id: claimed.run_id }), {
        run_id: claimed.run_id,
        external: { docket_task: null },
      }),
    ).toThrow('docket_task is fixed');
    const next = d.agent('codex', { session_id: 'task-session-2' });
    const held = d.fails(
      next,
      (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: claimed.run_id,
          ...input(),
          agent_label: 'fix-worker',
        }),
      'conflict',
    ); // The lead itself still owns the active task.
    expect(held.message).toContain('live lead');
  });

  it('starts one fresh child under a non-task lead, then requires a new session for the successor', () => {
    const lead = d.agent('codex', { session_id: 'lead-session' });
    const parent = d.write(lead, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'lead',
        branch,
        workspace: { branch, base_sha: base },
      }),
    ).run_id;
    d.fails(
      lead,
      (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: parent,
          ...input(),
        }),
      'validation',
    );
    const first = d.agent('codex', { session_id: 'task-session-1' });
    const child = d.write(first, (w, s) =>
      s.runs.startRun(w, {
        parent_run_id: parent,
        ...input(),
      }),
    ).run_id;
    expect(
      d.row<{ session_id: string }>('SELECT session_id FROM runs WHERE id = ?', child).session_id,
    ).toBe('task-session-1');
    d.fails(
      d.agent('codex', { session_id: 'task-session-2' }),
      (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: parent,
          ...input(),
        }),
      'conflict',
    ); // A live child retains custody even with a new session.
    d.write({ ...first, run_id: child }, (w, s) =>
      s.runs.finish(w, {
        run_id: child,
        result: 'finished',
        summary: 'Task complete',
        exit: { outcome: 'complete', left: [] },
      }),
    );
    d.fails(
      first,
      (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: parent,
          ...input(),
        }),
      'conflict',
    ); // A finished task cannot reuse its old session.
    const successor = d.agent('codex', { session_id: 'task-session-3' });
    expect(
      d.write(successor, (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: parent,
          ...input(),
          agent_label: 'successor',
        }),
      ).run_id,
    ).toMatch(/^run_/);
  });

  it('refuses stale branch, head and recovery proof before a child is written', () => {
    const lead = d.agent('codex', { session_id: 'lead-session' });
    const claimed = d.write(lead, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'lead',
        branch,
        workspace: { branch, base_sha: base },
      }),
    );
    d.write({ ...lead, run_id: claimed.run_id }, (w, s) =>
      s.evidence.reportCommit(w, {
        id: 'RCP-17',
        sha: head,
        branch,
        pushed: true,
        run_id: claimed.run_id,
      }),
    );
    const worker = d.agent('codex', { session_id: 'child-session' });
    d.fails(
      worker,
      (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: claimed.run_id,
          ...input(),
          external: { docket_task: { ...facts(), head_sha: 'c'.repeat(40) } },
        }),
      'conflict',
    );
    d.fails(
      worker,
      (w, s) =>
        s.runs.startRun(w, {
          parent_run_id: claimed.run_id,
          ...input(),
          workspace: { branch: 'wrong', base_sha: base },
        }),
      'validation',
    );
    const child = d.write(worker, (w, s) =>
      s.runs.startRun(w, {
        parent_run_id: claimed.run_id,
        ...input(),
      }),
    );
    d.fails(
      d.agent('codex', { session_id: 'replacement-session' }),
      (w, s) =>
        s.runs.recoverSession(w, {
          target_run_id: child.run_id,
          previous_session_id: 'wrong',
          role: 'implementer',
          agent_label: 'task-worker',
        }),
      'forbidden',
    );
    const recovered = d.write(d.agent('codex', { session_id: 'replacement-session' }), (w, s) =>
      s.runs.recoverSession(w, {
        target_run_id: child.run_id,
        previous_session_id: 'child-session',
        role: 'implementer',
        agent_label: 'task-worker',
      }),
    );
    expect(recovered.recovered).toBe(true);
    expect(
      d.row<{ session_id: string }>('SELECT session_id FROM runs WHERE id = ?', child.run_id)
        .session_id,
    ).toBe('replacement-session');
  });

  it('refuses a superseded contract document version and accepts the current version', () => {
    const stale = contractVersionId;
    contractVersionId = putContract({ ...contract(), version: 3 });
    const actor = d.agent('codex', { session_id: 'current-contract-session' });
    const refusal = d.fails(
      actor,
      (w, s) =>
        s.runs.claim(w, {
          ...input(),
          external: { docket_task: { ...facts(), contract_document_version_id: stale } },
        }),
      'validation',
    );
    expect(refusal.message).toContain('current bounded document version');
    const run = d.write(actor, (w, s) => s.runs.claim(w, input()));
    expect(run.run_id).toMatch(/^run_/);
  });

  it('refuses an older task contract even when a newer version is in another document', () => {
    const stale = contractVersionId;
    contractVersionId = putContractOn('RCP-17', 'task-contract-next.json', {
      ...contract(),
      version: 3,
    });
    const actor = d.agent('codex', { session_id: 'cross-document-session' });
    const refusal = d.fails(
      actor,
      (w, s) =>
        s.runs.claim(w, {
          ...input(),
          external: { docket_task: { ...facts(), contract_document_version_id: stale } },
        }),
      'validation',
    );
    expect(refusal.message).toContain('newer version');
    expect(d.write(actor, (w, s) => s.runs.claim(w, input())).run_id).toMatch(/^run_/);
  });

  it('refuses to reuse a task session for a different ticket', () => {
    const actor = d.agent('codex', { session_id: 'cross-item-session' });
    const first = d.write(actor, (w, s) => s.runs.claim(w, input())).run_id;
    d.write({ ...actor, run_id: first }, (w, s) =>
      s.runs.finish(w, {
        run_id: first,
        result: 'finished',
        summary: 'First task complete',
        exit: { outcome: 'complete', left: [] },
      }),
    );
    forceStatus(d, 'RCP-18', 'ready');
    const nextContract = {
      ...contract(),
      contract_id: 'rcp-18-build',
      task_id: 'RCP-18',
      allowed_files: contract().allowed_files.map((file) => ({ ...file, owner: 'RCP-18' })),
      workspace: { ...contract().workspace, branch: 'eps5000/rcp-18-task' },
    };
    const nextVersion = putContractOn('RCP-18', 'task-contract.json', nextContract);
    const refusal = d.fails(
      actor,
      (w, s) =>
        s.runs.claim(w, {
          ...input(),
          id: 'RCP-18',
          branch: nextContract.workspace.branch,
          workspace: { branch: nextContract.workspace.branch, base_sha: base },
          external: {
            docket_task: { ...facts(), contract_document_version_id: nextVersion },
          },
        }),
      'conflict',
    );
    expect(refusal.message).toContain('already held a task');
  });

  it('ends an earlier task child with its lead so a successor can claim', () => {
    const lead = d.agent('codex', { session_id: 'ended-lead-session' });
    const parent = d.write(lead, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'lead',
        branch,
        workspace: { branch, base_sha: base },
      }),
    ).run_id;
    const worker = d.agent('codex', { session_id: 'open-child-session' });
    const child = d.write(worker, (w, s) =>
      s.runs.startRun(w, { parent_run_id: parent, ...input() }),
    ).run_id;
    d.write({ ...lead, run_id: parent }, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: parent, reason: 'Lead handoff' }),
    );
    const successor = d.agent('codex', { session_id: 'successor-lead-session' });
    expect(d.row('SELECT state, end_reason FROM runs WHERE id = ?', child)).toEqual({
      state: 'interrupted',
      end_reason: 'released',
    });
    expect(d.write(successor, (w, s) => s.runs.claim(w, input())).run_id).toMatch(/^run_/);
  });

  it('refuses a contract for another task, off-contract files and an over-cap brief', () => {
    const actor = d.agent('codex', { session_id: 'contract-check-session' });
    contractVersionId = putContract({
      ...contract(),
      task_id: 'RCP-18',
      allowed_files: contract().allowed_files.map((file) => ({ ...file, owner: 'RCP-18' })),
    });
    expect(d.fails(actor, (w, s) => s.runs.claim(w, input()), 'validation').message).toContain(
      'must name this item',
    );
    contractVersionId = putContract({ ...contract(), version: 4 });
    expect(
      d.fails(
        actor,
        (w, s) =>
          s.runs.claim(w, {
            ...input(),
            external: {
              docket_task: { ...facts(), changed_files: ['server/src/domain/other.ts'] },
            },
          }),
        'validation',
      ).message,
    ).toContain('contract.allowed_files');
    const extra = Array.from({ length: 59 }, (_, i) => ({
      path: `server/src/domain/long-task-file-${String(i).padStart(2, '0')}.ts`,
      part: `file:long-task-${i}`,
      owner: 'RCP-17',
    }));
    contractVersionId = putContract({
      ...contract(),
      version: 5,
      allowed_files: [...contract().allowed_files, ...extra],
    });
    expect(d.fails(actor, (w, s) => s.runs.claim(w, input()), 'validation').message).toContain(
      'one screen',
    );
  });

  it('preserves ordinary claim and child-run behavior without docket_task', () => {
    const actor = d.agent('codex', { session_id: 'legacy-session' });
    const parent = d.write(actor, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'legacy',
        brief: 'Existing lead brief',
        branch,
        workspace: { branch, base_sha: base },
      }),
    ).run_id;
    const child = d.write({ ...actor, run_id: parent }, (w, s) =>
      s.runs.startRun(w, {
        id: 'RCP-17',
        parent_run_id: parent,
        agent_label: 'legacy-child',
        brief: 'Existing child brief',
      }),
    ).run_id;
    expect(
      d.row<{ session_id: string }>('SELECT session_id FROM runs WHERE id = ?', child).session_id,
    ).toBe('legacy-session');
    const row = d.row<{ path: string }>(
      `SELECT v.path FROM runs r JOIN document_versions v ON v.id = r.brief_document_version_id WHERE r.id = ?`,
      child,
    );
    expect(readFileSync(join(d.server.runtime.config.paths.docs, row.path), 'utf8')).toBe(
      'Existing child brief',
    );
  });
});
