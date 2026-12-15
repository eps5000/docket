/** Typed owner authority. Decision prose and agent notes never become grants. */
import {
  GRANT_ROLE,
  GRANT_ROLE_MESSAGE,
  OWNER_STEP_HOST_ENVIRONMENT,
  PREAPPROVABLE_HOST_TARGETS,
  ToolError,
  type GrantHistoryRow,
  type OwnerGrant,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { buildLinkVersionBumps } from './decision-provenance.js';
import type { ReadContext, ServiceDeps } from './contracts.js';
import { grantHeld, PERMISSION_HELD } from './questions/permission.js';
import { newId } from './ids.js';
import { assertCallerRun, BlockIndex, ms, requireItem } from './model.js';
import { declaredOwnerSteps, hostInstallTargets } from './owner-step-requirements.js';
import type { InverseOp, WriteContext } from './write.js';

type ScopeKind = 'project' | 'epic' | 'item';
type SourceKind = 'decision' | 'answer' | 'ready' | 'instruction' | 'owner_step';
type GrantStatus = 'active' | 'superseded' | 'withdrawn';
type UseStatus = 'reserved' | 'committed' | 'uncertain' | 'canceled';
export type RedLine = { operation: string; target?: string; environment?: string };

interface GrantRow {
  id: string;
  project_key: string;
  scope_kind: ScopeKind;
  scope_id: string | null;
  descendants: string;
  source_event_seq: number;
  source_version: number;
  source_ref: string;
  source_kind: SourceKind;
  operation: string;
  target: string;
  environment: string;
  role: string;
  required_outcome: string;
  red_lines: string;
  delegated_choices: string;
  owner_only_choices: string;
  max_uses: number;
  expires_at: string;
  status: GrantStatus;
  supersedes_id: string | null;
  confirmed_at: string;
  version: number;
}

interface UseRow {
  id: string;
  grant_id: string;
  run_id: string;
  idempotency_key: string;
  operation: string;
  target: string;
  environment: string;
  role: string;
  status: UseStatus;
  lease_expires_at: string;
  receipt: string | null;
}

export interface GrantAction {
  item_id: string;
  operation: string;
  target: string;
  environment: string;
  role: string;
}

export interface ConfirmGrantInput {
  project: string;
  scope: { kind: ScopeKind; id?: string | null };
  descendants: string[];
  source_event_seq: number;
  source_version: number;
  source_ref: string;
  source_kind: SourceKind;
  operation: string;
  target: string;
  environment: string;
  role: string;
  required_outcome: string;
  red_lines: RedLine[];
  delegated_choices: string[];
  owner_only_choices: string[];
  max_uses: number;
  expires_at: string;
  supersedes_id?: string | null;
}

const PREAPPROVAL_LIFETIME_MS = 7 * 86_400_000;

const parseArray = <T>(json: string): T[] => JSON.parse(json) as T[];
const grantById = (db: Db, id: string): GrantRow | undefined =>
  db.sqlite.prepare('SELECT * FROM owner_grants WHERE id = ?').get(id) as GrantRow | undefined;
const usedCount = (db: Db, id: string, excludeUseId = ''): number =>
  (
    db.sqlite
      .prepare(
        "SELECT count(*) AS n FROM owner_grant_uses WHERE grant_id = ? AND status <> 'canceled' AND id <> ?",
      )
      .get(id, excludeUseId) as { n: number }
  ).n;

function view(db: Db, row: GrantRow): OwnerGrant {
  return {
    id: row.id,
    project: row.project_key,
    scope: { kind: row.scope_kind, id: row.scope_id },
    descendants: parseArray<string>(row.descendants),
    source_event_seq: row.source_event_seq,
    source_version: row.source_version,
    source_ref: row.source_ref,
    source_kind: row.source_kind,
    operation: row.operation,
    target: row.target,
    environment: row.environment,
    role: row.role,
    required_outcome: row.required_outcome,
    red_lines: parseArray<RedLine>(row.red_lines),
    delegated_choices: parseArray<string>(row.delegated_choices),
    owner_only_choices: parseArray<string>(row.owner_only_choices),
    max_uses: row.max_uses,
    uses_taken: usedCount(db, row.id),
    expires_at: row.expires_at,
    status: row.status,
    supersedes_id: row.supersedes_id,
    confirmed_at: row.confirmed_at,
    version: row.version,
  };
}

function sourceValid(
  db: Db,
  row: Pick<
    GrantRow,
    | 'source_event_seq'
    | 'source_version'
    | 'source_ref'
    | 'source_kind'
    | 'project_key'
    | 'scope_kind'
    | 'scope_id'
    | 'descendants'
    | 'operation'
    | 'target'
    | 'environment'
    | 'role'
    | 'required_outcome'
    | 'red_lines'
    | 'delegated_choices'
    | 'owner_only_choices'
    | 'max_uses'
    | 'expires_at'
    | 'confirmed_at'
  > & { id?: string },
): boolean {
  const event = db.sqlite
    .prepare(
      'SELECT seq, actor_kind, project_key, item_id, type, data, mutation_id FROM events WHERE seq = ?',
    )
    .get(row.source_event_seq) as
    | {
        seq: number;
        actor_kind: string;
        project_key: string | null;
        item_id: string | null;
        type: string;
        data: string | null;
        mutation_id: string;
      }
    | undefined;
  if (!event || event.actor_kind !== 'owner' || event.project_key !== row.project_key) return false;
  if (
    db.sqlite
      .prepare("SELECT 1 FROM events WHERE json_extract(data, '$.undo_of') = ? LIMIT 1")
      .get(event.mutation_id)
  )
    return false;
  const data = event.data ? (JSON.parse(event.data) as Record<string, unknown>) : {};
  if (row.source_kind === 'decision') {
    if (!['decision.published', 'decision.confirmed'].includes(event.type)) return false;
    if (data.decision_id !== row.source_ref) return false;
    const source = db.sqlite
      .prepare('SELECT authority, status, version FROM decision_records WHERE id = ?')
      .get(row.source_ref) as { authority: string; status: string; version: number } | undefined;
    const grantEvent = row.id
      ? (db.sqlite
          .prepare(
            `SELECT seq FROM events WHERE type = 'grant.confirmed'
             AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.grant_id') END) = ?
             ORDER BY seq DESC LIMIT 1`,
          )
          .get(row.id) as { seq: number } | undefined)
      : undefined;
    const metadataBumps = grantEvent
      ? buildLinkVersionBumps(db, row.source_ref, grantEvent.seq)
      : 0;
    return (
      source?.authority === 'owner' &&
      source.status === 'active' &&
      source.version === row.source_version + metadataBumps
    );
  }
  if (row.source_kind === 'answer') {
    if (event.type !== 'question.answered' || data.question_id !== row.source_ref) return false;
    const source = db.sqlite
      .prepare('SELECT answered_at, withdrawn_at FROM questions WHERE id = ?')
      .get(row.source_ref) as
      { answered_at: string | null; withdrawn_at: string | null } | undefined;
    return row.source_version === 1 && !!source?.answered_at && !source.withdrawn_at;
  }
  if (row.source_kind === 'owner_step') {
    if (event.type !== 'owner_step.preapproved' || event.item_id !== row.source_ref) return false;
    if (row.source_version !== 1 || data.kind !== 'host_install') return false;
    // Closing ends this authority permanently; a later reopen cannot revive it.
    if (
      db.sqlite
        .prepare(
          `SELECT 1 FROM events WHERE item_id = ? AND seq > ? AND type = 'item.status_changed'
           AND CASE WHEN json_valid(data) THEN json_extract(data, '$.status.new') END
             IN ('done', 'canceled') LIMIT 1`,
        )
        .get(row.source_ref, row.source_event_seq)
    )
      return false;
    if (
      row.scope_kind !== 'item' ||
      row.scope_id !== row.source_ref ||
      row.descendants !== '[]' ||
      row.operation !== 'host_install' ||
      row.target !== data.target ||
      row.environment !== OWNER_STEP_HOST_ENVIRONMENT ||
      row.role !== GRANT_ROLE ||
      row.required_outcome !== data.text ||
      row.red_lines !== '[]' ||
      row.delegated_choices !== '[]' ||
      row.owner_only_choices !== '[]' ||
      row.max_uses !== 1 ||
      !Number.isFinite(Date.parse(row.confirmed_at)) ||
      row.expires_at !==
        new Date(Date.parse(row.confirmed_at) + PREAPPROVAL_LIFETIME_MS).toISOString()
    )
      return false;
    const item = db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get(row.source_ref) as
      ReturnType<typeof requireItem> | undefined;
    if (
      !item ||
      item.project_key !== 'DKT' ||
      !['ready', 'progress'].includes(item.status) ||
      !PREAPPROVABLE_HOST_TARGETS.includes(
        data.target as (typeof PREAPPROVABLE_HOST_TARGETS)[number],
      ) ||
      !hostInstallTargets(db, item).includes(data.target as string)
    )
      return false;
    return declaredOwnerSteps(item).some(
      (step) =>
        step.kind === 'host_install' &&
        step.source === 'declared' &&
        step.target === data.target &&
        step.text === data.text &&
        step.declared_at === data.declared_at &&
        !!step.declared_by &&
        step.declared_by === data.declared_by,
    );
  }
  if (row.source_kind === 'ready') {
    if (
      event.item_id !== row.source_ref ||
      event.type !== 'item.status_changed' ||
      (data.status as { new?: string } | undefined)?.new !== 'ready'
    )
      return false;
    const source = db.sqlite
      .prepare('SELECT status FROM items WHERE id = ?')
      .get(row.source_ref) as { status: string } | undefined;
    const revisedSource = db.sqlite
      .prepare(
        "SELECT 1 FROM events WHERE item_id = ? AND seq > ? AND (type = 'item.updated' OR (type = 'item.status_changed' AND NOT (actor_kind = 'agent' AND COALESCE(json_extract(data, '$.status.new'), '') = 'progress'))) LIMIT 1",
      )
      .get(row.source_ref, event.seq);
    return !!source && ['ready', 'progress', 'review'].includes(source.status) && !revisedSource;
  }
  if (event.type !== 'owner_note.added' || data.note_id !== row.source_ref) return false;
  return (
    row.source_version === 1 &&
    !!db.sqlite.prepare('SELECT id FROM owner_notes WHERE id = ?').get(row.source_ref)
  );
}

function scopeMatches(row: GrantRow, item: { id: string; epic_id: string | null }): boolean {
  if (row.scope_kind === 'project') return true;
  return (
    row.scope_id === item.id ||
    (item.epic_id === row.scope_id && parseArray<string>(row.descendants).includes(item.id))
  );
}

function candidates(
  db: Db,
  itemId: string,
): { item: { id: string; project_key: string; epic_id: string | null }; rows: GrantRow[] } {
  const item = requireItem(db, itemId);
  const rows = db.sqlite
    .prepare(
      "SELECT * FROM owner_grants WHERE project_key = ? AND status = 'active' ORDER BY confirmed_at DESC, id DESC",
    )
    .all(item.project_key) as GrantRow[];
  return { item, rows: rows.filter((row) => scopeMatches(row, item)) };
}

export function applicableGrants(r: ReadContext, itemId: string): OwnerGrant[] {
  const { rows } = candidates(r.db, itemId);
  return rows
    .filter((row) => row.expires_at > r.now && sourceValid(r.db, row))
    .map((row) => view(r.db, row));
}

/** One bounded Overview lookup; validate only existing active grants, not every future row. */
export function ownerStepApprovalStates(
  db: Db,
  now: string,
  itemIds: Set<string>,
): Map<string, 'approved' | 'used'> {
  const rows = db.sqlite
    .prepare(
      "SELECT * FROM owner_grants WHERE project_key = 'DKT' AND source_kind = 'owner_step' AND status = 'active' AND expires_at > ?",
    )
    .all(now) as GrantRow[];
  return new Map(
    rows
      .filter((row) => itemIds.has(row.scope_id ?? '') && sourceValid(db, row))
      .map((row) => [
        `${row.scope_id}/${row.target}`,
        usedCount(db, row.id) >= row.max_uses ? 'used' : 'approved',
      ]),
  );
}

/** Owner-only history projection. It intentionally excludes target, outcome, choices and receipts. */
export function grantHistory(
  r: ReadContext,
  itemId: string,
  cursor?: string,
): { grants: GrantHistoryRow[]; next_cursor: string | null } {
  if (r.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can inspect grant history.');
  const item = requireItem(r.db, itemId);
  let before: { at: string; id: string } | null = null;
  if (cursor) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof (parsed as { at?: unknown }).at !== 'string' ||
        typeof (parsed as { id?: unknown }).id !== 'string'
      )
        throw new Error('cursor');
      before = parsed as { at: string; id: string };
    } catch {
      throw new ToolError('validation', 'Invalid grant history cursor. Reload the first page.');
    }
  }
  const matched = r.db.sqlite
    .prepare(
      `
    SELECT g.* FROM owner_grants g
    WHERE g.project_key = ?
      AND (g.scope_kind = 'project' OR g.scope_id = ? OR
        (g.scope_kind = 'epic' AND g.scope_id = ? AND
          EXISTS (SELECT 1 FROM json_each(g.descendants) WHERE value = ?)))
      AND (? IS NULL OR g.confirmed_at < ? OR (g.confirmed_at = ? AND g.id < ?))
    ORDER BY g.confirmed_at DESC, g.id DESC LIMIT 101
  `,
    )
    .all(
      item.project_key,
      item.id,
      item.epic_id,
      item.id,
      before?.at ?? null,
      before?.at ?? '',
      before?.at ?? '',
      before?.id ?? '',
    ) as GrantRow[];
  const page = matched.slice(0, 100);
  return {
    grants: page.map((row) => {
      const status =
        row.status !== 'active'
          ? row.status
          : !sourceValid(r.db, row)
            ? 'invalid_source'
            : row.expires_at <= r.now
              ? 'expired'
              : 'active';
      return {
        id: row.id,
        version: row.version,
        status,
        reason:
          status === 'invalid_source' ? 'source_changed' : status === 'active' ? 'current' : status,
        scope: { kind: row.scope_kind, id: row.scope_id },
        source_kind: row.source_kind,
        source_ref: row.source_ref,
        source_event_seq: row.source_event_seq,
        source_version: row.source_version,
        max_uses: row.max_uses,
        uses_taken: usedCount(r.db, row.id),
        expires_at: row.expires_at,
        confirmed_at: row.confirmed_at,
        supersedes_id: row.supersedes_id,
      };
    }),
    next_cursor:
      matched.length > 100 && page.length
        ? Buffer.from(
            JSON.stringify({
              at: page[page.length - 1]!.confirmed_at,
              id: page[page.length - 1]!.id,
            }),
          ).toString('base64url')
        : null,
  };
}

