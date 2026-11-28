import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  applicableGrants,
  confirmGrant,
  evaluateGrant,
  reconcileGrant,
  reserveGrant,
  withdrawGrant,
  type ConfirmGrantInput,
} from '../../src/domain/owner-grants.js';
import { startDomain, type Domain } from '../us1-helpers.js';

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
  const { note, event } = source();
  return d.write(OWNER_ACTOR, (w) =>
    confirmGrant(w, {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      source_event_seq: event.seq,
      source_version: 1,
      source_ref: note.id,
      source_kind: 'instruction',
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
});
