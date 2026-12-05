import {
  DOCKET_DEFAULT,
  type FactExpr,
  type FactName,
  type WorkflowDefinition,
  type WorkflowState,
} from '@docket/shared';
import type { Status } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { activeLead, BlockIndex, requireItem } from '../model.js';
import { definitionFor } from './definition-for.js';
import { computeFacts, type FactSet, type TicketFactSnapshot } from './facts.js';
import { planningOwnerWaits } from './planning-approval.js';
import { stateSeqs, tokenFor } from './token.js';

type Step = WorkflowDefinition['epic'][number] | WorkflowDefinition['ticket'][number];

function matches(expr: FactExpr, facts: FactSet): boolean {
  if (typeof expr === 'string') return facts[expr];
  if ('all' in expr) return expr.all.every((part) => matches(part, facts));
  if ('any' in expr) return expr.any.some((part) => matches(part, facts));
  return !matches(expr.not, facts);
}

function missing(expr: FactExpr, facts: FactSet): FactName[] {
  if (typeof expr === 'string') return facts[expr] ? [] : [expr];
  if ('all' in expr) return [...new Set(expr.all.flatMap((part) => missing(part, facts)))];
  if ('any' in expr) {
    if (expr.any.some((part) => matches(part, facts))) return [];
    return expr.any.flatMap((part) => missing(part, facts)).slice(0, 1);
  }
  return [];
}

export interface EvaluateOptions {
  config?: Config;
  snapshot?: TicketFactSnapshot;
  /** The first actor who can clear a blocker, named park, or parent hold. */
  dynamic_owner?: WorkflowState['next_owner'];
  epic?: boolean;
  owner_waits?: number;
  problems?: number;
  definition?: WorkflowDefinition;
  owner_cache?: Map<string, WorkflowState['next_owner']>;
  token_seq?: number;
}

/** Pure definition evaluator. It never alters stored status. */
export function evaluateFacts(
  id: string,
  type: string,
  storedStatus: Status,
  facts: FactSet,
  opts: EvaluateOptions = {},
): WorkflowState {
  const definition = opts.definition ?? DOCKET_DEFAULT;
  const steps =
    type === 'Epic' ? definition.epic : opts.epic ? definition.ticket : definition.standalone;
  let index = steps.findIndex((step) => matches(step.when, facts));
  if (index < 0) index = steps.length - 1;
  // Existing work predates the planning approval model. Evaluate its present
  // phase forward without inventing a missing planning gate as a regression.
  if (facts.grandfathered && type === 'Epic') {
    const floor =
      storedStatus === 'done'
        ? 'postmortem_pending'
        : storedStatus === 'review'
          ? 'owner_review'
          : storedStatus === 'progress'
            ? 'building'
            : storedStatus === 'ready'
              ? 'approved'
              : null;
    if (floor) {
      const floorIndex = steps.findIndex((step) => step.substatus === floor);
      if (index > floorIndex) index = floorIndex;
    }
  }
  const step = steps[index]! as Step;
  const rule = step.next_owner;
  const next_owner =
    rule === null || typeof rule === 'string'
      ? rule
      : 'if' in rule
        ? facts[rule.if]
          ? rule.then
          : rule.else
        : (opts.dynamic_owner ?? (rule.from === 'epic' ? 'planner' : 'implementer'));
  const blocking = index > 0 ? missing(steps[index - 1]!.when, facts) : [];
  const next_action =
    step.next_action
      ?.replaceAll('{id}', id)
      .replaceAll('{blocking}', blocking.length ? blocking.join(', ') : 'no blocking facts') ??
    null;
  const disagrees = step.status !== storedStatus;
  return {
    phase: step.phase,
    status: step.status,
    substatus: step.substatus,
    next_owner,
    next_action,
    blocking,
    flags: {
      owner_waits: opts.owner_waits ?? 0,
      problems: opts.problems ?? 0,
      pinned: facts.owner_pin,
      disagrees,
    },
    definition: { id: definition.id, version: definition.version },
    token: '',
  };
}