export function rejectedGrants(
  r: ReadContext,
  itemId: string,
): {
  items: { grant_id: string; reason: 'expired' | 'invalid_source' | 'conflict' }[];
  truncated: boolean;
} {
  const { rows } = candidates(r.db, itemId);
  const current = rows.filter((row) => row.expires_at > r.now && sourceValid(r.db, row));
  const keys = new Map<string, number>();
  for (const row of current) {
    const key = JSON.stringify([row.operation, row.target, row.environment, row.role]);
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  const rejected = rows.flatMap((row) => {
    let reason: 'expired' | 'invalid_source' | 'conflict' | null = null;
    if (!sourceValid(r.db, row)) reason = 'invalid_source';
    else if (row.expires_at <= r.now) reason = 'expired';
    else if (
      (keys.get(JSON.stringify([row.operation, row.target, row.environment, row.role])) ?? 0) > 1
    )
      reason = 'conflict';
    return reason ? [{ grant_id: row.id, reason }] : [];
  });
  return { items: rejected.slice(0, 8), truncated: rejected.length > 8 };
}

export type GrantEvaluation =
  | { kind: 'covered'; grant: OwnerGrant }
  | { kind: 'owner_choice_required'; field: string }
  | { kind: 'hold_unknown'; reason: string };

export function evaluateGrant(
  r: ReadContext,
  action: GrantAction,
  excludeUseId = '',
): GrantEvaluation {
  if (
    !action.operation ||
    !action.target ||
    !action.environment ||
    !action.role ||
    [action.operation, action.target, action.environment, action.role].some((s) => s.includes('*'))
  ) {
    return {
      kind: 'hold_unknown',
      reason: 'Exact operation, target, environment and role are required.',
    };
  }
  const { rows } = candidates(r.db, action.item_id);
  const exact = (row: GrantRow) =>
    row.operation === action.operation &&
    row.target === action.target &&
    row.environment === action.environment &&
    row.role === action.role;
  if (rows.some((row) => exact(row) && !sourceValid(r.db, row))) {
    return {
      kind: 'hold_unknown',
      reason: 'An applicable grant has stale or withdrawn owner provenance.',
    };
  }
  const active = rows.filter((row) => row.expires_at > r.now && sourceValid(r.db, row));
  for (const row of active) {
    const denied = parseArray<RedLine>(row.red_lines).some(
      (line) =>
        line.operation === action.operation &&
        (!line.target || line.target === action.target) &&
        (!line.environment || line.environment === action.environment),
    );
    if (denied || parseArray<string>(row.owner_only_choices).includes(action.operation)) {
      return { kind: 'owner_choice_required', field: 'owner_only_choice' };
    }
  }
  const matched = active.filter(exact);
  if (matched.length > 1)
    return { kind: 'hold_unknown', reason: 'Conflicting applicable owner grants.' };
  if (matched.length === 0) {
    return {
      kind: 'owner_choice_required',
      field: rows.some(exact) ? 'expired_grant' : 'exact_grant',
    };
  }
  const grant = matched[0]!;
  if (grant.source_kind === 'owner_step') {
    const index = new BlockIndex(r.db);
    const syncedPrimaryMerge = r.db.sqlite
      .prepare(
        `SELECT 1 FROM github_pr_links l JOIN github_prs p ON p.id = l.pr_id
         WHERE l.item_id = ? AND l.kind = 'primary' AND p.state = 'merged'
           AND p.merged_at IS NOT NULL LIMIT 1`,
      )
      .get(action.item_id);
    if (index.state(action.item_id).blocked || !syncedPrimaryMerge) {
      return { kind: 'owner_choice_required', field: 'prerequisites' };
    }
  }
  if (usedCount(r.db, grant.id, excludeUseId) >= grant.max_uses) {
    return { kind: 'owner_choice_required', field: 'use_limit' };
  }
  return { kind: 'covered', grant: view(r.db, grant) };
}

/** The owner approves only the current declaration; callers cannot supply grant authority. */
export function preapproveOwnerStep(
  w: WriteContext,
  input: {
    item_id: string;
    target: (typeof PREAPPROVABLE_HOST_TARGETS)[number];
    declared_at: string;
  },
): OwnerGrant {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can preapprove a step.');
  const item = requireItem(w.db, input.item_id);
  if (item.project_key !== 'DKT' || !['ready', 'progress'].includes(item.status)) {
    throw new ToolError('conflict', 'This step is not queued or in progress on Docket.');
  }
  const declaration = declaredOwnerSteps(item).find(
    (step) => step.kind === 'host_install' && step.target === input.target,
  );
  if (
    !declaration ||
    declaration.source !== 'declared' ||
    !declaration.declared_at ||
    !declaration.declared_by ||
    declaration.declared_at !== input.declared_at ||
    !hostInstallTargets(w.db, item).includes(input.target)
  ) {
    throw new ToolError('conflict', 'The owner-step declaration changed; reload before approving.');
  }
  const prior = w.db.sqlite
    .prepare(
      "SELECT * FROM owner_grants WHERE source_kind = 'owner_step' AND source_ref = ? AND operation = 'host_install' AND target = ? AND environment = ? AND role = 'agent' AND status = 'active' ORDER BY confirmed_at DESC",
    )
    .all(item.id, input.target, OWNER_STEP_HOST_ENVIRONMENT) as GrantRow[];
  for (const row of prior) {
    if (row.expires_at > w.now && sourceValid(w.db, row)) return view(w.db, row);
    const unresolved = w.db.sqlite
      .prepare(
        "SELECT 1 FROM owner_grant_uses WHERE grant_id = ? AND status IN ('reserved', 'uncertain') LIMIT 1",
      )
      .get(row.id);
    if (unresolved)
      throw new ToolError('conflict', 'An earlier use must be reconciled before new approval.');
    w.update('owner_grants', row.id, { status: 'superseded' });
  }
  const source_event_seq = w.event({
    type: 'owner_step.preapproved',
    summary: `Owner preapproved ${input.target} host install on ${item.id}`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      kind: declaration.kind,
      target: declaration.target,
      text: declaration.text,
      declared_at: declaration.declared_at,
      declared_by: declaration.declared_by,
    },
  });
  return confirmGrant(w, {
    project: item.project_key,
    scope: { kind: 'item', id: item.id },
    descendants: [],
    source_event_seq,
    source_version: 1,
    source_ref: item.id,
    source_kind: 'owner_step',
    operation: 'host_install',
    target: declaration.target,
    environment: OWNER_STEP_HOST_ENVIRONMENT,
    role: GRANT_ROLE,
    required_outcome: declaration.text,
    red_lines: [],
    delegated_choices: [],
    owner_only_choices: [],
    max_uses: 1,
    expires_at: new Date(Date.parse(w.now) + PREAPPROVAL_LIFETIME_MS).toISOString(),
  });
}

