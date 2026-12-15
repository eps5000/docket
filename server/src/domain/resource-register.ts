/** Durable managed resource custody. Host verified entry points are deliberately not HTTP routes yet. */
import { createHash } from 'node:crypto';
import {
  BOX_REGISTER_KINDS,
  ToolError,
  findSecret,
  registerReceiptBody,
  registerHostReceiptBody,
  registerSettleBody,
  registerOwnerDispositionBody,
  type RegisterIdentity,
  type RegisterHostReceipt,
  type RegisterCoverage,
  type RegisterRow,
  type RouteBody,
  type RouteQuery,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { ReadContext, WriteContext } from './contracts.js';
import { newId } from './ids.js';
import { heldResourceTriage } from './held-resource-triage.js';

type Raw = {
  id: string;
  request_key: string;
  request_hash: string;
  item_id: string;
  run_id: string | null;
  pending_transfer_key: string | null;
  dispatch_id: string | null;
  kind: RegisterRow['kind'];
  state: RegisterRow['state'];
  custody: RegisterRow['custody'];
  host_id: string;
  identity_key: string | null;
  identity: string | null;
  receipt_boundary: RegisterRow['receipt_boundary'];
  lease_holder: string;
  lease_expires_at: string;
  observed_at: string | null;
  observation_source: string | null;
  measure_bytes: number | null;
  measure_at: string | null;
  hold_reason: string | null;
  released_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
};
type Intent = RouteBody<'resourceRegister.intent'>;
type Receipt = RouteBody<'resourceRegister.receipt'>;
type HostReceipt = RegisterHostReceipt;
type TransferRequest = {
  id: string;
  resource_id: string;
  request_key: string;
  request_hash: string;
  from_run_id: string;
  target_run_id: string;
  lease_seconds: number;
  state: 'pending' | 'unknown' | 'failed' | 'completed';
};

/** A managed row: every kind but a box's, so it always has its run. */
function row(db: Db, id: string): Raw & { run_id: string } {
  const found = db.sqlite.prepare('SELECT * FROM resource_register WHERE id = ?').get(id) as
    Raw | undefined;
  if (!found)
    throw new ToolError(
      'not_found',
      `No registered resource ${id}. Read the register and use its id.`,
    );
  if (boxKind(found.kind))
    throw new ToolError(
      'conflict',
      `${id} is a ${found.kind} that Docket keeps from the runner's box reports; it can't be changed here.`,
    );
  return found as Raw & { run_id: string };
}
/** DKT-753: Docket writes and releases these from the runner's box reports, never the host helper. */
const boxKind = (kind: string) => (BOX_REGISTER_KINDS as readonly string[]).includes(kind);
function run(db: Db, id: string, now: string) {
  const found = db.sqlite
    .prepare('SELECT id, item_id, state, lease_expires_at FROM runs WHERE id = ?')
    .get(id) as
    { id: string; item_id: string; state: string; lease_expires_at: string | null } | undefined;
  if (
    !found ||
    !['open', 'needs_input', 'parked'].includes(found.state) ||
    !found.lease_expires_at ||
    found.lease_expires_at <= now
  )
    throw new ToolError(
      'conflict',
      'The run is not live. Claim the ticket again before allocating a resource.',
    );
  return found;
}
const deadline = (now: string, seconds: number) =>
  new Date(Date.parse(now) + seconds * 1000).toISOString();
const canonical = (value: object) =>
  JSON.stringify(value, (_key, nested: unknown) =>
    nested && typeof nested === 'object' && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)))
      : nested,
  );
const identityKey = (identity: RegisterIdentity) =>
  createHash('sha256').update(canonical(identity)).digest('hex');
