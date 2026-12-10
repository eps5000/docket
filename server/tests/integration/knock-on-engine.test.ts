import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../src/domain/write.js';
import { approveGaps } from '../../src/domain/epic-readiness.js';
import { requireItem } from '../../src/domain/model.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
import {
  addProject,
  allowAgentReady,
  forceStatus,
  readinessPass,
  startDomain,
  type Domain,
} from '../us1-helpers.js';

const BUDGET = 'budget:skill:docket-worker--shared-parts';
const DECISION = 'doc:global/docs/decisions/README.md#decision-records';
const OWNER: Actor = { kind: 'owner', client: null, label: null, session_id: null, run_id: null };
let d: Domain;
let planner: Actor;
beforeEach(() => {
  d = startDomain({ seed: false, env: { DOCKET_ENGINE_WRITES: '' } });
  addProject(d, 'TST');
  planner = d.agent('claude', { label: 'planner' });
});
afterEach(() => d.cleanup());

const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const status = (id: string) =>
  d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status;
const create = (title: string) =>
  d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Task',
      title,
      status: 'planning',
      outcome_md: 'A bounded result.',
      acceptance: ['The result is checked.'],
    }),
  ).id;
const declare = (id: string, complete = false, register = false) =>
  d.write(planner, (w, s) =>
    s.sharedChanges.declare(w, {
      id,
      changes: [
        { part: AGENT_KEY, change: 'change' as const },
        ...(complete ? [{ part: BUDGET, change: 'change' as const }] : []),
        ...(complete ? [{ part: DECISION, change: 'change' as const }] : []),
      ],
      ...(register
        ? {
            new_parts: complete
              ? [
                  { key: BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
                  { key: DECISION, paths: ['docs/decisions/*.md'] },
                ]
              : [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
          }
        : {}),
    }),
  );

describe('DKT-310 transactional Ready guards', () => {
  it('refuses agent and owner Ready, then accepts the audited owner override', () => {
    allowAgentReady(d, 'TST');
    const id = create('Manual Ready');
    declare(id, false, true);
    const agentError = d.fails(
      planner,
      (w, s) => s.items.setStatus(w, { id, status: 'ready' }),
      'not_declared',
    );
    expect(agentError.message).toContain(BUDGET);
    d.fails(
      OWNER,
      (w, s) => s.items.ownerPatch(w, { id, expected_version: version(id), status: 'ready' }),
      'not_declared',
    );
    expect(status(id)).toBe('planning');
    d.write(OWNER, (w, s) =>
      s.items.ownerPatch(w, {
        id,
        expected_version: version(id),
        status: 'ready',
        override_reason: 'Owner accepted this exact missing budget.',
      }),
    );
    expect(status(id)).toBe('ready');
    expect(
      d
        .rows<{ data: string }>(
          "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
          id,
        )
        .map((row) => row.data),
    ).toEqual([expect.stringContaining('Owner accepted this exact missing budget.')]);
  });

  it('keeps the entire label bulk move in Planning when one ticket lacks a knock-on', () => {
    const first = create('Bulk first');
    const second = create('Bulk second');
    declare(first, false, true);
    declare(second);
    declare(first, true, true);
    for (const id of [first, second])
      d.write(planner, (w, s) =>
        s.items.update(w, { id, expected_version: version(id), add_labels: ['readiness-bulk'] }),
      );
    const error = d.fails(
      OWNER,
      (w, s) => s.items.moveLabelToReady(w, { project: 'TST', name: 'readiness-bulk' }),
      'not_declared',
    );
    expect(error.message).toContain(second);
    expect(status(first)).toBe('planning');
    expect(status(second)).toBe('planning');
    declare(second, true);
    d.write(OWNER, (w, s) =>
      s.items.moveLabelToReady(w, { project: 'TST', name: 'readiness-bulk' }),
    );
    expect([status(first), status(second)]).toEqual(['ready', 'ready']);
  });

  it('refuses the known-gap approval before recording its decision or moving Ready', () => {
    const id = create('Known gap');
    declare(id, false, true);
    d.write(planner, (w, s) =>
      s.items.update(w, {
        id,
        expected_version: version(id),
        known_gaps: [{ gap: 'A bounded gap.' }],
      }),
    );
    const before = d.row<{ n: number }>(
      'SELECT count(*) AS n FROM decision_records WHERE scope_id = ?',
      id,
    ).n;
    d.fails(
      OWNER,
      (w) =>
        approveGaps(
          w,
          {
            config: d.server.runtime.config,
            secrets: d.server.runtime.secrets,
            callLog: d.server.runtime.callLog,
            clock: d.server.runtime.clock,
            log: d.server.runtime.log,
            services: () => d.services,
          },
          requireItem(w.db, id),
          { via: 'question', move: true },
        ),
      'not_declared',
    );
    expect(status(id)).toBe('planning');
    expect(
      d.row<{ n: number }>('SELECT count(*) AS n FROM decision_records WHERE scope_id = ?', id).n,
    ).toBe(before);
  });

  it('allows corrected declarations after a fresh verifier pass but keeps a later pass stale', () => {
    allowAgentReady(d, 'TST');
    const id = create('Verifier currency');
    declare(id, false, true);
    d.fails(
      d.agent('codex', { label: 'verifier' }),
      (w, s) => s.evidence.addNote(w, { id, text: 'Premature.', readiness: 'pass' }),
      'validation',
    );
    declare(id, true, true);
    readinessPass(d, id);
    d.write(planner, (w, s) =>
      s.items.update(w, { id, expected_version: version(id), outcome_md: 'A corrected outcome.' }),
    );
    const stale = d.fails(
      planner,
      (w, s) => s.items.setStatus(w, { id, status: 'ready' }),
      'readiness_unchecked',
    );
    expect(stale.details).toMatchObject({ why: 'stale' });
    readinessPass(d, id);
    d.write(planner, (w, s) => s.items.setStatus(w, { id, status: 'ready' }));
    expect(status(id)).toBe('ready');
  });

  it('refuses an engine-owned Planning to Ready transition and advances after correction', async () => {
    await d.cleanup();
    d = startDomain({ seed: false, env: { DOCKET_ENGINE_WRITES: 'planning' } });
    addProject(d, 'TST');
    planner = d.agent('claude', { label: 'planner' });
    const epic = d.write(planner, (w, s) =>
      s.items.create(w, { project: 'TST', type: 'Epic', title: 'Engine epic', status: 'planning' }),
    ).id;
    const id = d.write(planner, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Task',
        title: 'Engine child',
        epic,
        status: 'planning',
        outcome_md: 'A bounded result.',
        acceptance: ['The result is checked.'],
      }),
    ).id;
    declare(id, false, true);
    forceStatus(d, epic, 'ready');
    expect(
      evaluate(d.server.runtime.db, id, d.clock.now().toISOString(), {
        config: d.server.runtime.config,
      }).status,
    ).toBe('ready');
    const beforeEvents = d.row<{ n: number }>(
      "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.status_changed'",
      id,
    ).n;
    d.fails(
      OWNER,
      (w) => {
        const seq = w.event({
          type: 'note.added',
          summary: 'Reconcile child',
          item_id: id,
          project_key: 'TST',
        });
        return applyTransitions(w, [id], { event_seq: seq }, w.now, d.server.runtime.config);
      },
      'not_declared',
    );
    expect(status(id)).toBe('planning');
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.status_changed'",
        id,
      ).n,
    ).toBe(beforeEvents);
    declare(id, true, true);
    if (status(id) === 'planning')
      d.write(OWNER, (w) => {
        const seq = w.event({
          type: 'note.added',
          summary: 'Reconcile corrected child',
          item_id: id,
          project_key: 'TST',
        });
        return applyTransitions(w, [id], { event_seq: seq }, w.now, d.server.runtime.config);
      });
    expect(status(id)).toBe('ready');
  });
});