export function confirmGrant(w: WriteContext, input: ConfirmGrantInput): OwnerGrant {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can confirm a grant.');
  if (input.role !== GRANT_ROLE) throw new ToolError('validation', GRANT_ROLE_MESSAGE);
  if (input.max_uses < 1 || input.max_uses > 100 || input.expires_at <= w.now) {
    throw new ToolError('validation', 'A grant needs a future expiry and 1–100 uses.');
  }
  if (
    !input.operation ||
    !input.target ||
    !input.environment ||
    !input.role ||
    [input.operation, input.target, input.environment, input.role].some((s) => s.includes('*'))
  ) {
    throw new ToolError(
      'validation',
      'Protected grants require exact operation, target, environment and role.',
    );
  }
  if (
    (input.scope.kind === 'project') !== !input.scope.id ||
    new Set(input.descendants).size !== input.descendants.length
  ) {
    throw new ToolError('validation', 'Scope and descendants must be explicit and unique.');
  }
  const source = {
    project_key: input.project,
    source_event_seq: input.source_event_seq,
    source_version: input.source_version,
    source_ref: input.source_ref,
    source_kind: input.source_kind,
    scope_kind: input.scope.kind,
    scope_id: input.scope.id ?? null,
    descendants: JSON.stringify(input.descendants),
    operation: input.operation,
    target: input.target,
    environment: input.environment,
    role: input.role,
    required_outcome: input.required_outcome,
    red_lines: JSON.stringify(input.red_lines),
    delegated_choices: JSON.stringify(input.delegated_choices),
    owner_only_choices: JSON.stringify(input.owner_only_choices),
    max_uses: input.max_uses,
    expires_at: input.expires_at,
    confirmed_at: w.now,
  };
  if (input.source_kind === 'ready') {
    const ready = requireItem(w.db, input.source_ref);
    if (ready.version !== input.source_version) {
      throw new ToolError('conflict', 'The Ready source version changed before confirmation.');
    }
  }
  if (!sourceValid(w.db, source))
    throw new ToolError(
      'conflict',
      'The owner source event/version is missing, changed or withdrawn.',
    );
  if (input.scope.id) {
    const scoped = requireItem(w.db, input.scope.id);
    if (scoped.project_key !== input.project)
      throw new ToolError('validation', 'Scope project mismatch.');
  }
  for (const id of input.descendants) {
    const child = requireItem(w.db, id);
    if (
      child.project_key !== input.project ||
      (input.scope.kind !== 'project' && child.epic_id !== input.scope.id)
    ) {
      throw new ToolError('validation', 'A descendant is outside the declared scope.');
    }
  }
  const inverses: InverseOp[] = [];
  if (input.supersedes_id) {
    const prior = grantById(w.db, input.supersedes_id);
    if (!prior || prior.project_key !== input.project || prior.status !== 'active') {
      throw new ToolError('conflict', 'The grant to supersede is not active in this project.');
    }
    // Undo must not reactivate a predecessor while the replacement may have
    // an unresolved external use. A fresh owner confirmation is required.
    w.update('owner_grants', prior.id, { status: 'superseded' });
  }
  const id = newId('grt', ms(w.now));
  w.insert('owner_grants', {
    id,
    project_key: input.project,
    scope_kind: input.scope.kind,
    scope_id: input.scope.id ?? null,
    descendants: JSON.stringify(input.descendants),
    source_event_seq: input.source_event_seq,
    source_version: input.source_version,
    source_ref: input.source_ref,
    source_kind: input.source_kind,
    operation: input.operation,
    target: input.target,
    environment: input.environment,
    role: input.role,
    required_outcome: input.required_outcome,
    red_lines: JSON.stringify(input.red_lines),
    delegated_choices: JSON.stringify(input.delegated_choices),
    owner_only_choices: JSON.stringify(input.owner_only_choices),
    max_uses: input.max_uses,
    expires_at: input.expires_at,
    status: 'active',
    supersedes_id: input.supersedes_id ?? null,
    confirmed_at: w.now,
  });
  // An undo leaves the confirmed row withdrawn for audit and for any held
  // reservation to reconcile. It cannot silently free a use for another action.
  inverses.push({ op: 'update', table: 'owner_grants', id, set: { status: 'withdrawn' } });
  w.event({
    type: 'grant.confirmed',
    summary: `Owner confirmed typed grant ${id} for ${input.operation}`,
    project_key: input.project,
    item_id: null,
    data: {
      grant_id: id,
      source_event_seq: input.source_event_seq,
      source_version: input.source_version,
    },
    objects: [{ kind: 'decision', id }],
    inverse: inverses,
  });
  return view(w.db, grantById(w.db, id)!);
}