const requestHash = (input: object) => createHash('sha256').update(canonical(input)).digest('hex');
function view(raw: Raw, now: string): RegisterRow {
  const settled = raw.state === 'released' || raw.state === 'failed';
  const due = raw.lease_expires_at <= now && !settled && !boxKind(raw.kind);
  return {
    id: raw.id,
    request_key: raw.request_key,
    item_id: raw.item_id,
    run_id: raw.run_id,
    pending_transfer_key: raw.pending_transfer_key,
    dispatch_id: raw.dispatch_id,
    kind: raw.kind,
    state: raw.state,
    custody: raw.custody,
    host_id: raw.host_id,
    identity: raw.identity ? (JSON.parse(raw.identity) as RegisterIdentity) : null,
    receipt_boundary: raw.receipt_boundary,
    lease_holder: raw.lease_holder,
    lease_expires_at: raw.lease_expires_at,
    lease_recheck_due: due,
    observed_at: raw.observed_at,
    observation_source: raw.observation_source,
    measure_bytes: raw.measure_bytes,
    measure_at: raw.measure_at,
    hold_reason: raw.hold_reason,
    released_at: raw.released_at,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    version: raw.version,
    next_action: settled
      ? 'none'
      : boxKind(raw.kind)
        ? 'await_runner_report'
        : due
          ? 'fresh_host_recheck'
          : raw.state === 'pending'
            ? 'await_host_receipt'
            : raw.hold_reason && raw.custody === 'exact'
              ? 'producer_triage'
              : raw.pending_transfer_key
                ? 'await_host_transfer_receipt'
                : raw.custody === 'exact'
                  ? 'await_pruner'
                  : 'producer_triage',
  };
}
function event(
  w: WriteContext,
  r: Raw,
  action: string,
  detail: Record<string, unknown> = {},
): void {
  const project = r.item_id.split('-')[0]!;
  w.event({
    type: 'resource.register_changed',
    summary: `Resource ${r.id}: ${action}`,
    item_id: r.item_id,
    project_key: project,
    data: { resource_id: r.id, action, state: r.state, custody: r.custody, ...detail },
    objects: r.run_id ? [{ kind: 'run', id: r.run_id }] : [],
  });
}
function same(a: RegisterIdentity | null, b: RegisterIdentity): boolean {
  return a !== null && canonical(a) === canonical(b);
}
function rawIdentity(r: Raw): RegisterIdentity | null {
  return r.identity ? (JSON.parse(r.identity) as RegisterIdentity) : null;
}

export interface ResourceRegisterService {
  coverageList(read: ReadContext): { rows: RegisterCoverage[] };
  hostCoverage(
    w: WriteContext,
    input: RouteBody<'resourceRegister.hostCoverage'>,
  ): { rows: RegisterCoverage[] };
  list(
    read: ReadContext,
    query: RouteQuery<'resourceRegister.list'>,
  ): { rows: RegisterRow[]; next_cursor: string | null };
  intent(w: WriteContext, input: Intent): RegisterRow;
  hostIntent(w: WriteContext, input: Intent): { resource: RegisterRow; created: boolean };
  clientReceipt(w: WriteContext, id: string, input: Receipt): RegisterRow;
  /** Future DKT-175 authenticated host capability only. Never bind this to an ordinary API/MCP field. */
  hostReceipt(w: WriteContext, id: string, input: HostReceipt): RegisterRow;
  outcome(
    w: WriteContext,
    id: string,
    input: RouteBody<'resourceRegister.outcome'>,
    hostVerified?: boolean,
  ): RegisterRow;
  renew(
    w: WriteContext,
    id: string,
    input: RouteBody<'resourceRegister.renew'>,
    hostVerified?: boolean,
  ): RegisterRow;
  transfer(w: WriteContext, id: string, input: RouteBody<'resourceRegister.transfer'>): RegisterRow;
  release(
    w: WriteContext,
    id: string,
    input: RouteBody<'resourceRegister.release'>,
    hostVerified?: boolean,
  ): RegisterRow;
  settle(w: WriteContext, id: string, input: RouteBody<'resourceRegister.hostSettle'>): RegisterRow;
  ownerDisposition(
    w: WriteContext,
    id: string,
    input: RouteBody<'resourceRegister.ownerDisposition'>,
  ): RegisterRow;
}

