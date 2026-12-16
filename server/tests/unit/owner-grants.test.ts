import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { decisionBuildState } from '../../src/domain/decision-retirement.js';
import { decisionById } from '../../src/domain/decisions.js';
import { undoMutation } from '../../src/domain/undo.js';
import {
  applicableGrants,
  confirmGrant,
  evaluateGrant,
  reconcileGrant,
  recordDelegatedChoice,
  reserveGrant,
  withdrawGrant,
  type ConfirmGrantInput,
} from '../../src/domain/owner-grants.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { askForm } from '../helpers.js';
import { asRead } from '../integration/harness.js';

let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

function source() {
  const note = d.write(OWNER_ACTOR, (w, s) =>
    s.messages.addOwnerNote(w, {
      id: 'RCP-17',
      text: 'The synthetic install may run once in test.',
    }),
  );
  const event = d.row<{ seq: number }>(
    "SELECT seq FROM events WHERE type = 'owner_note.added' AND json_extract(data, '$.note_id') = ?",
    note.id,
  );
  return { note, event };
}

function grant(overrides: Partial<ConfirmGrantInput> = {}) {
  const provenance = overrides.source_event_seq === undefined ? source() : null;
  return d.write(OWNER_ACTOR, (w) =>
    confirmGrant(w, {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      source_event_seq: provenance?.event.seq ?? overrides.source_event_seq!,
      source_version: 1,
      source_ref: provenance?.note.id ?? overrides.source_ref!,
      source_kind: overrides.source_kind ?? 'instruction',
      operation: 'install',
      target: 'RCP-17',
      environment: 'test',
      role: 'agent',
      required_outcome: 'One synthetic install',
      red_lines: [{ operation: 'install', environment: 'production' }],
      delegated_choices: [],
      owner_only_choices: ['delete'],
      max_uses: 1,
      expires_at: new Date(d.clock.now().getTime() + 3600_000).toISOString(),
      ...overrides,
    }),
  );
}

const action = {
  item_id: 'RCP-17',
  operation: 'install',
  target: 'RCP-17',
  environment: 'test',
  role: 'agent',
};