export function reserveGrant(
  w: WriteContext,
  action: GrantAction & { idempotency_key: string },
  deps?: Pick<ServiceDeps, 'services'>,
): { reservation_id: string; grant_id: string; status: UseStatus; lease_expires_at: string } {
  const run = assertCallerRun(w.db, w.actor, w.now);
  if (!run || run.item_id !== action.item_id || run.state !== 'open') {
    throw new ToolError('forbidden', 'The asking run must be open on this item.');
  }
  // DKT-654 (plan §8): ask the questions themselves, not only the run's state. A
  // run can be open while its answer is unread, or another question holds the item.
  if (grantHeld(w, deps, action.item_id)) throw new ToolError('conflict', PERMISSION_HELD);
  if (action.role !== GRANT_ROLE) throw new ToolError('forbidden', GRANT_ROLE_MESSAGE);
  // A replay of the same action returns its original reservation even after the
  // last permitted use has been spent. A new key can never reuse that slot.
  const prior = w.db.sqlite
    .prepare('SELECT * FROM owner_grant_uses WHERE run_id = ? AND idempotency_key = ?')
    .get(run.id, action.idempotency_key) as UseRow | undefined;
  if (prior) {
    if (
      prior.operation !== action.operation ||
      prior.target !== action.target ||
      prior.environment !== action.environment ||
      prior.role !== action.role
    ) {
      throw new ToolError('conflict', 'Idempotency key belongs to a different action.');
    }
    const grant = grantById(w.db, prior.grant_id);
    if (
      prior.status === 'reserved' &&
      (!grant ||
        grant.status !== 'active' ||
        grant.expires_at <= w.now ||
        prior.lease_expires_at <= w.now ||
        !sourceValid(w.db, grant))
    ) {
      throw new ToolError(
        'conflict',
        'Reservation is expired or its owner grant changed; reconcile its external outcome before another action.',
      );
    }
    if (prior.status === 'reserved') {
      const current = evaluateGrant({ db: w.db, actor: w.actor, now: w.now }, action, prior.id);
      if (current.kind !== 'covered' || current.grant.id !== prior.grant_id) {
        throw new ToolError(
          'conflict',
          'Current owner authority changed; do not execute this reservation before reconciling its outcome.',
        );
      }
    }
    return {
      reservation_id: prior.id,
      grant_id: prior.grant_id,
      status: prior.status,
      lease_expires_at: prior.lease_expires_at,
    };
  }
  const result = evaluateGrant({ db: w.db, actor: w.actor, now: w.now }, action);
  if (result.kind !== 'covered') {
    throw new ToolError(
      result.kind === 'hold_unknown' ? 'conflict' : 'forbidden',
      result.kind === 'hold_unknown' ? result.reason : `Owner choice required: ${result.field}.`,
    );
  }
  const id = newId('gru', ms(w.now));
  const lease = new Date(Date.parse(w.now) + 5 * 60_000).toISOString();
  w.insert('owner_grant_uses', {
    id,
    grant_id: result.grant.id,
    run_id: run.id,
    idempotency_key: action.idempotency_key,
    operation: action.operation,
    target: action.target,
    environment: action.environment,
    role: action.role,
    status: 'reserved',
    lease_expires_at: lease,
  });
  w.event({
    type: 'grant.reserved',
    summary: `Reserved one use of grant ${result.grant.id}`,
    project_key: result.grant.project,
    item_id: action.item_id,
    data: { grant_id: result.grant.id, reservation_id: id, run_id: run.id },
    objects: [{ kind: 'run', id: run.id }],
  });
  return {
    reservation_id: id,
    grant_id: result.grant.id,
    status: 'reserved',
    lease_expires_at: lease,
  };
}