export function createResourceRegisterService(): ResourceRegisterService {
  const receipt = (
    w: WriteContext,
    id: string,
    input: HostReceipt,
    hostVerified: boolean,
  ): RegisterRow => {
    if (!(hostVerified ? registerHostReceiptBody : registerReceiptBody).safeParse(input).success)
      throw new ToolError('validation', 'Receipt identity must use bounded typed host fields.');
    const old = row(w.db, id);
    const transfer = w.db.sqlite
      .prepare('SELECT * FROM resource_transfer_requests WHERE request_key = ?')
      .get(input.request_key) as TransferRequest | undefined;
    if (transfer) {
      if (transfer.resource_id !== id)
        throw new ToolError('conflict', 'This transfer request belongs to another resource.');
      if (transfer.state === 'completed') {
        if (!same(rawIdentity(old), input.identity) || !input.old_holder_released)
          throw new ToolError(
            'conflict',
            'The replayed transfer receipt differs from the verified identity.',
          );
        return view(old, w.now);
      }
      if (transfer.state === 'failed')
        throw new ToolError(
          'conflict',
          'The transfer request failed. Start a new request after host recheck.',
        );
      if (!hostVerified)
        throw new ToolError('forbidden', 'A transfer receipt requires authenticated host custody.');
      if (Math.abs(Date.parse(w.now) - Date.parse(input.observed_at)) > 5 * 60_000)
        throw new ToolError(
          'conflict',
          'The host receipt is stale or future-dated. Recheck this exact identity now.',
        );
      if (
        old.pending_transfer_key !== input.request_key ||
        old.state !== 'active' ||
        old.custody !== 'exact' ||
        !same(rawIdentity(old), input.identity) ||
        !input.old_holder_released
      )
        throw new ToolError(
          'conflict',
          'Transfer requires the original exact identity and verified old-holder release.',
        );
      if (old.dispatch_id !== (input.dispatch_id ?? null))
        throw new ToolError('conflict', 'A transfer cannot change the resource dispatch identity.');
      run(w.db, transfer.target_run_id, w.now);
      w.update('resource_register', id, {
        run_id: transfer.target_run_id,
        lease_holder: transfer.target_run_id,
        lease_expires_at: deadline(w.now, transfer.lease_seconds),
        pending_transfer_key: null,
        hold_reason: null,
        observed_at: input.observed_at,
        observation_source: 'host_helper',
        measure_bytes: input.measure_bytes ?? null,
        measure_at: input.measure_bytes !== undefined ? input.observed_at : null,
      });
      w.update('resource_transfer_requests', transfer.id, { state: 'completed' });
      const current = row(w.db, id);
      event(w, current, 'host_transfer');
      return view(current, w.now);
    }
    if (old.request_key !== input.request_key)
      throw new ToolError(
        'conflict',
        'The receipt request key does not match the intent. Read the intent and reconcile the same request.',
      );
    if (old.kind !== input.identity.kind || old.host_id !== input.identity.host)
      throw new ToolError(
        'conflict',
        'The receipt identity differs from the intent. Hold this request for host recheck.',
      );
    if (input.identity.kind === 'worker' && input.dispatch_id !== input.identity.dispatch)
      throw new ToolError(
        'validation',
        'A worker receipt needs the same exact dispatch in both fields.',
      );
    if (old.state === 'released' || old.state === 'failed')
      throw new ToolError(
        'conflict',
        'The intent is terminal. Use a new request key for new work.',
      );
    if (old.identity && !same(rawIdentity(old), input.identity))
      throw new ToolError(
        'conflict',
        'The receipt changes an existing identity. Recheck the original host request.',
      );
    if (old.identity && old.dispatch_id !== (input.dispatch_id ?? null))
      throw new ToolError(
        'conflict',
        'The receipt changes the dispatch. Recheck the original host request.',
      );
    if (
      old.identity &&
      (old.custody === 'exact' ||
        !hostVerified ||
        (old.state === 'unknown' &&
          old.custody === 'held' &&
          old.hold_reason?.startsWith('Host identity is already held by ')))
    )
      return view(old, w.now);
    if (hostVerified && Math.abs(Date.parse(w.now) - Date.parse(input.observed_at)) > 5 * 60_000)
      throw new ToolError(
        'conflict',
        'The host receipt is stale or future-dated. Recheck this exact identity now.',
      );
    const key = identityKey(input.identity);
    if (hostVerified) {
      const owner = w.db.sqlite
        .prepare('SELECT id FROM resource_register WHERE identity_key = ? AND id <> ?')
        .get(key, id) as { id: string } | undefined;
      if (owner) {
        w.update('resource_register', id, {
          state: 'unknown',
          custody: 'held',
          identity: input.identity,
          dispatch_id: input.dispatch_id ?? null,
          hold_reason: `Host identity is already held by ${owner.id}`,
        });
        const current = row(w.db, id);
        event(w, current, 'identity_conflict');
        return view(current, w.now);
      }
    }
    w.update('resource_register', id, {
      state: 'active',
      custody: hostVerified ? 'exact' : 'declared',
      identity: input.identity,
      identity_key: hostVerified ? key : null,
      dispatch_id: input.dispatch_id ?? null,
      observed_at: hostVerified ? input.observed_at : null,
      observation_source: hostVerified ? 'host_helper' : 'client_declaration',
      measure_bytes: hostVerified ? (input.measure_bytes ?? null) : null,
      measure_at: hostVerified && input.measure_bytes !== undefined ? input.observed_at : null,
      hold_reason: hostVerified ? null : 'Host receipt authentication pending',
    });
    const current = row(w.db, id);
    event(w, current, hostVerified ? 'host_receipt' : 'client_receipt');
    return view(current, w.now);
  };
  return {
    coverageList(read) {
      const rows = read.db.sqlite
        .prepare(
          "SELECT value FROM settings WHERE key LIKE 'resource_register_coverage:%' ORDER BY key LIMIT 36",
        )
        .all() as { value: string }[];
      const seen = rows.map(({ value }) => {
        const record = JSON.parse(value) as Omit<RegisterCoverage, 'held'>;
        return {
          ...record,
          held:
            !record.complete ||
            record.unmatched_count > 0 ||
            !record.observed_at ||
            Date.parse(read.now) - Date.parse(record.observed_at) > 10 * 60_000,
        };
      });
      const kinds = ['worktree', 'worker', 'process', 'port', 'container', 'temp_dir'] as const;
      const sources = ['orca', 'orca', 'process', 'port', 'docker', 'filesystem'] as const;
      return {
        rows: [
          ...seen,
          ...kinds.flatMap((kind, i) =>
            seen.some((r) => r.kind === kind)
              ? []
              : [
                  {
                    kind,
                    source: sources[i]!,
                    observed_at: null,
                    complete: false,
                    unmatched_count: 0,
                    next_actor:
                      kind === 'worker' ? ('coordinator' as const) : ('producer' as const),
                    held: true,
                  },
                ],
          ),
        ],
      };
    },
    hostCoverage(w, input) {
      const key = `resource_register_coverage:${input.kind}:${input.source}`;
      const existing = w.db.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
        { value: string } | undefined;
      if (Math.abs(Date.parse(w.now) - Date.parse(input.observed_at)) > 5 * 60_000)
        throw new ToolError(
          'conflict',
          'Coverage observation is stale or future-dated. Read the host again.',
        );
      if (
        existing &&
        (JSON.parse(existing.value) as { observed_at: string }).observed_at > input.observed_at
      )
        throw new ToolError(
          'conflict',
          'A newer coverage observation already exists. Read the host again.',
        );
      if (existing && existing.value === JSON.stringify(input))
        return this.coverageList({ ...w, actor: w.actor } as ReadContext);
      if (existing) w.update('settings', key, { value: input });
      else w.insert('settings', { key, value: input });
      w.event({
        type: 'resource.register_changed',
        summary: `Resource coverage ${input.kind}: ${input.complete && input.unmatched_count === 0 ? 'observed' : 'held'}`,
        data: {
          action: 'coverage',
          kind: input.kind,
          source: input.source,
          unmatched_count: input.unmatched_count,
          complete: input.complete,
        },
      });
      return this.coverageList({ ...w, actor: w.actor } as ReadContext);
    },
    list(read, query) {
      const limit = query.limit;
      // Legacy rows are a read projection. Their client-supplied locator/workspace JSON never
      // becomes an exact identity, and no historical ownership is silently reassigned.
      const union = `
        SELECT id, request_key, request_hash, item_id, run_id, pending_transfer_key, dispatch_id, kind, state, custody,
          host_id, identity_key, identity, receipt_boundary, lease_holder, lease_expires_at,
          observed_at, observation_source, measure_bytes, measure_at, hold_reason,
          released_at, created_at, updated_at, version FROM resource_register
        UNION ALL
        SELECT rr.id, 'legacyresource_' || rr.id, '', r.item_id, rr.run_id, NULL, NULL, rr.kind,
          CASE WHEN rr.released_at IS NOT NULL THEN 'released'
               WHEN r.state IN ('open','needs_input','parked') THEN 'active' ELSE 'unknown' END,
          CASE WHEN rr.released_at IS NOT NULL OR r.state IN ('open','needs_input','parked')
               THEN 'declared' ELSE 'held' END,
          'unknown', NULL, NULL, 'after_start', rr.run_id,
          COALESCE(r.lease_expires_at, rr.started_at), rr.started_at, 'agent_declaration',
          NULL, NULL, CASE WHEN rr.released_at IS NULL THEN 'Legacy declaration lacks verified host identity' ELSE NULL END,
          rr.released_at, rr.created_at, rr.updated_at, 1
        FROM run_resources rr JOIN runs r ON r.id = rr.run_id
        UNION ALL
        SELECT 'legacyclaim_' || r.id, 'legacyclaim_' || r.id, '', r.item_id, r.id, NULL,
          CASE WHEN json_valid(r.orchestrator) THEN
            CASE WHEN json_type(r.orchestrator, '$.dispatch_id') = 'text'
              THEN json_extract(r.orchestrator, '$.dispatch_id') ELSE NULL END
          ELSE NULL END,
          'worker',
          CASE WHEN r.state IN ('open','needs_input','parked') THEN 'active' ELSE 'released' END,
          CASE WHEN r.state IN ('open','needs_input','parked') AND json_valid(r.orchestrator) THEN
            CASE WHEN json_type(r.orchestrator, '$.dispatch_id') = 'text' THEN 'declared' ELSE 'held' END
          ELSE 'held' END,
          'unknown', NULL, NULL, 'after_start', r.id, COALESCE(r.lease_expires_at, r.created_at),
          r.last_signal_at, 'client_claim', NULL, NULL, 'Legacy claim lacks verified host receipt',
          CASE WHEN r.state IN ('open','needs_input','parked') THEN NULL ELSE r.updated_at END,
          r.created_at, r.updated_at, r.version
        FROM runs r WHERE r.is_lead = 1`;
      const clauses: string[] = ['id > ?'];
      const args: unknown[] = [query.cursor ?? ''];
      for (const field of ['item_id', 'run_id', 'kind', 'state'] as const) {
        const value = query[field];
        if (value) {
          clauses.push(`${field} = ?`);
          args.push(value);
        }
      }
      const rows = read.db.sqlite
        .prepare(`SELECT * FROM (${union}) WHERE ${clauses.join(' AND ')} ORDER BY id LIMIT ?`)
        .all(...args, limit + 1) as Raw[];
      const page = rows.slice(0, limit);
      return {
        rows: page.map((r) => {
          // Client fields may contain paths or secrets. The projection exposes no locator or
          // workspace bytes, and treats malformed dispatch strings as unverified.
          if (
            r.id.startsWith('legacyclaim_') &&
            r.dispatch_id &&
            (!/^[A-Za-z0-9_-]{1,100}$/.test(r.dispatch_id) || !!findSecret(r.dispatch_id))
          )
            return view({ ...r, dispatch_id: null, custody: 'held' }, read.now);
          return view(r, read.now);
        }),
        next_cursor: rows.length > limit ? page.at(-1)!.id : null,
      };
    },
    intent(w, input) {
      const boundary = ['worktree', 'temp_dir', 'container'].includes(input.kind)
        ? 'before_use'
        : 'after_start';
      if (input.receipt_boundary !== boundary)
        throw new ToolError(
          'validation',
          `The ${input.kind} receipt boundary must be ${boundary}.`,
        );
      const keyUsedElsewhere = w.db.sqlite
        .prepare(
          `SELECT 1 FROM resource_transfer_requests WHERE request_key = ?
        UNION ALL SELECT 1 FROM resource_renewal_requests WHERE request_key = ?`,
        )
        .get(input.request_key, input.request_key);
      if (keyUsedElsewhere)
        throw new ToolError(
          'conflict',
          'This request key already belongs to another resource operation.',
        );
      const existing = w.db.sqlite
        .prepare('SELECT * FROM resource_register WHERE request_key = ?')
        .get(input.request_key) as Raw | undefined;
      if (existing) {
        if (existing.request_hash !== requestHash(input))
          throw new ToolError(
            'conflict',
            'This request key belongs to a different intent. Reconcile the original request.',
          );
        return view(existing, w.now);
      }
      const owner = run(w.db, input.run_id, w.now);
      if (owner.item_id !== input.item_id)
        throw new ToolError(
          'forbidden',
          'The live run belongs to another ticket. Use that ticket and run.',
        );
      const id = newId('rrg');
      w.insert('resource_register', {
        id,
        request_key: input.request_key,
        request_hash: requestHash(input),
        item_id: input.item_id,
        run_id: input.run_id,
        kind: input.kind,
        state: 'pending',
        custody: 'declared',
        host_id: input.host_id,
        receipt_boundary: input.receipt_boundary,
        lease_holder: input.run_id,
        lease_expires_at: deadline(w.now, input.lease_seconds),
      });
      const current = row(w.db, id);
      event(w, current, 'intent');
      return view(current, w.now);
    },
    hostIntent(w, input) {
      const existing = w.db.sqlite
        .prepare('SELECT 1 FROM resource_register WHERE request_key = ?')
        .get(input.request_key);
      return { resource: this.intent(w, input), created: !existing };
    },
    clientReceipt: (w, id, input) => receipt(w, id, input, false),
    hostReceipt: (w, id, input) => receipt(w, id, input, true),
    outcome(w, id, input, hostVerified = false) {
      if (input.outcome === 'failed' && !hostVerified)
        throw new ToolError('forbidden', 'Failed outcome requires authenticated host custody.');
      const old = row(w.db, id);
      const transfer = w.db.sqlite
        .prepare('SELECT * FROM resource_transfer_requests WHERE request_key = ?')
        .get(input.request_key) as TransferRequest | undefined;
      if (transfer) {
        if (transfer.resource_id !== id || old.pending_transfer_key !== input.request_key)
          throw new ToolError('conflict', 'The transfer request is not pending on this resource.');
        if (transfer.state === input.outcome) return view(old, w.now);
        if (transfer.state !== 'pending')
          throw new ToolError('conflict', 'The transfer outcome is already settled.');
        w.update('resource_transfer_requests', transfer.id, { state: input.outcome });
        w.update(
          'resource_register',
          id,
          input.outcome === 'failed'
            ? { pending_transfer_key: null, hold_reason: null }
            : { hold_reason: 'Transfer outcome unknown; host recheck required' },
        );
        const current = row(w.db, id);
        event(w, current, `transfer_${input.outcome}`);
        return view(current, w.now);
      }
      if (old.request_key !== input.request_key)
        throw new ToolError('conflict', 'The outcome request key differs from the intent.');
      // A host can lose custody after an exact receipt (for example, failed
      // teardown). Preserve the identity for reconciliation, never release it.
      if (input.outcome === 'unknown' && old.identity_key && !hostVerified)
        throw new ToolError(
          'forbidden',
          'An exact resource hold requires authenticated host custody.',
        );
      if (old.state === input.outcome) return view(old, w.now);
      if (old.pending_transfer_key)
        throw new ToolError('conflict', 'A transfer is pending. Reconcile it before this outcome.');
      if (old.state === 'active' && old.custody === 'exact' && input.outcome === 'unknown') {
        w.update('resource_register', id, {
          state: 'unknown',
          custody: 'held',
          hold_reason: 'Host resource outcome unknown; producer triage required',
        });
        const current = row(w.db, id);
        event(w, current, 'host_unknown');
        return view(current, w.now);
      }
      if (old.state !== 'pending')
        throw new ToolError(
          'conflict',
          'Only a pending intent can become failed or unknown. Recheck the host request.',
        );
      w.update('resource_register', id, {
        state: input.outcome,
        custody: 'held',
        hold_reason:
          input.outcome === 'unknown' ? 'Receipt or host outcome unknown' : 'Host action failed',
      });
      const current = row(w.db, id);
      event(w, current, input.outcome);
      return view(current, w.now);
    },
    renew(w, id, input, hostVerified = false) {
      const old = row(w.db, id);
      const existing = w.db.sqlite
        .prepare(
          'SELECT resource_id, request_hash FROM resource_renewal_requests WHERE request_key = ?',
        )
        .get(input.request_key) as { resource_id: string; request_hash: string } | undefined;
      if (existing) {
        if (
          existing.resource_id !== id ||
          existing.request_hash !== requestHash({ resource_id: id, ...input })
        )
          throw new ToolError('conflict', 'This renewal key belongs to another request.');
        return view(old, w.now);
      }
      const keyUsedElsewhere = w.db.sqlite
        .prepare(
          `SELECT 1 FROM resource_register WHERE request_key = ?
        UNION ALL SELECT 1 FROM resource_transfer_requests WHERE request_key = ?`,
        )
        .get(input.request_key, input.request_key);
      if (keyUsedElsewhere)
        throw new ToolError('conflict', 'This renewal key already belongs to another operation.');
      if (old.custody === 'exact' && !hostVerified)
        throw new ToolError(
          'forbidden',
          'Exact custody renewal requires a fresh authenticated host receipt.',
        );
      if (old.state !== 'active')
        throw new ToolError(
          'conflict',
          'Only an active resource can renew. Recheck its host state.',
        );
      if (old.custody === 'exact' && !input.observed_at)
        throw new ToolError('validation', 'Exact renewal needs a fresh host observation time.');
      if (
        old.custody === 'exact' &&
        input.observed_at &&
        Math.abs(Date.parse(w.now) - Date.parse(input.observed_at)) > 5 * 60_000
      )
        throw new ToolError(
          'conflict',
          'The renewal observation is stale or future-dated. Recheck the host resource.',
        );
      const until = deadline(w.now, input.lease_seconds);
      w.insert('resource_renewal_requests', {
        id: newId('rrn'),
        resource_id: id,
        request_key: input.request_key,
        request_hash: requestHash({ resource_id: id, ...input }),
        lease_expires_at: until,
      });
      if (until > old.lease_expires_at || hostVerified)
        w.update('resource_register', id, {
          lease_expires_at: until > old.lease_expires_at ? until : old.lease_expires_at,
          ...(hostVerified
            ? { observed_at: input.observed_at, observation_source: 'host_helper' }
            : {}),
        });
      const current = row(w.db, id);
      event(w, current, 'renew');
      return view(current, w.now);
    },
    transfer(w, id, input) {
      const old = row(w.db, id);
      const keyUsedElsewhere = w.db.sqlite
        .prepare(
          `SELECT 1 FROM resource_register WHERE request_key = ?
        UNION ALL SELECT 1 FROM resource_renewal_requests WHERE request_key = ?`,
        )
        .get(input.request_key, input.request_key);
      if (keyUsedElsewhere)
        throw new ToolError('conflict', 'This transfer key belongs to another operation.');
      const existing = w.db.sqlite
        .prepare('SELECT * FROM resource_transfer_requests WHERE request_key = ?')
        .get(input.request_key) as TransferRequest | undefined;
      if (existing) {
        if (
          existing.resource_id !== id ||
          existing.request_hash !== requestHash({ source_id: id, ...input })
        )
          throw new ToolError(
            'conflict',
            'This transfer key belongs to another request. Reconcile that request.',
          );
        return view(old, w.now);
      }
      if (old.state !== 'active' || old.custody !== 'exact')
        throw new ToolError('conflict', 'Only an exact active resource can request transfer.');
      if (old.pending_transfer_key)
        throw new ToolError(
          'conflict',
          'A transfer already waits for a host receipt. Reconcile it first.',
        );
      const target = run(w.db, input.target_run_id, w.now);
      if (target.item_id !== old.item_id)
        throw new ToolError(
          'forbidden',
          'Transfer to another ticket needs a separately approved ownership request.',
        );
      if (old.run_id === target.id)
        throw new ToolError(
          'validation',
          'Target run already holds this resource. Renew its lease instead.',
        );
      const next = newId('rrq');
      w.insert('resource_transfer_requests', {
        id: next,
        resource_id: id,
        request_key: input.request_key,
        request_hash: requestHash({ source_id: id, ...input }),
        from_run_id: old.run_id,
        target_run_id: target.id,
        lease_seconds: input.lease_seconds,
        state: 'pending',
      });
      w.update('resource_register', id, { pending_transfer_key: input.request_key });
      const current = row(w.db, id);
      event(w, current, 'transfer_intent');
      return view(current, w.now);
    },
    release(w, id, input, hostVerified = false) {
      const old = row(w.db, id);
      if (old.request_key !== input.request_key)
        throw new ToolError('conflict', 'The release request key differs from the intent.');
      if (old.state === 'released') return view(old, w.now);
      if (old.pending_transfer_key)
        throw new ToolError(
          'conflict',
          'A transfer is pending. Reconcile its host request before release.',
        );
      if (old.custody === 'exact' && !hostVerified)
        throw new ToolError('forbidden', 'Exact release requires an authenticated host receipt.');
      if (old.state !== 'active')
        throw new ToolError(
          'conflict',
          'Only an active resource can release. Resolve its hold first.',
        );
      w.update('resource_register', id, {
        state: 'released',
        released_at: w.now,
      });
      const current = row(w.db, id);
      event(w, current, 'release');
      return view(current, w.now);
    },
    settle(w, id, input) {
      if (!registerSettleBody.safeParse(input).success)
        throw new ToolError('validation', 'Settlement needs a bounded kind-specific host proof.');
      const old = row(w.db, id);
      if (old.request_key !== input.request_key)
        throw new ToolError('conflict', 'The settlement request key differs from the intent.');
      const result = input.proof.result === 'absent' ? 'released' : 'failed';
      if (old.state === result) return view(old, w.now);
      if (old.state === 'released' || old.state === 'failed')
        throw new ToolError('conflict', 'The resource already has a different terminal outcome.');
      if (old.state !== 'unknown' || old.custody !== 'held' || old.pending_transfer_key)
        throw new ToolError('conflict', 'Only a held resource with no transfer can settle.');
      const observed = Date.parse(input.observed_at);
      if (
        !Number.isFinite(observed) ||
        Math.abs(Date.parse(w.now) - observed) > 5 * 60_000 ||
        observed < Date.parse(old.updated_at)
      )
        throw new ToolError(
          'conflict',
          'The host proof predates this hold or is stale. Recheck now.',
        );
      if (input.proof.result === 'absent') {
        if (
          !old.identity_key ||
          old.kind !== input.proof.identity.kind ||
          old.host_id !== input.proof.identity.host ||
          !same(rawIdentity(old), input.proof.identity)
        )
          throw new ToolError(
            'conflict',
            'The absence proof does not match the recorded incarnation.',
          );
      } else if (old.identity || old.identity_key) {
        throw new ToolError('conflict', 'A recorded incarnation cannot be marked never created.');
      }
      w.update('resource_register', id, {
        state: result,
        custody: input.proof.result === 'absent' ? 'exact' : 'held',
        observed_at: input.observed_at,
        observation_source: 'host_helper',
        hold_reason: null,
        released_at: result === 'released' ? w.now : null,
      });
      const current = row(w.db, id);
      event(
        w,
        current,
        input.proof.result === 'absent' ? 'settled_absent' : 'settled_never_created',
      );
      return view(current, w.now);
    },
    ownerDisposition(w, id, input) {
      if (w.actor.kind !== 'owner' || w.actor.via?.via !== 'browser')
        throw new ToolError(
          'forbidden',
          'Only the owner can choose a held resource disposition in Docket.',
        );
      if (!registerOwnerDispositionBody.safeParse(input).success)
        throw new ToolError('validation', 'Choose stop or keep for the current triage.');
      const old = row(w.db, id);
      if (
        old.state === 'released' &&
        old.observation_source === 'owner_kept' &&
        input.action === 'keep'
      )
        return view(old, w.now);
      const triage = heldResourceTriage(w.db, w.now).find((entry) => entry.id === id);
      if (
        !triage ||
        !triage.present ||
        triage.triage_seq !== input.triage_seq ||
        (triage.stop_authorized && !triage.retriage_due)
      )
        throw new ToolError(
          'conflict',
          'The held resource needs fresh host presence and producer triage.',
        );
      if (input.action === 'stop') {
        w.update('resource_register', id, { hold_reason: 'owner_stop_authorized' });
        const current = row(w.db, id);
        event(w, current, 'owner_stop_authorized', {
          triage_seq: input.triage_seq,
          identity_key: old.identity_key,
        });
        return view(current, w.now);
      }
      w.update('resource_register', id, {
        state: 'released',
        custody: 'held',
        released_at: w.now,
        observation_source: 'owner_kept',
        observed_at: w.now,
        hold_reason: null,
      });
      const current = row(w.db, id);
      event(w, current, 'owner_kept', {
        triage_seq: input.triage_seq,
        identity_key: old.identity_key,
      });
      return view(current, w.now);
    },
  };
}