export function evaluate(
  db: Db,
  itemId: string,
  now: string,
  opts: Pick<
    EvaluateOptions,
    'config' | 'snapshot' | 'definition' | 'owner_cache' | 'token_seq'
  > = {},
): WorkflowState {
  const item = opts.snapshot?.item ?? requireItem(db, itemId);
  const definition = opts.definition ?? definitionFor(db, item.project_key);
  const facts = opts.snapshot?.facts ?? computeFacts(db, itemId, now, { config: opts.config });
  const question_waits =
    opts.snapshot?.owner_waits ??
    (
      db.sqlite
        .prepare(
          'SELECT count(*) AS n FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL',
        )
        .get(itemId) as { n: number }
    ).n;
  const owner_waits =
    item.type === 'Epic'
      ? Math.max(question_waits, planningOwnerWaits(db, itemId))
      : question_waits;
  let state = evaluateFacts(itemId, item.type, item.status, facts, {
    definition,
    epic: !!item.epic_id,
    owner_waits,
  });
  state.token = tokenFor(
    itemId,
    definition.version,
    opts.token_seq ?? stateSeqs(db, [itemId]).get(itemId) ?? 0,
  );
  if (['shaped', 'waiting_on_dependency', 'parked'].includes(state.substatus)) {
    let dynamic_owner: WorkflowState['next_owner'] = null;
    if (state.substatus === 'shaped' && item.epic_id) {
      if (opts.owner_cache?.has(item.epic_id)) dynamic_owner = opts.owner_cache.get(item.epic_id)!;
      else {
        const epic = requireItem(db, item.epic_id);
        dynamic_owner = evaluateFacts(
          epic.id,
          epic.type,
          epic.status,
          computeFacts(db, epic.id, now, { config: opts.config }),
          { definition: definitionFor(db, epic.project_key) },
        ).next_owner;
        opts.owner_cache?.set(item.epic_id, dynamic_owner);
      }
    } else if (state.substatus === 'waiting_on_dependency') {
      const blockerId =
        opts.snapshot?.blocker_id ?? new BlockIndex(db, itemId).state(itemId).blocked_by[0];
      if (blockerId) {
        if (opts.owner_cache?.has(blockerId)) dynamic_owner = opts.owner_cache.get(blockerId)!;
        else {
          const blocker = opts.snapshot?.blocker_snapshot?.item ?? requireItem(db, blockerId);
          const blockerFacts =
            opts.snapshot?.blocker_snapshot?.facts ??
            computeFacts(db, blockerId, now, { config: opts.config });
          dynamic_owner = evaluateFacts(blocker.id, blocker.type, blocker.status, blockerFacts, {
            definition:
              blocker.project_key === item.project_key
                ? definition
                : definitionFor(db, blocker.project_key),
            epic: !!blocker.epic_id,
          }).next_owner;
          opts.owner_cache?.set(blockerId, dynamic_owner);
        }
      }
    } else if (state.substatus === 'parked') {
      if (opts.snapshot?.parked_owner) dynamic_owner = opts.snapshot.parked_owner;
      else {
        const waiting = activeLead(db, itemId)?.waiting_on;
        let park: { person?: boolean; orchestrator?: boolean } | null = null;
        try {
          park = typeof waiting === 'string' ? JSON.parse(waiting) : (waiting ?? null);
        } catch {
          // An old malformed park record keeps the implementer as the actor.
        }
        dynamic_owner = park?.person ? 'owner' : park?.orchestrator ? 'coordinator' : 'implementer';
      }
    }
    state = evaluateFacts(itemId, item.type, item.status, facts, {
      definition,
      epic: !!item.epic_id,
      owner_waits,
      dynamic_owner,
    });
  }
  state.flags.problems =
    opts.snapshot?.problems ??
    (db.sqlite.prepare('SELECT 1 FROM workflow_shadow_mismatches WHERE item_id = ?').get(itemId)
      ? 1
      : 0);
  return state;
}

const PAGE_STATEMENT_LIMIT = 256;
const pageStatements = new WeakMap<Db, Map<string, ReturnType<Db['sqlite']['prepare']>>>();

/** Reuse prepared statements while evaluating bounded pages on one database. */
export function workflowPageDb(db: Db): Db {
  let prepared = pageStatements.get(db);
  if (!prepared) {
    prepared = new Map();
    pageStatements.set(db, prepared);
  }
  const sqlite = new Proxy(db.sqlite, {
    get(target, property) {
      if (property === 'prepare')
        return (query: string) => {
          let statement = prepared.get(query);
          if (!statement) {
            statement = target.prepare(query);
            if (prepared.size >= PAGE_STATEMENT_LIMIT)
              prepared.delete(prepared.keys().next().value!);
            prepared.set(query, statement);
          }
          return statement;
        };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...db, sqlite };
}