export function reconcileGrant(
  w: WriteContext,
  input: { reservation_id: string; status: 'committed' | 'uncertain'; receipt?: string },
): { reservation_id: string; status: UseStatus } {
  const use = w.db.sqlite
    .prepare('SELECT * FROM owner_grant_uses WHERE id = ?')
    .get(input.reservation_id) as UseRow | undefined;
  const run = assertCallerRun(w.db, w.actor, w.now);
  if (!use || !run || use.run_id !== run.id)
    throw new ToolError('forbidden', 'Only the reserving run can reconcile this use.');
  if (use.status === input.status && use.receipt === (input.receipt ?? null)) {
    return { reservation_id: use.id, status: use.status };
  }
  const resolvingUncertain = use.status === 'uncertain' && input.status === 'committed';
  if (
    (use.status !== 'reserved' && !resolvingUncertain) ||
    (input.status === 'committed' && !input.receipt)
  ) {
    throw new ToolError('conflict', 'Reservation is already settled or has no external receipt.');
  }
  w.update('owner_grant_uses', use.id, { status: input.status, receipt: input.receipt ?? null });
  const grant = grantById(w.db, use.grant_id)!;
  w.event({
    type: 'grant.reconciled',
    summary: `Grant use ${use.id}: ${input.status}`,
    project_key: grant.project_key,
    item_id: run.item_id,
    data: { grant_id: grant.id, reservation_id: use.id, status: input.status },
    objects: [{ kind: 'run', id: run.id }],
  });
  return { reservation_id: use.id, status: input.status };
}