describe('typed owner grants', () => {
  it('keeps an owner grant valid when its decision only gains a building ticket', () => {
    const decision = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'item', id: 'RCP-17' },
        title: 'Temporary install choice',
        decision: 'The synthetic install may run once in test.',
      }),
    );
    grant({
      source_kind: 'decision',
      source_ref: decision.id,
      source_event_seq: decision.source_event_seq!,
      source_version: decision.version,
    });
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.setBuild(w, {
        decision_id: decision.id,
        building_ticket_id: 'RCP-17',
        build_kind: 'agent_file',
      }),
    );
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-17'").run();
    d.sql
      .prepare(
        `INSERT INTO runs (id,item_id,client,state,is_lead,last_signal_at,last_signal_kind,created_at,updated_at)
         VALUES ('run_retire','RCP-17','claude','finished',1,'2026-01-01','report','2026-01-01','2026-01-01')`,
      )
      .run();
    d.sql
      .prepare(
        `INSERT INTO agent_file_proposals
         (id,project_key,file_key,content,reason,based_on_version_id,run_id,proposed_by,state,decided_at,created_at,updated_at)
         VALUES ('afp_retire','RCP','skill:docket-worker','x','x',NULL,'run_retire','claude','approved','2026-01-01','2026-01-01','2026-01-01')`,
      )
      .run();
    expect(decisionBuildState(d.server.runtime.db, 'RCP-17', 'agent_file').state).toBe('retired');
    expect(decisionById(d.server.runtime.db, decision.id)?.source_event_seq).toBe(
      decision.source_event_seq,
    );
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    d.sql
      .prepare('UPDATE decision_records SET version = version + 1 WHERE id = ?')
      .run(decision.id);
    expect(evaluateGrant(d.read(), action).kind).not.toBe('covered');
  });

  it('records only an owner-listed choice under a current reservation without private text', () => {
    const ownerGrant = grant({ delegated_choices: ['scratch-layout'] });
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const use = d.write(caller, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'install-choice' }),
    );
    d.fails(
      caller,
      (w) =>
        recordDelegatedChoice(w, {
          reservation_id: use.reservation_id,
          choice_index: 1,
          reason_code: 'fit',
        }),
      'forbidden',
    );
    const choice = d.write(caller, (w) =>
      recordDelegatedChoice(w, {
        reservation_id: use.reservation_id,
        choice_index: 0,
        reason_code: 'fit',
      }),
    );
    expect(choice).toMatchObject({ grant_id: ownerGrant.id, grant_version: ownerGrant.version });
    expect(
      d.write(caller, (w) =>
        recordDelegatedChoice(w, {
          reservation_id: use.reservation_id,
          choice_index: 0,
          reason_code: 'fit',
        }),
      ),
    ).toEqual(choice);
    const rows = d.rows<{ summary: string; data: string }>(
      "SELECT summary, data FROM events WHERE type = 'grant.choice_recorded'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.summary).not.toContain('scratch-layout');
    expect(rows[0]!.data).not.toContain('scratch-layout');
    d.write(caller, (w) =>
      reconcileGrant(w, { reservation_id: use.reservation_id, status: 'uncertain' }),
    );
    d.fails(
      caller,
      (w) =>
        recordDelegatedChoice(w, {
          reservation_id: use.reservation_id,
          choice_index: 1,
          reason_code: 'fit',
        }),
      'conflict',
    );
  });
  it('requires a pinned owner event and exact action scope', () => {
    const g = grant();
    expect(g.source_kind).toBe('instruction');
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    expect(evaluateGrant(d.read(), { ...action, target: 'RCP-14' }).kind).toBe(
      'owner_choice_required',
    );
    expect(evaluateGrant(d.read(), { ...action, environment: 'production' }).kind).toBe(
      'owner_choice_required',
    );
  });

  it('removes expired grants from the worker context before use', () => {
    const g = grant();
    expect(applicableGrants(d.read(), 'RCP-17').map((row) => row.id)).toEqual([g.id]);
    d.clock.advance(3600_000);
    expect(applicableGrants(d.read(), 'RCP-17')).toEqual([]);
    expect(evaluateGrant(d.read(), action).kind).toBe('owner_choice_required');
    expect(
      d.services.context.getContext(d.read(), { id: 'RCP-17', budget: 'medium' }).grant_rejections
        ?.items,
    ).toContainEqual({ grant_id: g.id, reason: 'expired' });
  });

  it('uses one current owner grant after supersession, withdrawal, or provider change', () => {
    const first = grant();
    expect(evaluateGrant(d.read(d.agent('codex')), action).kind).toBe('covered');
    const second = grant({ supersedes_id: first.id });
    expect(applicableGrants(d.read(), 'RCP-17').map((row) => row.id)).toEqual([second.id]);
    expect(evaluateGrant(d.read(d.agent('claude')), action).kind).toBe('covered');
    d.write(OWNER_ACTOR, (w) => withdrawGrant(w, second.id, second.version));
    expect(applicableGrants(d.read(), 'RCP-17')).toEqual([]);
    expect(evaluateGrant(d.read(), action).kind).toBe('owner_choice_required');
  });

  it('does not extend an Epic grant to unlisted children or unrelated item descendants', () => {
    const { epic_id } = d.row<{ epic_id: string }>("SELECT epic_id FROM items WHERE id = 'RCP-17'");
    const sibling = d.row<{ id: string }>(
      'SELECT id FROM items WHERE epic_id = ? AND id <> ? ORDER BY id LIMIT 1',
      epic_id,
      'RCP-17',
    );
    grant({ scope: { kind: 'epic', id: epic_id }, descendants: ['RCP-17'] });
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    expect(evaluateGrant(d.read(), { ...action, item_id: sibling.id }).kind).toBe(
      'owner_choice_required',
    );
    d.sql.prepare("UPDATE items SET epic_id = NULL WHERE id = 'RCP-17'").run();
    expect(evaluateGrant(d.read(), action).kind).toBe('owner_choice_required');
    expect(() =>
      grant({ scope: { kind: 'item', id: 'RCP-17' }, descendants: [sibling.id] }),
    ).toThrow(/outside the declared scope/);
  });

  it('undoes confirmation and withdrawal without reauthorizing a held use', () => {
    const g = grant();
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const use = d.write(caller, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
    );
    const confirmation = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE type = 'grant.confirmed' AND json_extract(data, '$.grant_id') = ?",
      g.id,
    );
    undoMutation(d.server.runtime.write, confirmation.mutation_id);
    expect(applicableGrants(d.read(), 'RCP-17')).toEqual([]);
    d.fails(
      caller,
      (w) => reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
      'conflict',
    );
    expect(
      d.write(caller, (w) =>
        reconcileGrant(w, { reservation_id: use.reservation_id, status: 'uncertain' }),
      ).status,
    ).toBe('uncertain');

    const next = grant();
    d.write(OWNER_ACTOR, (w) => withdrawGrant(w, next.id, next.version));
    const withdrawal = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE type = 'grant.withdrawn' AND json_extract(data, '$.grant_id') = ?",
      next.id,
    );
    undoMutation(d.server.runtime.write, withdrawal.mutation_id);
    expect(applicableGrants(d.read(), 'RCP-17').map((row) => row.id)).toEqual([next.id]);
  });

  it('does not revive a superseded grant when the replacement is undone with a held use', () => {
    const first = grant();
    const replacement = grant({ supersedes_id: first.id });
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const use = d.write(caller, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
    );
    expect(use.grant_id).toBe(replacement.id);
    const confirmation = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE type = 'grant.confirmed' AND json_extract(data, '$.grant_id') = ?",
      replacement.id,
    );
    undoMutation(d.server.runtime.write, confirmation.mutation_id);
    expect(applicableGrants(d.read(), 'RCP-17')).toEqual([]);
    d.fails(
      caller,
      (w) => reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
      'conflict',
    );
    d.fails(
      caller,
      (w) => reserveGrant(w, { ...action, idempotency_key: 'install-2' }),
      'forbidden',
    );
  });

  it('reserves the one use atomically, replays its key, and needs a receipt to reconcile', () => {
    grant();
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const first = d.write(caller, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
    );
    expect(first.status).toBe('reserved');
    expect(
      d.write(caller, (w) => reserveGrant(w, { ...action, idempotency_key: 'install-1' })),
    ).toEqual(first);
    d.fails(
      caller,
      (w) => reserveGrant(w, { ...action, idempotency_key: 'install-2' }),
      'forbidden',
    );
    d.fails(
      caller,
      (w) => reconcileGrant(w, { reservation_id: first.reservation_id, status: 'committed' }),
      'conflict',
    );
    expect(
      d.write(caller, (w) =>
        reconcileGrant(w, {
          reservation_id: first.reservation_id,
          status: 'committed',
          receipt: 'synthetic receipt',
        }),
      ).status,
    ).toBe('committed');
  });

  it('scopes idempotency keys to each run while reserving distinct uses of one grant', () => {
    grant({ max_uses: 2 });
    const leadActor = d.agent('claude');
    const { run_id: leadId } = d.write(leadActor, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const firstAgent = d.agent('codex');
    const secondAgent = d.agent('claude', { session_id: 'sess-second' });
    const first = d.write(firstAgent, (w, s) =>
      s.runs.startRun(w, { id: 'RCP-17', parent_run_id: leadId, agent_label: 'first' }),
    );
    const second = d.write(secondAgent, (w, s) =>
      s.runs.startRun(w, { id: 'RCP-17', parent_run_id: leadId, agent_label: 'second' }),
    );
    const firstUse = d.write({ ...firstAgent, run_id: first.run_id }, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'same-local-key' }),
    );
    const secondUse = d.write({ ...secondAgent, run_id: second.run_id }, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'same-local-key' }),
    );
    expect(secondUse.reservation_id).not.toBe(firstUse.reservation_id);
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM owner_grant_uses').n).toBe(2);
  });

  it('keeps an uncertain use held until the same run records an observed receipt', () => {
    grant();
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const use = d.write(caller, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
    );
    expect(
      d.write(caller, (w) =>
        reconcileGrant(w, { reservation_id: use.reservation_id, status: 'uncertain' }),
      ).status,
    ).toBe('uncertain');
    d.fails(
      caller,
      (w) => reserveGrant(w, { ...action, idempotency_key: 'install-2' }),
      'forbidden',
    );
    d.fails(
      caller,
      (w) => reconcileGrant(w, { reservation_id: use.reservation_id, status: 'committed' }),
      'conflict',
    );
    expect(
      d.write(caller, (w) =>
        reconcileGrant(w, {
          reservation_id: use.reservation_id,
          status: 'committed',
          receipt: 'observed synthetic receipt',
        }),
      ).status,
    ).toBe('committed');
    d.fails(
      caller,
      (w) => reconcileGrant(w, { reservation_id: use.reservation_id, status: 'uncertain' }),
      'conflict',
    );
  });

  it('refuses a reserved replay after a newer owner red line', () => {
    grant();
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const use = d.write(caller, (w) =>
      reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
    );
    grant({ operation: 'review', red_lines: [{ operation: 'install', target: 'RCP-17' }] });
    d.fails(
      caller,
      (w) => reserveGrant(w, { ...action, idempotency_key: 'install-1' }),
      'conflict',
    );
    expect(
      d.write(caller, (w) =>
        reconcileGrant(w, { reservation_id: use.reservation_id, status: 'uncertain' }),
      ).status,
    ).toBe('uncertain');
  });

  it('does not resurrect an undone answer grant when the question is answered again', () => {
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const { question_id } = d.write({ ...agent, run_id }, (w, s) =>
      s.messages.askOwner(w, { id: 'RCP-17', ...askForm('May I install?') }),
    ) as { question_id: string };
    const answered = d.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test', args: {} },
      (w) =>
        d.services.messages.answer(
          w,
          asRead(w.db.sqlite, { id: 'RCP-17', question_id, text: 'Yes.' }),
        ),
    );
    const event = d.row<{ seq: number }>(
      "SELECT seq FROM events WHERE type = 'question.answered' AND mutation_id = ?",
      answered.mutation_id,
    );
    grant({
      source_kind: 'answer',
      source_ref: question_id,
      source_event_seq: event.seq,
      source_version: 1,
    });
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    undoMutation(d.server.runtime.write, answered.mutation_id);
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.answer(
        w,
        asRead(w.db.sqlite, { id: 'RCP-17', question_id, text: 'A revised answer.' }),
      ),
    );
    expect(evaluateGrant(d.read(), action).kind).toBe('hold_unknown');
  });

  it('does not return covered while an earlier question or answer remains unresolved', () => {
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    const caller = { ...agent, run_id };
    const request = {
      id: 'RCP-17',
      ...askForm('May I install?'),
      gap: {
        kind: 'action' as const,
        operation: 'install',
        target: 'RCP-17',
        environment: 'test',
        role: 'agent',
        uncovered_field: 'exact_grant',
      },
    };
    const { question_id } = d.write(caller, (w, s) => s.messages.askOwner(w, request)) as {
      question_id: string;
    };
    grant();
    d.fails(caller, (w, s) => s.messages.askOwner(w, request), 'conflict');
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.answer(
        w,
        asRead(w.db.sqlite, { id: 'RCP-17', question_id, text: 'Use the exact grant.' }),
      ),
    );
    d.fails(caller, (w, s) => s.messages.askOwner(w, request), 'conflict');
  });

  it('keeps explicit Ready authority through a normal claim, then holds on an agent revision', () => {
    d.write(OWNER_ACTOR, (w) =>
      w.event({
        type: 'item.status_changed',
        summary: 'Owner accepted Ready',
        item_id: 'RCP-17',
        project_key: 'RCP',
        data: { status: { new: 'ready' } },
      }),
    );
    const event = d.row<{ seq: number }>(
      "SELECT seq FROM events WHERE item_id = 'RCP-17' AND summary = 'Owner accepted Ready'",
    );
    const version = d.row<{ version: number }>(
      "SELECT version FROM items WHERE id = 'RCP-17'",
    ).version;
    grant({
      source_kind: 'ready',
      source_ref: 'RCP-17',
      source_event_seq: event.seq,
      source_version: version,
    });
    const agent = d.agent('codex');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'grant-worker' }),
    );
    expect(evaluateGrant(d.read(), action).kind).toBe('covered');
    d.write({ ...agent, run_id }, (w) =>
      w.event({
        type: 'item.updated',
        summary: 'Agent revised acceptance',
        item_id: 'RCP-17',
        project_key: 'RCP',
      }),
    );
    expect(evaluateGrant(d.read(), action).kind).toBe('hold_unknown');
  });
});
