import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerReceiptBody } from '@docket/shared';
import { openDb, type Db } from '../../src/db/client.js';
import { createResourceRegisterService } from '../../src/domain/resource-register.js';
import { readContext } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, WritePath } from '../../src/domain/write.js';
import { TestClock, createTestDb, insertItem, insertProject, type TestDb } from '../helpers.js';

const service = createResourceRegisterService();
const clock = new TestClock();
let t: TestDb;
let write: WritePath;
const request = (n: number) => `request_${n}`;
const identity = {
  kind: 'worktree' as const,
  host: 'host_1',
  instance: 'instance_1',
  repo: { repo_id: 'repo_1', root: 'orca_workspaces', relative_path: 'task-lite/hydra' },
  worktree: { root: 'orca_workspaces', relative_path: 'task-lite/dkt-174-resource-register' },
};

function seedRun(db: Db, id: string, item = 'RCP-1', dispatch: string | null = null, lead = true) {
  const at = clock.current.toISOString();
  db.sqlite
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,orchestrator,created_at,updated_at)
    VALUES (?,?,'codex','worker',?,'open',?,'session',?,?,?,?)`,
    )
    .run(
      id,
      item,
      lead ? 1 : 0,
      at,
      new Date(clock.current.getTime() + 3_600_000).toISOString(),
      dispatch ? JSON.stringify({ dispatch_id: dispatch }) : null,
      at,
      at,
    );
}
function mutate<T>(name: string, args: unknown, fn: Parameters<WritePath['run']>[1]): T {
  return write.run({ actor: OWNER_ACTOR, operation: name, args }, fn).result as T;
}
function intent(key = request(1), run = 'run_1') {
  return mutate<ReturnType<typeof service.intent>>('intent', { key }, (w) =>
    service.intent(w, {
      request_key: key,
      item_id: 'RCP-1',
      run_id: run,
      kind: 'worktree',
      host_id: 'host_1',
      receipt_boundary: 'before_use',
      lease_seconds: 3600,
    }),
  );
}
function receipt(id: string, key = request(1), hostVerified = true) {
  const body = { request_key: key, identity, observed_at: clock.current.toISOString() };
  return mutate<ReturnType<typeof service.hostReceipt>>('receipt', { id, key }, (w) =>
    hostVerified ? service.hostReceipt(w, id, body) : service.clientReceipt(w, id, body),
  );
}

beforeEach(() => {
  clock.current = new Date('2026-12-02T12:00:00.000Z');
  t = createTestDb();
  write = new WritePath({ db: t.db, clock: clock.now });
  insertProject(t.db);
  insertItem(t.db, { id: 'RCP-1' });
  seedRun(t.db, 'run_1');
});
afterEach(() => t.cleanup());

describe('managed register', () => {
  it('replays intent and exact receipt once, preserves identity across restart, and makes expiry a recheck only', () => {
    const first = intent();
    expect(intent().id).toBe(first.id);
    const declared = receipt(first.id, request(1), false);
    expect(declared.custody).toBe('declared');
    expect(declared.observed_at).toBeNull();
    const exact = receipt(first.id);
    expect(exact.custody).toBe('exact');
    expect(receipt(first.id).version).toBe(exact.version);
    expect(t.db.sqlite.prepare('SELECT count(*) n FROM resource_register').get()).toEqual({ n: 1 });
    clock.advance(3_600_001);
    expect(receipt(first.id).version).toBe(exact.version);
    const expired = service
      .list(readContext(t.db, OWNER_ACTOR, clock.now()), { limit: 50 })
      .rows.find((x) => x.id === first.id)!;
    expect(expired).toMatchObject({
      state: 'active',
      custody: 'exact',
      lease_recheck_due: true,
      next_action: 'fresh_host_recheck',
    });
    const reopened = openDb(t.db.path);
    try {
      expect(
        service
          .list(readContext(reopened, OWNER_ACTOR, clock.now()), { limit: 50 })
          .rows.find((x) => x.id === first.id)?.identity,
      ).toEqual(identity);
    } finally {
      reopened.sqlite.close();
    }
  });

  it('rejects a second exact owner, a changed request, and client mutation of exact custody', () => {
    const first = intent();
    receipt(first.id);
    const second = intent(request(2));
    const held = receipt(second.id, request(2));
    expect(held).toMatchObject({ state: 'unknown', custody: 'held' });
    clock.advance(6 * 60_000);
    expect(receipt(second.id, request(2)).version).toBe(held.version);
    expect(() => receipt(first.id, request(2))).toThrow(/request key/);
    expect(() =>
      mutate('release', {}, (w) => service.release(w, first.id, { request_key: request(1) })),
    ).toThrow(/authenticated host/);
    expect(() =>
      mutate('renew', {}, (w) =>
        service.renew(w, first.id, { request_key: request(4), lease_seconds: 7200 }),
      ),
    ).toThrow(/authenticated host/);
  });

  it('requires the kind-fixed receipt boundary and host proof for a failed outcome', () => {
    expect(() =>
      mutate('wrong worker boundary', {}, (w) =>
        service.intent(w, {
          request_key: request(3),
          item_id: 'RCP-1',
          run_id: 'run_1',
          kind: 'worker',
          host_id: 'host_1',
          receipt_boundary: 'before_use',
          lease_seconds: 3600,
        }),
      ),
    ).toThrow(/after_start/);
    expect(() =>
      mutate('wrong worktree boundary', {}, (w) =>
        service.intent(w, {
          request_key: request(4),
          item_id: 'RCP-1',
          run_id: 'run_1',
          kind: 'worktree',
          host_id: 'host_1',
          receipt_boundary: 'after_start',
          lease_seconds: 3600,
        }),
      ),
    ).toThrow(/before_use/);
    const first = intent();
    expect(() =>
      mutate('client failed outcome', {}, (w) =>
        service.outcome(w, first.id, { request_key: request(1), outcome: 'failed' }),
      ),
    ).toThrow(/authenticated host/);
    expect(receipt(first.id).custody).toBe('exact');
  });

  it('holds an active exact resource after authenticated unknown host outcome without releasing it', () => {
    const first = intent();
    receipt(first.id);
    const outcome = (hostVerified: boolean) =>
      mutate<ReturnType<typeof service.outcome>>('host outcome', {}, (w) =>
        service.outcome(w, first.id, { request_key: request(1), outcome: 'unknown' }, hostVerified),
      );
    expect(() => outcome(false)).toThrow(/authenticated host/);
    const held = outcome(true);
    expect(held).toMatchObject({
      state: 'unknown',
      custody: 'held',
      identity,
      next_action: 'producer_triage',
      released_at: null,
    });
    expect(outcome(true).version).toBe(held.version);
    expect(() => outcome(false)).toThrow(/authenticated host/);
    expect(() =>
      mutate('host release', {}, (w) =>
        service.release(w, first.id, { request_key: request(1) }, true),
      ),
    ).toThrow(/Resolve its hold/);
    expect(
      t.db.sqlite.prepare('SELECT identity_key FROM resource_register WHERE id = ?').get(first.id),
    ).toMatchObject({ identity_key: expect.any(String) });
  });

  it('settles only a fresh absence proof of the recorded held incarnation', () => {
    const first = intent();
    receipt(first.id);
    mutate('hold', {}, (w) =>
      service.outcome(w, first.id, { request_key: request(1), outcome: 'unknown' }, true),
    );
    const settle = (observed_at: string, proven = identity) =>
      mutate<ReturnType<typeof service.settle>>('settle', { observed_at, proven }, (w) =>
        service.settle(w, first.id, {
          request_key: request(1),
          observed_at,
          proof: { result: 'absent', identity: proven },
        }),
      );
    expect(() => settle(new Date(clock.current.getTime() - 6 * 60_000).toISOString())).toThrow(
      /stale/,
    );
    expect(() => settle(new Date(clock.current.getTime() - 1_000).toISOString())).toThrow(
      /predates this hold/,
    );
    clock.advance(1000);
    expect(() => settle(clock.current.toISOString(), { ...identity, instance: 'changed' })).toThrow(
      /recorded incarnation/,
    );
    expect(() =>
      mutate('wrong outcome', {}, (w) =>
        service.settle(w, first.id, {
          request_key: request(1),
          observed_at: clock.current.toISOString(),
          proof: { result: 'never_created', ledger: 'action_not_started' },
        }),
      ),
    ).toThrow(/recorded incarnation/);
    const released = settle(clock.current.toISOString());
    expect(released).toMatchObject({ state: 'released', custody: 'exact', hold_reason: null });
    expect(settle(clock.current.toISOString()).version).toBe(released.version);
    expect(
      t.db.sqlite
        .prepare(
          "SELECT count(*) n FROM events WHERE type = 'resource.register_changed' AND summary LIKE '%settled_absent%'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('marks a keyed held intent failed only when host proves action never started', () => {
    const first = intent();
    mutate('unknown', {}, (w) =>
      service.outcome(w, first.id, { request_key: request(1), outcome: 'unknown' }),
    );
    clock.advance(1000);
    const body = {
      request_key: request(1),
      observed_at: clock.current.toISOString(),
      proof: { result: 'never_created' as const, ledger: 'action_not_started' as const },
    };
    const failed = mutate<ReturnType<typeof service.settle>>('never created', body, (w) =>
      service.settle(w, first.id, body),
    );
    expect(failed).toMatchObject({ state: 'failed', identity: null, released_at: null });
    expect(
      mutate<ReturnType<typeof service.settle>>('repeat never created', body, (w) =>
        service.settle(w, first.id, body),
      ).version,
    ).toBe(failed.version);
  });

  it('refuses an unknown outcome for released and failed resources', () => {
    const released = intent();
    receipt(released.id);
    mutate('host release', {}, (w) =>
      service.release(w, released.id, { request_key: request(1) }, true),
    );
    expect(() =>
      mutate('released unknown', {}, (w) =>
        service.outcome(w, released.id, { request_key: request(1), outcome: 'unknown' }, true),
      ),
    ).toThrow(/Only a pending intent/);
    const failed = intent(request(2));
    mutate('failed', {}, (w) =>
      service.outcome(w, failed.id, { request_key: request(2), outcome: 'failed' }, true),
    );
    expect(() =>
      mutate('failed unknown', {}, (w) =>
        service.outcome(w, failed.id, { request_key: request(2), outcome: 'unknown' }, true),
      ),
    ).toThrow(/Only a pending intent/);
    const rows = service.list(readContext(t.db, OWNER_ACTOR, clock.now()), { limit: 50 }).rows;
    expect(rows.find((row) => row.id === released.id)?.state).toBe('released');
    expect(rows.find((row) => row.id === failed.id)?.state).toBe('failed');
  });

  it('keeps transfer pending until verified release and matching host receipt', () => {
    const first = intent();
    receipt(first.id);
    seedRun(t.db, 'run_2', 'RCP-1', null, false);
    const next = mutate<ReturnType<typeof service.transfer>>('transfer', {}, (w) =>
      service.transfer(w, first.id, {
        request_key: request(3),
        target_run_id: 'run_2',
        lease_seconds: 3600,
      }),
    );
    expect(next).toMatchObject({
      id: first.id,
      state: 'active',
      custody: 'exact',
      pending_transfer_key: request(3),
      next_action: 'await_host_transfer_receipt',
    });
    expect(() => receipt(next.id, request(3), false)).toThrow(/authenticated host/);
    expect(() => receipt(next.id, request(3))).toThrow(/old-holder release/);
    const moved = mutate<ReturnType<typeof service.hostReceipt>>('transfer receipt', {}, (w) =>
      service.hostReceipt(w, next.id, {
        request_key: request(3),
        identity,
        observed_at: clock.current.toISOString(),
        old_holder_released: true,
      }),
    );
    expect(moved).toMatchObject({
      id: first.id,
      state: 'active',
      custody: 'exact',
      run_id: 'run_2',
      pending_transfer_key: null,
    });
    expect(t.db.sqlite.prepare('SELECT count(*) n FROM resource_register').get()).toEqual({ n: 1 });
    expect(
      t.db.sqlite
        .prepare('SELECT state FROM resource_transfer_requests WHERE request_key = ?')
        .get(request(3)),
    ).toEqual({ state: 'completed' });
  });

  it('records each renewal key once and leaves the exact incarnation reserved after release', () => {
    const first = intent();
    receipt(first.id);
    const renewBody = {
      request_key: request(4),
      lease_seconds: 7200,
      observed_at: clock.current.toISOString(),
    };
    const renewed = mutate<ReturnType<typeof service.renew>>('host renew', {}, (w) =>
      service.renew(w, first.id, renewBody, true),
    );
    clock.advance(60_000);
    expect(
      mutate<ReturnType<typeof service.renew>>('host renew retry', {}, (w) =>
        service.renew(w, first.id, renewBody, true),
      ).lease_expires_at,
    ).toBe(renewed.lease_expires_at);
    expect(t.db.sqlite.prepare('SELECT count(*) n FROM resource_renewal_requests').get()).toEqual({
      n: 1,
    });
    const released = mutate<ReturnType<typeof service.release>>('host release', {}, (w) =>
      service.release(w, first.id, { request_key: request(1) }, true),
    );
    expect(released.state).toBe('released');
    const second = intent(request(2));
    expect(receipt(second.id, request(2))).toMatchObject({ state: 'unknown', custody: 'held' });
  });

  it('projects legacy declarations and claims without revealing paths or inventing dispatch custody', () => {
    const at = clock.current.toISOString();
    t.db.sqlite
      .prepare(
        `INSERT INTO run_resources (id,run_id,kind,label,locator,started_at,created_at,updated_at)
      VALUES ('rsc_legacy','run_1','process','private','{"path":"C:/Users/private/secret"}',?,?,?)`,
      )
      .run(at, at, at);
    const rows = service.list(readContext(t.db, OWNER_ACTOR, clock.now()), { limit: 50 }).rows;
    expect(rows.find((x) => x.id === 'rsc_legacy')).toMatchObject({
      custody: 'declared',
      identity: null,
    });
    expect(rows.find((x) => x.id === 'legacyclaim_run_1')).toMatchObject({
      custody: 'held',
      dispatch_id: null,
    });
    expect(JSON.stringify(rows)).not.toContain('C:/Users/private');
    t.db.sqlite
      .prepare("UPDATE runs SET orchestrator = '{\"dispatch_id\":123}' WHERE id = 'run_1'")
      .run();
    expect(
      service
        .list(readContext(t.db, OWNER_ACTOR, clock.now()), { limit: 50 })
        .rows.find((x) => x.id === 'legacyclaim_run_1'),
    ).toMatchObject({ custody: 'held', dispatch_id: null });
    t.db.sqlite
      .prepare(
        "UPDATE runs SET state = 'finished', orchestrator = '{\"dispatch_id\":\"dispatch_1\"}' WHERE id = 'run_1'",
      )
      .run();
    expect(
      service
        .list(readContext(t.db, OWNER_ACTOR, clock.now()), { limit: 50 })
        .rows.find((x) => x.id === 'legacyclaim_run_1'),
    ).toMatchObject({ state: 'released', custody: 'held', next_action: 'none' });
  });

  it('rejects arbitrary host payload fields at the shared contract', () => {
    expect(
      registerReceiptBody.safeParse({
        request_key: request(1),
        identity,
        observed_at: clock.current.toISOString(),
        old_holder_released: true,
      }).success,
    ).toBe(false);
    expect(
      registerReceiptBody.safeParse({
        request_key: request(1),
        identity: { kind: 'worktree', host: 'host_1', instance: 'instance_1' },
        observed_at: clock.current.toISOString(),
      }).success,
    ).toBe(false);
    expect(
      registerReceiptBody.safeParse({
        request_key: request(1),
        identity: { ...identity, path: 'C:/secret' },
        observed_at: clock.current.toISOString(),
      }).success,
    ).toBe(false);
    expect(
      registerReceiptBody.safeParse({
        request_key: request(1),
        identity,
        observed_at: clock.current.toISOString(),
        command: 'secret',
      }).success,
    ).toBe(false);
  });

  it('rejects stale exact receipts and secret-like request fields before storing them', () => {
    const first = intent();
    expect(() =>
      mutate('host receipt', {}, (w) =>
        service.hostReceipt(w, first.id, {
          request_key: request(1),
          identity,
          observed_at: new Date(clock.current.getTime() - 6 * 60_000).toISOString(),
        }),
      ),
    ).toThrow(/stale/);
    expect(
      t.db.sqlite.prepare('SELECT state FROM resource_register WHERE id = ?').get(first.id),
    ).toEqual({ state: 'pending' });
    const secretInput = {
      request_key: request(8),
      item_id: 'RCP-1',
      run_id: 'run_1',
      kind: 'worktree' as const,
      host_id: 'github_pat_' + 'A'.repeat(30),
      receipt_boundary: 'before_use' as const,
      lease_seconds: 3600,
    };
    expect(() =>
      write.run({ actor: OWNER_ACTOR, operation: 'intent', args: { body: secretInput } }, (w) =>
        service.intent(w, secretInput),
      ),
    ).toThrow(/Looks like a secret/);
    expect(t.db.sqlite.prepare('SELECT count(*) n FROM resource_register').get()).toEqual({ n: 1 });
  });

  it('deletes register and request history with a removed project', () => {
    const first = intent();
    receipt(first.id);
    seedRun(t.db, 'run_2', 'RCP-1', null, false);
    mutate('transfer', {}, (w) =>
      service.transfer(w, first.id, {
        request_key: request(3),
        target_run_id: 'run_2',
        lease_seconds: 3600,
      }),
    );
    t.db.sqlite.prepare("DELETE FROM projects WHERE key = 'RCP'").run();
    expect(t.db.sqlite.prepare('SELECT count(*) n FROM resource_register').get()).toEqual({ n: 0 });
    expect(t.db.sqlite.prepare('SELECT count(*) n FROM resource_transfer_requests').get()).toEqual({
      n: 0,
    });
  });
});