/** Record only an owner-listed reversible choice while its exact action reservation is usable. */
export function recordDelegatedChoice(
  w: WriteContext,
  input: {
    reservation_id: string;
    choice_index: number;
    reason_code: 'fit' | 'clarity' | 'reversibility' | 'owner_preference';
  },
): {
  reservation_id: string;
  grant_id: string;
  grant_version: number;
  choice_index: number;
  recorded: true;
} {
  const run = assertCallerRun(w.db, w.actor, w.now);
  const use = w.db.sqlite
    .prepare('SELECT * FROM owner_grant_uses WHERE id = ?')
    .get(input.reservation_id) as UseRow | undefined;
  if (!run || !use || use.run_id !== run.id || run.state !== 'open') {
    throw new ToolError('forbidden', 'Only the open reserving run can record a delegated choice.');
  }
  const grant = grantById(w.db, use.grant_id);
  if (!grant) throw new ToolError('conflict', 'The owner grant is unavailable.');
  const result = {
    reservation_id: use.id,
    grant_id: grant.id,
    grant_version: grant.version,
    choice_index: input.choice_index,
    recorded: true as const,
  };
  const existing = w.db.sqlite
    .prepare(
      "SELECT 1 FROM events WHERE type = 'grant.choice_recorded' AND json_extract(data, '$.reservation_id') = ? AND json_extract(data, '$.choice_index') = ? LIMIT 1",
    )
    .get(use.id, input.choice_index);
  if (existing) return result;
  if (
    use.status !== 'reserved' ||
    use.lease_expires_at <= w.now ||
    grant.status !== 'active' ||
    grant.expires_at <= w.now ||
    !sourceValid(w.db, grant)
  ) {
    throw new ToolError('conflict', 'The reservation or owner grant is no longer usable.');
  }
  const choice = parseArray<string>(grant.delegated_choices)[input.choice_index];
  if (!choice) throw new ToolError('forbidden', 'This choice is not delegated by the owner grant.');
  const current = evaluateGrant(
    { db: w.db, actor: w.actor, now: w.now },
    {
      item_id: run.item_id,
      operation: use.operation,
      target: use.target,
      environment: use.environment,
      role: use.role,
    },
    use.id,
  );
  if (current.kind !== 'covered' || current.grant.id !== grant.id) {
    throw new ToolError('conflict', 'Current owner authority changed; do not use this choice.');
  }
  w.event({
    type: 'grant.choice_recorded',
    summary: `Recorded delegated choice ${input.choice_index + 1} under owner grant`,
    project_key: grant.project_key,
    item_id: run.item_id,
    data: {
      grant_id: grant.id,
      grant_version: grant.version,
      reservation_id: use.id,
      choice_index: input.choice_index,
      reason_code: input.reason_code,
    },
    objects: [{ kind: 'run', id: run.id }],
  });
  return result;
}

export function withdrawGrant(w: WriteContext, id: string, expectedVersion: number): OwnerGrant {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can withdraw a grant.');
  const row = grantById(w.db, id);
  if (!row || row.status !== 'active') throw new ToolError('conflict', 'Grant is not active.');
  if (row.version !== expectedVersion)
    throw new ToolError('conflict', 'Grant version changed; reload before withdrawing.');
  const inverse = w.update('owner_grants', id, { status: 'withdrawn' });
  w.event({
    type: 'grant.withdrawn',
    summary: `Owner withdrew typed grant ${id}`,
    project_key: row.project_key,
    item_id: null,
    data: { grant_id: id },
    objects: [{ kind: 'decision', id }],
    inverse: [inverse],
  });
  return view(w.db, grantById(w.db, id)!);
}
