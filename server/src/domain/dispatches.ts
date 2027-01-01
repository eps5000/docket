/** Host runner observations for server-issued worker dispatches. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  ToolError,
  resolveBoxSettings,
  type BoxAccount,
  type BoxProject,
  type BoxPreset,
  type WorktreeKept,
  boxName as instanceBoxName,
  dispatchOfBox as instanceDispatchOfBox,
} from '@docket/shared';
import { sandboxProjects, SANDBOX_WAIT } from './worker-machines.js';
import type { ReadContext } from './contracts.js';
import type { Config } from '../config.js';
import type { WriteContext } from './write.js';
import {
  isRequested,
  INVESTIGATOR_LIMIT,
  stoppedAtLimit,
  requestedSql,
  bindRequestedRun,
  claimedRunSql,
  endRequestedRun,
  requestedCheckout,
  runnerCalled,
  type LiveSession,
} from './requested-workers.js';
import { newId } from './ids.js';
import { sanitizeAgentText } from './chats.js';
import { projectGit } from './project-git.js';
import { suggestedBranch } from './git-naming.js';
import { parkInfo } from './recovery-model.js';
import { projectPause, projectPauses } from './project-pause.js';
import { BlockIndex, type RunRow } from './model.js';
import { readyStates } from './next-work.js';
import { boxCreated, boxDeleted, cloudCapReason, cloudMoney, reserveBox } from './worker-cost.js';
import {
  BOXES_OFF,
  boxProviders,
  keepRunsBoxes,
  providerFull,
  settleBoxStart,
} from './provider-health.js';
import { closedReason, endRequestedChildrenForItem, type ClosedItem } from './run-children.js';
import { OWNER_STOPPED, resumedBranch, resumeOwnerStart } from './owner-stop.js';

const LEASE_MS = 10 * 60_000;
/** DKT-738: a Docket dispatch carrying a run starts only while that run can go on. */
const liveRun = (d: string) =>
  `(${d}.run_id IS NULL OR EXISTS (SELECT 1 FROM runs lr WHERE lr.id = ${d}.run_id
     AND lr.state IN ('open','needs_input','parked')))`;
/** What the headers of a runner's request say; an older runner can do neither. */
/** DKT-700: `skips` names queued dispatches whose box record the runner can't use (at most 20). */
export type RunnerCan = {
  bindsRuns: boolean;
  runsBoxes: boolean;
  skips?: string[];
  /** DKT-451: projects with a GitHub token on the runner's PC; undefined when it didn't say. */
  githubTokens?: string[];
  providerKeys?: Record<string, { saved_at: string }>;
  /** DKT-787: the runner's box presets (allow-listed, parsed); undefined when it didn't say. */
  boxPresets?: BoxPreset[];
};
/**
 * A bound worker loss may be stored as lost, as a lease-expired end, or as a runner's end whose
 * open lead Docket released (DKT-730): each is taken over on its branch.
 */
export const workerLossSql = (dispatchAlias: string, runAlias: string) =>
  `(${dispatchAlias}.state = 'lost' OR (${dispatchAlias}.state = 'ended' AND (${runAlias}.end_reason = 'lease_expired' OR ${dispatchAlias}.lead_released_at IS NOT NULL)))`;
/** Since when a worker waits for the coordinator and has no answer yet, or NULL. */
const WAITING_SINCE = `(SELECT waiting.parked_at FROM runs waiting
  WHERE waiting.id = d.run_id AND waiting.state = 'parked'
    AND json_extract(waiting.waiting_on, '$.orchestrator') = 1
    AND NOT EXISTS (SELECT 1 FROM worker_messages answer WHERE answer.dispatch_id = d.id
      AND answer."from" <> 'docket' AND answer.created_at >= waiting.parked_at))`;
/**
 * Who gets a message to "the worker" of a ticket: the one that has waited longest for an answer;
 * if none waits, the one that builds the ticket, not its reviewer.
 */
function messageTarget(
  w: WriteContext,
  itemId: string,
  dispatchId: string | null = null,
): Dispatch {
  const target = w.db.sqlite
    .prepare(
      `SELECT d.*, ${claimedRunSql('d')} AS claimed_run_id, ${WAITING_SINCE} AS since
       FROM dispatches d
       WHERE d.item_id = ? AND (d.id = ? OR (? IS NULL AND d.role <> 'producer'))
         AND d.state NOT IN ('queued','ending','ended','lost') AND d.end_outcome IS NULL
       ORDER BY since IS NULL, since, d.requested_by = 'producer', d.created_at DESC, d.id DESC
       LIMIT 1`,
    )
    .get(itemId, dispatchId, dispatchId) as Dispatch | undefined;
  if (!target)
    throw new ToolError('conflict', 'This ticket has no open worker dispatch to message.');
  if (!target.claimed_run_id)
    throw new ToolError('conflict', 'This worker dispatch has no claimed run yet.');
  return target;
}
/** A dispatch's worker by role and label. */
export function workerName(w: WriteContext, id: string): string {
  return w.db.sqlite
    .prepare(
      `SELECT d.role || ' ' || COALESCE(r.label, r.id) FROM dispatches d
       JOIN runs r ON r.id = d.run_id WHERE d.id = ?`,
    )
    .pluck()
    .get(id) as string;
}
const IDLE_PROMPT = 'Your turn ended. Finish the run, park it with what you wait for, or continue.';
type Dispatch = {
  id: string;
  project_key: string;
  item_id: string;
  role: string;
  requested_by: string;
  run_id: string | null;
  /** The run, once a worker holds it (DKT-531). */
  claimed_run_id: string | null;
  machine_id: string | null;
  box_name: string | null;
  agent: string | null;
  model: string | null;
  state: string;
  restarts: number;
  reason: string;
  brief_document_version_id: string | null;
  runner_id: string | null;
  claim_request_hash: string | null;
  lease_token_hash: string | null;
  lease_until: string | null;
  output_sequence: number;
  output_hash: string | null;
  last_output: string | null;
  last_output_at: string | null;
  last_write_at: string | null;
  process_state: string | null;
  turn_state: string | null;
  state_observed_at: string | null;
  version: number;
  end_reason: string | null;
  end_outcome: string | null;
  ended_at: string | null;
  box_state: string | null;
  box_observed_at: string | null;
  box_finding: BoxFinding | null;
  box_finding_at: string | null;
  box_hours: number | null;
  cost_usd: number | null;
  created_at: string;
  start_open: number;
  box_failures: number;
  stopped_by_owner_at: string | null;
  lead_released_at: string | null;
};
type Machine = {
  id: string;
  name: string;
  kind: string;
  config_json: string;
  facts_json: string;
  state: string;
  version: number;
  slots: number | null;
  hourly_price_usd: number | null;
  weekly_cap_usd: number | null;
};

/** Resolve a new generation once. Claim replay reads that generation's copy. */
function resolveSandbox(r: ReadContext, machine: Machine, project: string) {
  const config = JSON.parse(machine.config_json) as { provider: string; box_settings?: BoxAccount };
  if (config.provider !== 'daytona') return null;
  const row = r.db.sqlite
    .prepare('SELECT settings_json FROM box_project_settings WHERE machine_id=? AND project_key=?')
    .pluck()
    .get(machine.id, project) as string | undefined;
  if (!row || !config.box_settings) throw new ToolError('conflict', SANDBOX_WAIT);
  const settings = JSON.parse(row) as BoxProject;
  const { hourly_price_usd, create_flags } = resolveBoxSettings(config.box_settings, settings);
  return { ...config.box_settings, ...settings, create_flags, hourly_price_usd };
}
function reserveGeneration(w: WriteContext, d: Dispatch, m: Machine) {
  const settings = resolveSandbox(read(w), m, d.project_key);
  reserveBox(
    w.db,
    w.now,
    d.id,
    m.id,
    (JSON.parse(m.config_json) as { provider: string }).provider,
    settings?.hourly_price_usd ?? m.hourly_price_usd,
    settings ? JSON.stringify(settings) : null,
  );
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
/** DKT-750: the box of a dispatch carries this Docket instance (`docket-<instance>-<dispatch>`). */
const boxName = (id: string, instance: string) => {
  try {
    return instanceBoxName(id, instance);
  } catch {
    throw new ToolError('validation', 'Invalid box dispatch name.');
  }
};
const read = (w: WriteContext): ReadContext => ({ db: w.db, actor: w.actor, now: w.now });
export type BoxFinding = 'work_not_on_origin' | 'work_unreadable' | 'delete_failed';
/** DKT-527: the providers of a dispatch's boxes: the open one, the newest, and any earlier one. */
function savedProviders(w: WriteContext, id: string) {
  const rows = w.db.sqlite
    .prepare(
      'SELECT provider, ended_at FROM worker_boxes WHERE dispatch_id=? ORDER BY generation DESC',
    )
    .all(id) as { provider: string; ended_at: string | null }[];
  const open = rows.find((one) => !one.ended_at)?.provider ?? null;
  const latest = rows[0]?.provider ?? null;
  return {
    open,
    latest,
    earlier: (provider: string) =>
      provider !== latest && rows.some((one) => one.provider === provider),
  };
}
function machineHas(w: WriteContext, row: Dispatch, provider: string) {
  const selected = machine(read(w), row.machine_id);
  return (
    selected?.kind === 'box' &&
    (JSON.parse(selected.config_json) as { provider?: string }).provider === provider
  );
}
/** The box of an ended or lost dispatch: the sweep may report on it without a lease. */
function sweptDispatch(w: WriteContext, id: string, name: string, instance: string): Dispatch {
  const row = dispatch(read(w), id);
  if (name !== boxName(id, instance))
    throw new ToolError('forbidden', 'Only the dispatch-owned box can be reported.');
  if (!['ended', 'lost'].includes(row.state))
    throw new ToolError(
      'conflict',
      'Its runner still holds this box. Report it without a lease only once the dispatch ended.',
    );
  return row;
}
function clearFinding(w: WriteContext, row: Dispatch) {
  if (!row.box_finding) return;
  w.update('dispatches', row.id, { box_finding: null, box_finding_at: null });
  changed(w, row, dispatch(read(w), row.id), 'Runner found the box gone');
}
/**
 * DKT-753: Docket's register entry for the open box generation (`box`) or the worktree on it
 * (`remote_worktree`), written once from the runner's report, with the dispatch's run if it has one.
 */
function registerBox(w: WriteContext, row: Dispatch, kind: 'box' | 'remote_worktree', at: string) {
  const open = w.db.sqlite
    .prepare(
      'SELECT generation, provider FROM worker_boxes WHERE dispatch_id=? AND ended_at IS NULL',
    )
    .get(row.id) as { generation: number; provider: string } | undefined;
  if (!open) return;
  w.db.sqlite
    .prepare(
      `INSERT INTO resource_register (id,request_key,request_hash,kind,state,custody,item_id,run_id,
         dispatch_id,host_id,receipt_boundary,lease_holder,lease_expires_at,observed_at,
         observation_source,created_at,updated_at)
       VALUES (?,?,'',?,'active','exact',?,?,?,?,'after_start',?,?,?,'runner',?,?)
       ON CONFLICT (request_key) DO NOTHING`,
    )
    .run(
      newId('rrg'),
      `${kind === 'box' ? 'box' : 'rwt'}_${row.id}_${open.generation}`,
      kind,
      row.item_id,
      row.run_id,
      row.id,
      open.provider.slice(0, 80),
      row.id,
      at,
      at,
      w.now,
      w.now,
    );
}
/** DKT-775: an SSH worker's one remote worktree, <workDir>/<dispatch id>, in the register. */
const sshWorktreeKey = (id: string) => `rwt_${id}_ssh`;
function sshWorktree(r: ReadContext, id: string) {
  return r.db.sqlite
    .prepare('SELECT id, state, hold_reason FROM resource_register WHERE request_key = ?')
    .get(sshWorktreeKey(id)) as
    { id: string; state: string; hold_reason: string | null } | undefined;
}
/** DKT-753: the run a dispatch gets goes on its box rows that have none. */
function bindBoxRows(w: WriteContext, dispatchId: string, runId: string) {
  w.db.sqlite
    .prepare(
      `UPDATE resource_register SET run_id=?, updated_at=?, version=version+1
       WHERE dispatch_id=? AND run_id IS NULL AND kind IN ('box','remote_worktree')`,
    )
    .run(runId, w.now, dispatchId);
}
/** DKT-753: a box reported deleted at a provider; its rows, and its worktree's, are released. */
function releaseBoxRows(w: WriteContext, row: Dispatch, provider: string, at: string) {
  const { changes } = w.db.sqlite
    .prepare(
      `UPDATE resource_register SET state='released', released_at=?, updated_at=?, version=version+1
       WHERE state <> 'released' AND kind IN ('box','remote_worktree') AND request_key IN (
         SELECT p.prefix || '_' || wb.dispatch_id || '_' || wb.generation
         FROM worker_boxes wb, (SELECT 'box' AS prefix UNION ALL SELECT 'rwt') p
         WHERE wb.dispatch_id=? AND wb.provider=?)`,
    )
    .run(at, w.now, row.id, provider);
  if (changes)
    w.event({
      type: 'resource.register_changed',
      summary: `Box of ${row.id} at ${provider}: released`,
      item_id: row.item_id,
      project_key: row.project_key,
      data: { action: 'released', dispatch_id: row.id, provider, count: changes },
      objects: [{ kind: 'dispatch', id: row.id }],
    });
}
/** The box is gone: its hours and cost count, its slot is free, and a finding about it goes. */
function closeBox(w: WriteContext, before: Dispatch, observedAt: string, boxHours?: number) {
  const hours =
    boxHours ??
    Math.max(0, Date.parse(observedAt) - Date.parse(before.box_observed_at || observedAt)) /
      3_600_000;
  const reserved = w.db.sqlite
    .prepare(
      'SELECT hourly_price_usd AS price, provider FROM worker_boxes WHERE dispatch_id=? AND ended_at IS NULL',
    )
    .get(before.id) as { price: number | null; provider: string } | undefined;
  if (reserved) releaseBoxRows(w, before, reserved.provider, observedAt);
  const price = reserved?.price ?? 0;
  w.update('dispatches', before.id, {
    box_state: 'deleted',
    box_observed_at: observedAt,
    box_hours: (before.box_hours ?? 0) + hours,
    cost_usd: (before.cost_usd ?? 0) + hours * price,
    box_finding: null,
    box_finding_at: null,
  });
  boxDeleted(w.db, before.id, observedAt, hours);
}
/** The reverse of boxName, for this instance's names only (DKT-750). Null for any other name. */
export const dispatchOfBox = instanceDispatchOfBox;
function dispatch(r: ReadContext, id: string): Dispatch {
  const row = r.db.sqlite
    .prepare(`SELECT d.*, ${claimedRunSql('d')} AS claimed_run_id FROM dispatches d WHERE d.id = ?`)
    .get(id) as Dispatch | undefined;
  if (!row) throw new ToolError('not_found', 'No dispatch has that ID.');
  return row;
}
function machine(r: ReadContext, id: string | null): Machine | null {
  if (!id) return null;
  return r.db.sqlite
    .prepare('SELECT * FROM worker_machines WHERE id = ?')
    .get(id) as Machine | null;
}
const boxesFull = (w: WriteContext, selected: Machine) =>
  providerFull(boxProviders(w.db, w.now).get(selected.id)!);
function view(row: Dispatch) {
  return {
    id: row.id,
    project_key: row.project_key,
    item_id: row.item_id,
    role: row.role,
    requested_by: row.requested_by,
    run_id: row.run_id,
    machine_id: row.machine_id,
    agent: row.agent,
    model: row.model,
    brief_document_version_id: row.brief_document_version_id,
    state: row.state,
    restarts: row.restarts,
    reason: row.reason,
    version: row.version,
    lease_until: row.lease_until,
    last_output: row.last_output,
    last_output_at: row.last_output_at,
    process_state: row.process_state,
    turn_state: row.turn_state,
    state_observed_at: row.state_observed_at,
    end_reason: row.end_reason,
    end_outcome: row.end_outcome,
    output_sequence: row.output_sequence,
    box_state: row.box_state,
    box_observed_at: row.box_observed_at,
  };
}
function changed(w: WriteContext, before: Dispatch, after: Dispatch, summary: string): void {
  w.event({
    type: 'worker.updated',
    summary,
    item_id: after.item_id,
    project_key: after.project_key,
    objects: [{ kind: 'dispatch', id: after.id }],
    data: {
      dispatch: {
        old: { id: before.id, state: before.state, version: before.version },
        new: { id: after.id, state: after.state, version: after.version },
      },
    },
  });
}
function machineChanged(w: WriteContext, row: Machine, projectKey: string | null): void {
  w.event({
    type: 'worker.updated',
    summary: 'Runner reported worker machine facts',
    project_key: projectKey,
    objects: [{ kind: 'worker_machine', id: row.id }],
    data: { machine: { id: row.id, version: row.version + 1 } },
  });
}
function leaseToken(key: string, id: string, runner: string, request: string): string {
  return createHmac('sha256', key).update(`${id}\0${runner}\0${request}`).digest('hex');
}
function claimed(r: ReadContext, id: string, token: string, allowExpired = false): Dispatch {
  const row = dispatch(r, id);
  if (
    !row.lease_token_hash ||
    !row.lease_until ||
    (!allowExpired && row.lease_until <= r.now) ||
    ['queued', 'ended', 'lost'].includes(row.state)
  )
    throw new ToolError('conflict', 'This dispatch has no current claim.');
  const supplied = Buffer.from(hash(token), 'hex');
  if (!timingSafeEqual(Buffer.from(row.lease_token_hash, 'hex'), supplied))
    throw new ToolError('forbidden', 'This runner does not hold the dispatch lease.');
  return row;
}
/** The dispatch whose current lease `token` is; it counts as the runner calling. */
export function active(w: WriteContext, id: string, token: string): Dispatch {
  const row = claimed(read(w), id, token);
  runnerCalled(w, row);
  return row;
}
function laterOrNow(value: string | undefined, now: string): string {
  return value && value <= now ? value : now;
}
const parsed = (text: string | undefined, otherwise: unknown) => {
  try {
    return text === undefined ? otherwise : (JSON.parse(text) as unknown);
  } catch {
    return otherwise;
  }
};
/**
 * DKT-451: how a remote machine signs in each agent in the role's order (its agent, the role's,
 * then the fallback order), so that a switch can copy too. No entry is the machine's own sign-in.
 */
function signInMethods(r: ReadContext, row: Dispatch) {
  const settings = r.db.sqlite
    .prepare(
      'SELECT role_agents_json, remote_sign_in_json FROM worker_settings WHERE project_key = ?',
    )
    .get(row.project_key) as { role_agents_json: string; remote_sign_in_json: string } | undefined;
  const chat = r.db.sqlite
    .prepare('SELECT fallback_json FROM chat_settings WHERE project_key = ?')
    .get(row.project_key) as { fallback_json: string } | undefined;
  const roles = (parsed(settings?.role_agents_json, {}) ?? {}) as Record<string, unknown>;
  const chosen = (parsed(settings?.remote_sign_in_json, {}) ?? {}) as Record<string, unknown>;
  const fallback = parsed(chat?.fallback_json, []);
  const order = [row.agent, roles[row.role], ...(Array.isArray(fallback) ? fallback : [])];
  const names = [
    ...new Set(order.filter((one): one is string => typeof one === 'string' && !!one)),
  ];
  return Object.fromEntries(
    names.map((name) => [
      name,
      chosen[name] === 'copy_from_this_pc' ? 'copy_from_this_pc' : 'signed_in_on_machine',
    ]),
  );
}
function workspace(r: ReadContext, row: Dispatch) {
  const item = r.db.sqlite.prepare('SELECT title FROM items WHERE id = ?').get(row.item_id) as {
    title: string;
  };
  const project = r.db.sqlite
    .prepare('SELECT main_branch FROM projects WHERE key = ?')
    .get(row.project_key) as { main_branch: string };
  const git = projectGit(r.db, row.project_key);
  let branchHint = suggestedBranch(row.item_id, item.title);
  const commit = isRequested(row) && row.run_id && requestedCheckout(r.db, row.run_id).head_sha;
  // DKT-738: the owner's Start of a run the stop parked goes on with that run's branch.
  const resumed =
    row.requested_by === 'docket' && !isRequested(row) && row.run_id
      ? resumedBranch(r.db, row.run_id)
      : null;
  if (resumed) branchHint = resumed;
  // A requested worker has a commit to check out, not a branch to go on with.
  else if (row.restarts > 0 && !isRequested(row)) {
    const prior = r.db.sqlite
      .prepare(
        `SELECT run.workspace, CASE WHEN ${workerLossSql('previous', 'run')} THEN 1 ELSE 0 END AS was_loss
         FROM dispatches previous
         JOIN runs run ON run.id = previous.run_id
         WHERE previous.item_id = ? AND previous.role = ? AND previous.restarts = ?
         ORDER BY previous.ended_at DESC,previous.id DESC LIMIT 1`,
      )
      .get(row.item_id, row.role, row.restarts - 1) as
      { workspace: string | null; was_loss: number } | undefined;
    let saved: { branch?: string } | null = null;
    try {
      saved = prior?.workspace ? (JSON.parse(prior.workspace) as { branch?: string }) : null;
    } catch {
      // A damaged workspace cannot authorize a new branch for a takeover.
    }
    if (!prior?.was_loss || !saved?.branch)
      throw new ToolError('conflict', 'The lost worker has no verified branch to resume.');
    branchHint = saved.branch;
  }
  return {
    repository: git.github_repo,
    base_ref: `origin/${project.main_branch}`,
    branch_hint: branchHint,
    branch_rule: git.branch_rule,
    ...(commit ? { commit } : {}),
    remote_sign_in: signInMethods(r, row),
  };
}

/** DKT-853: Stop and each worker heartbeat stamp updated_at. A silent runner
 * cannot hold the slot forever. Keep the stop and its parked run for the owner. */
export function settleSilentStops(w: WriteContext, graceMs: number): void {
  const cutoff = new Date(Date.parse(w.now) - graceMs).toISOString();
  const ids = w.db.sqlite
    .prepare(
      `SELECT id FROM dispatches WHERE state NOT IN ('ended','lost')
       AND stopped_by_owner_at <= ? AND updated_at <= ?`,
    )
    .pluck()
    .all(cutoff, cutoff) as string[];
  for (const id of ids) {
    const before = dispatch(read(w), id);
    const outcome = before.end_outcome ?? 'interrupted';
    w.update('dispatches', id, {
      state: 'ended',
      end_outcome: outcome,
      end_reason: before.end_reason ?? OWNER_STOPPED,
      ended_at: w.now,
      lease_until: w.now,
      ...settleBoxStart(w, before, 'other'),
    });
    const sessions = w.db.sqlite
      .prepare('SELECT id FROM worker_sessions WHERE dispatch_id = ? AND ended_at IS NULL')
      .pluck()
      .all(id) as string[];
    for (const session of sessions)
      w.update('worker_sessions', session, { ended_at: w.now, end_reason: outcome });
    changed(
      w,
      before,
      dispatch(read(w), id),
      'Docket ended the stopped dispatch after runner silence',
    );
  }
}

export const dispatchesService = {
  assertProducerMessage(w: WriteContext, itemId: string) {
    messageTarget(w, itemId);
    // A worker can also be asked for on the epic itself.
    const epicId = w.db.sqlite
      .prepare("SELECT CASE WHEN type = 'Epic' THEN id ELSE epic_id END FROM items WHERE id = ?")
      .pluck()
      .get(itemId) as string | null;
    const lead = w.actor.run_id
      ? (w.db.sqlite
          .prepare('SELECT item_id,session_id,is_lead,state FROM runs WHERE id = ?')
          .get(w.actor.run_id) as
          | { item_id: string; session_id: string | null; is_lead: number; state: string }
          | undefined)
      : undefined;
    if (
      !epicId ||
      !lead ||
      lead.item_id !== epicId ||
      lead.session_id !== w.actor.session_id ||
      lead.is_lead !== 1 ||
      !['open', 'needs_input', 'parked'].includes(lead.state)
    )
      throw new ToolError('forbidden', 'Only this ticket’s epic producer can message its worker.');
  },
  ownerMessage(w: WriteContext, dispatchId: string, text: string, expectedVersion?: number) {
    const row = dispatch(read(w), dispatchId);
    const result = this.queueMessage(w, row.item_id, text, 'owner', dispatchId, expectedVersion);
    w.event({
      type: 'note.added',
      summary: text,
      item_id: row.item_id,
      project_key: row.project_key,
      data: { text, to: 'worker', message_id: result.message_id, state: 'queued' },
    });
    return result;
  },
  /**
   * DKT-687: the owner's Stop, in one transaction: the stop record, and a claimed run parked with
   * nothing to wait for. One that hasn't claimed its ticket ends (queued) or is ended by its
   * runner; a requested worker before its session ends its child run. A second stop changes nothing.
   */
  ownerStop(w: WriteContext, id: string, expectedVersion?: number) {
    const before = dispatch(read(w), id);
    const answer = (row: Dispatch) => {
      const runId = row.claimed_run_id ?? row.run_id;
      const run = runId
        ? (w.db.sqlite.prepare('SELECT state FROM runs WHERE id = ?').pluck().get(runId) as
            string | undefined)
        : undefined;
      return {
        dispatch_id: row.id,
        state: row.state,
        run_id: runId,
        run_state: run ?? null,
        stopped_by_owner_at: row.stopped_by_owner_at,
      };
    };
    if (before.stopped_by_owner_at) return answer(before);
    if (['ended', 'lost'].includes(before.state))
      throw new ToolError('conflict', 'This worker has ended; there is nothing to stop.');
    if (expectedVersion !== undefined && before.version !== expectedVersion)
      throw new ToolError('conflict', 'This worker changed since you read it. Read it and retry.');
    // An implementer's claim names its dispatch before /session binds the run (DKT-530).
    const runId =
      before.claimed_run_id ??
      (isRequested(before)
        ? null
        : ((w.db.sqlite
            .prepare(
              `SELECT id FROM runs WHERE item_id = ? AND is_lead = 1
                 AND state IN ('open','needs_input','parked') AND json_valid(orchestrator)
                 AND json_extract(orchestrator,'$.dispatch_id') = ?
               ORDER BY created_at DESC LIMIT 1`,
            )
            .pluck()
            .get(before.item_id, before.id) as string | undefined) ?? null));
    const run = runId
      ? (w.db.sqlite.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow | undefined)
      : undefined;
    if (run && ['open', 'needs_input', 'parked'].includes(run.state)) {
      // Its own wait no longer wakes it: only a message does (or the owner's Start, DKT-738).
      w.update('runs', run.id, {
        state: 'parked',
        parked_reason: OWNER_STOPPED,
        waiting_on: {},
        parked_at: run.state === 'parked' && run.parked_at ? run.parked_at : w.now,
        lease_expires_at: null,
        restart_deadline_at: null,
        park_activity: { since: w.now, flag: null },
        status_update: null,
        coordinator_park: null,
        summary: null,
        exit_report: null,
      });
      w.event({
        type: 'run.parked',
        summary: `The owner stopped the ${before.role} on ${before.item_id}; its run is parked`,
        item_id: before.item_id,
        project_key: before.project_key,
        data: { run_id: run.id, reason: OWNER_STOPPED, waiting_on: {}, from: run.state },
        objects: [{ kind: 'run', id: run.id }],
      });
    }
    // Queued, or requested before its session opened (its child run had no agent yet): it ends now.
    const requested = !runId && isRequested(before);
    const ends = before.state === 'queued' || requested;
    w.update('dispatches', id, {
      stopped_by_owner_at: w.now,
      reason: OWNER_STOPPED,
      // An implementer's run is the dispatch's own from its claim, before /session binds it.
      ...(runId && !before.run_id ? { run_id: runId } : {}),
      ...(ends
        ? {
            state: 'ended',
            end_outcome: 'interrupted',
            end_reason: OWNER_STOPPED,
            ended_at: w.now,
            lease_until: w.now,
            ...settleBoxStart(w, before, 'other'),
          }
        : {}),
    });
    if (runId && !before.run_id) bindBoxRows(w, id, runId);
    // Nothing restarts its child run; the run's end tells the producer once.
    if (requested) endRequestedRun(w, before, OWNER_STOPPED);
    const after = dispatch(read(w), id);
    changed(w, before, after, `The owner stopped the ${before.role} on ${before.item_id}`);
    return answer(after);
  },
  queueMessage(
    w: WriteContext,
    itemId: string,
    text: string,
    from: 'owner' | 'producer' | 'docket',
    dispatchId?: string,
    expectedVersion?: number,
  ) {
    if (from === 'docket' && (w.actor.kind !== 'system' || !dispatchId))
      throw new ToolError('forbidden', 'A Docket message requires a system dispatch.');
    const target = messageTarget(w, itemId, dispatchId);
    if (expectedVersion !== undefined && target.version !== expectedVersion)
      throw new ToolError('conflict', 'This worker changed since you read it. Read it and retry.');
    if (from === 'producer') this.assertProducerMessage(w, itemId);
    const id = newId('msg');
    w.insert('worker_messages', {
      id,
      dispatch_id: target.id,
      from,
      body: text,
      state: 'queued',
      created_at: w.now,
    });
    w.event({
      type: 'worker.updated',
      summary: `${from === 'owner' ? 'Owner' : from === 'docket' ? 'Docket' : 'Producer'} queued a worker message`,
      item_id: itemId,
      project_key: target.project_key,
      objects: [{ kind: 'dispatch', id: target.id }],
      data: { dispatch: { id: target.id, message_id: id, message_state: 'queued' } },
    });
    return { message_id: id, dispatch_id: target.id, state: 'queued' as const };
  },
  wait(r: ReadContext, can?: RunnerCan) {
    const paused = projectPauses(r.db);
    const queued = r.db.sqlite
      .prepare(
        `SELECT d.*, i.status = 'progress' AS resume FROM dispatches d
      JOIN projects p ON p.key = d.project_key AND p.deleted_at IS NULL
      LEFT JOIN worker_settings s ON s.project_key = d.project_key
      LEFT JOIN items i ON i.id = d.item_id
      LEFT JOIN worker_epic_holds h ON h.item_id = CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END
      WHERE d.state = 'queued' AND (? OR NOT ${requestedSql('d')}) AND s.started_by = 'docket'
        AND COALESCE(s.held,0) = 0 AND COALESCE(h.held,0) = 0
        AND (d.role != 'implementer' OR i.archived_at IS NULL AND (i.status = 'ready'
             OR d.run_id IS NOT NULL AND i.status = 'progress'))
        AND (d.role != 'implementer' OR d.requested_by != 'docket' OR ${liveRun('d')})
        AND (d.role != 'implementer' OR NOT EXISTS
             (SELECT 1 FROM runs r WHERE r.item_id = d.item_id AND r.is_lead = 1
              AND r.state IN ('open','needs_input','parked') AND r.id IS NOT d.run_id))
      ORDER BY d.created_at, d.id`,
      )
      .all(can?.bindsRuns ? 1 : 0) as (Dispatch & { resume: number | null })[];
    const rows = queued.filter((row) => !paused.has(row.project_key));
    const ready = readyStates(
      r.db,
      new BlockIndex(r.db),
      rows.filter((row) => row.role === 'implementer').map((row) => row.item_id),
      { ignorePause: true },
    );
    const money = cloudMoney(r.db, r.now);
    const providers = boxProviders(r.db, r.now);
    const configured = sandboxProjects(r);
    const row = rows.find((candidate) => {
      if (can?.skips?.includes(candidate.id)) return false;
      // DKT-738: the owner's Start of a run the stop parked carries its run; its ticket is In progress.
      if (
        candidate.role === 'implementer' &&
        !candidate.resume &&
        !ready.get(candidate.item_id)?.startable
      )
        return false;
      if (!candidate.machine_id) return true;
      if (configured.get(candidate.machine_id)?.has(candidate.project_key) === false) return false;
      const box = providers.get(candidate.machine_id);
      // DKT-530: a full or resting provider keeps its own queue waiting, nobody else's.
      if (box && !can?.runsBoxes) return false;
      if (box && (providerFull(box) || (box.state !== 'working' && !box.trial))) return false;
      return !cloudCapReason(r.db, r.now, candidate.machine_id, candidate.id, money);
    });
    const at = row && this.machineConfig(r, row.machine_id);
    return {
      dispatch: row ? view(row) : null,
      // DKT-563: a runner saves what it is about to claim before it claims it.
      machine: at ? { id: at.id, kind: at.kind, provider: at.config.provider ?? null } : null,
      wait_reason: row ? null : 'No queued dispatch',
    };
  },
  claim(
    w: WriteContext,
    id: string,
    runner: string,
    request: string,
    hostKey: string,
    /** DKT-750: this Docket's instance, for the name of a box. */
    instance: string,
    can?: RunnerCan,
    machineId?: string,
  ) {
    const before = dispatch(read(w), id);
    if (isRequested(before) && !can?.bindsRuns)
      throw new ToolError('conflict', "This runner can't start requested workers. Update it.");
    const requestHash = hash(request);
    const token = leaseToken(hostKey, id, runner, request);
    if (before.state !== 'queued') {
      if (
        before.runner_id === runner &&
        before.claim_request_hash === requestHash &&
        before.lease_until &&
        !['ended', 'lost'].includes(before.state) &&
        before.lease_token_hash === hash(token)
      ) {
        runnerCalled(w, before);
        if (before.lease_until <= w.now) {
          w.update('dispatches', id, {
            lease_until: new Date(Date.parse(w.now) + LEASE_MS).toISOString(),
          });
          changed(w, before, dispatch(read(w), id), 'Runner renewed dispatch claim');
        }
        const current = dispatch(read(w), id);
        return {
          dispatch: view(current),
          lease_token: token,
          box_name: current.box_name,
          machine: this.machineConfig(read(w), current.machine_id, current.id),
          workspace: workspace(read(w), current),
        };
      }
      throw new ToolError(
        'conflict',
        'This dispatch was claimed by another runner or is no longer queued.',
      );
    }
    // Each pass may move a dispatch that nobody has claimed.
    if (machineId !== undefined && machineId !== before.machine_id)
      throw new ToolError('conflict', 'This dispatch moved to another machine. Ask for it again.');
    // A wait response may predate the owner switching this project back to Orca.
    // Check at claim time in the same write transaction; existing workers still replay.
    const starter = w.db.sqlite
      .prepare('SELECT started_by FROM worker_settings WHERE project_key = ?')
      .get(before.project_key) as { started_by: string } | undefined;
    if (starter?.started_by !== 'docket')
      throw new ToolError('conflict', 'Orca starts workers for this project.');
    const paused = projectPause(w.db, before.project_key);
    if (paused)
      throw new ToolError(
        'conflict',
        `The owner paused ${before.project_key}: ${paused.reason}. This worker stays queued until the pause ends.`,
      );
    const openRun =
      before.role === 'implementer' &&
      w.db.sqlite
        .prepare(
          "SELECT 1 FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open','needs_input','parked') AND id IS NOT ? LIMIT 1",
        )
        .get(before.item_id, before.run_id);
    if (openRun) throw new ToolError('conflict', 'This ticket has an open run.');
    if (before.role === 'implementer') {
      const item = w.db.sqlite
        .prepare('SELECT status,archived_at FROM items WHERE id=?')
        .get(before.item_id) as { status: string; archived_at: string | null } | undefined;
      const eligible =
        !item?.archived_at &&
        (before.requested_by !== 'docket' ||
          !!w.db.sqlite
            .prepare(`SELECT ${liveRun('d')} FROM dispatches d WHERE d.id = ?`)
            .pluck()
            .get(id)) &&
        (item?.status === 'ready'
          ? readyStates(w.db, new BlockIndex(w.db), [before.item_id], { ignorePause: true }).get(
              before.item_id,
            )?.startable
          : // DKT-738: the owner's Start of a run the stop parked carries the run of an In-progress ticket.
            !!before.run_id && item?.status === 'progress');
      if (!eligible) throw new ToolError('conflict', 'This ticket is no longer ready to start.');
    }
    const held = w.db.sqlite
      .prepare(
        `SELECT 1 FROM worker_settings s
      LEFT JOIN items i ON i.id = ?
      LEFT JOIN worker_epic_holds h ON h.item_id = CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END
      WHERE s.project_key = ? AND (s.held = 1 OR COALESCE(h.held,0) = 1)`,
      )
      .get(before.item_id, before.project_key);
    if (held) throw new ToolError('conflict', 'Worker starts are held for this project or epic.');

    const box = machine(read(w), before.machine_id);
    if (box?.kind === 'box') {
      if (!can?.runsBoxes) throw new ToolError('conflict', BOXES_OFF);
      const cap = cloudCapReason(w.db, w.now, box.id, id);
      if (cap) throw new ToolError('conflict', cap);
      if (boxesFull(w, box))
        throw new ToolError(
          'conflict',
          'Box provider is at its slot cap; dispatch remains queued.',
        );
      reserveGeneration(w, before, box);
    }
    w.update('dispatches', id, {
      state: 'starting',
      runner_id: runner,
      claim_request_hash: requestHash,
      lease_token_hash: hash(token),
      lease_until: new Date(Date.parse(w.now) + LEASE_MS).toISOString(),
      start_open: true,
      ...(box?.kind === 'box' ? { box_name: boxName(id, instance), box_state: 'reserved' } : {}),
    });
    const after = dispatch(read(w), id);
    changed(w, before, after, 'Runner claimed dispatch');
    return {
      dispatch: view(after),
      lease_token: token,
      // DKT-750 review: the runner makes the box only under this name, so a changed instance shows.
      box_name: after.box_name,
      machine: this.machineConfig(read(w), before.machine_id, id),
      workspace: workspace(read(w), after),
    };
  },
  machineConfig(r: ReadContext, id: string | null, dispatchId?: string) {
    const row = machine(r, id);
    const saved =
      dispatchId && row?.kind === 'box'
        ? (r.db.sqlite
            .prepare(
              'SELECT resolved_settings_json FROM worker_boxes WHERE dispatch_id=? ORDER BY generation DESC LIMIT 1',
            )
            .pluck()
            .get(dispatchId) as string | null)
        : null;
    const settings = saved ? (JSON.parse(saved) as { hourly_price_usd: number }) : null;

    return (
      row && {
        id: row.id,
        name: row.name,
        kind: row.kind,
        config: {
          ...(JSON.parse(row.config_json) as Record<string, unknown>),
          ...(settings && { box_settings: settings }),
        } as Record<string, unknown>,
        slots: row.slots,
        hourly_price_usd: settings?.hourly_price_usd ?? row.hourly_price_usd,
        weekly_cap_usd: row.weekly_cap_usd,
      }
    );
  },
  requeue(w: WriteContext, id: string, token: string, reason: string) {
    const before = claimed(read(w), id, token);
    const item = w.db.sqlite
      .prepare('SELECT id, project_key, status, archived_at FROM items WHERE id = ?')
      .get(before.item_id) as ClosedItem;
    const closed = isRequested(before) && closedReason(item);
    // A request whose ticket closed doesn't go on.
    if (!closed) runnerCalled(w, before);
    const box = machine(read(w), before.machine_id);
    if (
      before.state !== 'starting' ||
      before.claimed_run_id ||
      (box?.kind === 'box' ? before.box_state !== 'deleted' : !!before.box_name)
    )
      throw new ToolError('conflict', 'Only an unstarted dispatch can return to the queue.');
    // DKT-775: its row names this machine; the runner that prepared the worktree ends it instead.
    const tree = box?.kind === 'ssh' ? sshWorktree(read(w), id) : undefined;
    if (tree && tree.state !== 'released')
      throw new ToolError(
        'conflict',
        'This dispatch has a registered SSH worktree. End it instead.',
      );
    const masked = w.maskAgentText(reason);
    w.update('dispatches', id, {
      state: 'queued',
      reason: masked,
      ...settleBoxStart(w, before, 'failed', masked),
      runner_id: null,
      claim_request_hash: null,
      lease_token_hash: null,
      lease_until: null,
      process_state: null,
      state_observed_at: null,
      ...(box?.kind === 'box' ? { box_name: null, box_state: null, box_observed_at: null } : {}),
    });
    changed(w, before, dispatch(read(w), id), 'Runner returned dispatch to queue');
    // A request whose ticket closed while it started ends here, like one that waited in the queue.
    if (closed) endRequestedChildrenForItem(w, item, closed);
    return { dispatch: view(dispatch(read(w), id)) };
  },
  state(
    w: WriteContext,
    id: string,
    token: string,
    next: string,
    reason?: string,
    _observedAt?: string,
  ) {
    const before = active(w, id, token);
    // A deleted box wakes without a second claim. A repeated starting
    // report must return the reserved generation, even after another edit.
    const answer = (row: Dispatch) => {
      const machine =
        next === 'starting' && row.state === 'starting' && row.box_state === 'reserved'
          ? this.machineConfig(read(w), row.machine_id, id)
          : null;
      return { dispatch: view(row), ...(machine?.config.box_settings ? { machine } : {}) };
    };
    // DKT-687: after the owner's stop only the stop's own end is reported; the reason stays.
    if (before.stopped_by_owner_at) {
      if (next !== 'parked' && next !== 'ending') return answer(before);
      reason = OWNER_STOPPED;
    }
    const allowed: Record<string, string[]> = {
      starting: ['working', 'waiting', 'parked', 'stalled', 'ending'],
      working: ['waiting', 'parked', 'stalled', 'ending'],
      waiting: ['working', 'parked', 'stalled', 'ending'],
      parked: ['starting', 'working', 'ending'],
      stalled: ['working', 'waiting', 'parked', 'ending'],
      ending: [],
    };
    if (before.state === next) {
      if (reason !== undefined && reason !== before.reason) {
        w.update('dispatches', id, { reason: w.maskAgentText(reason) });
        const after = dispatch(read(w), id);
        changed(w, before, after, 'Runner updated worker reason');
        return answer(after);
      }
      return answer(before);
    }
    if (!allowed[before.state]?.includes(next))
      throw new ToolError('conflict', 'That worker state transition is not allowed.');
    const selected = machine(read(w), before.machine_id);
    if (
      selected?.kind === 'box' &&
      before.state === 'parked' &&
      before.box_state === 'deleted' &&
      next === 'working'
    )
      throw new ToolError('conflict', 'Wake a deleted box through starting before work.');
    if (
      before.state === 'parked' &&
      next === 'starting' &&
      selected?.kind === 'box' &&
      before.box_state === 'deleted'
    ) {
      const cap = cloudCapReason(w.db, w.now, selected.id, id);
      if (cap) throw new ToolError('conflict', cap);
      if (boxesFull(w, selected))
        throw new ToolError('conflict', 'Box provider is at its slot cap; wake remains parked.');
      reserveGeneration(w, before, selected);
    }
    w.update('dispatches', id, {
      state: next,
      // DKT-700: a runner's reason is the agent's text, so it is masked like every other one.
      reason: reason === undefined ? before.reason : w.maskAgentText(reason),
      ...(selected?.kind === 'box' &&
      before.state === 'parked' &&
      next === 'starting' &&
      before.box_state === 'deleted'
        ? { box_state: 'reserved', box_observed_at: null }
        : {}),
      ...(next === 'working' ? settleBoxStart(w, before, 'worked') : {}),
      ...(next === 'starting' ? { start_open: true } : {}),
      // Loss grace starts when the server receives the state report. A host
      // timestamp can describe an older observation but cannot age the proof.
      state_observed_at: w.now,
    });
    const after = dispatch(read(w), id);
    changed(w, before, after, 'Runner reported worker state');
    return answer(after);
  },
  output(
    w: WriteContext,
    id: string,
    token: string,
    sequence: number,
    text: string,
    observedAt?: string,
  ) {
    const before = active(w, id, token);
    const masked = sanitizeAgentText(text, (value) => w.maskAgentText(value));
    const digest = hash(masked);
    if (sequence <= before.output_sequence) {
      if (sequence === before.output_sequence && digest === before.output_hash)
        return { acknowledged_sequence: sequence, version: before.version };
      throw new ToolError('conflict', 'Output sequence was already recorded with different text.');
    }
    if (sequence !== before.output_sequence + 1)
      throw new ToolError('conflict', 'Send the next output sequence.');
    w.update('dispatches', id, {
      last_output: masked,
      last_output_at: laterOrNow(observedAt, w.now),
      output_sequence: sequence,
      output_hash: digest,
    });
    const after = dispatch(read(w), id);
    changed(w, before, after, 'Runner reported worker output');
    return { acknowledged_sequence: sequence, version: after.version };
  },
  session(
    w: WriteContext,
    id: string,
    token: string,
    input: {
      agent: string;
      model?: string | null;
      acp_session_id: string;
      mcp_session_id?: string | null;
      run_id?: string | null;
      agent_label?: string;
      workspace?: { path: string };
      resume_token_digest?: string;
    },
    host?: { config: Config; live: LiveSession },
  ) {
    const before = active(w, id, token);
    if (input.run_id && before.run_id && input.run_id !== before.run_id)
      throw new ToolError('conflict', 'The dispatch is bound to another run.');
    if (input.run_id) {
      const run = w.db.sqlite.prepare('SELECT item_id FROM runs WHERE id = ?').get(input.run_id) as
        { item_id: string } | undefined;
      if (!run || run.item_id !== before.item_id)
        throw new ToolError('conflict', 'The run does not belong to this dispatch item.');
    }
    const existing = w.db.sqlite
      .prepare(
        'SELECT * FROM worker_sessions WHERE dispatch_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
      )
      .get(id) as
      | { id: string; agent: string; acp_session_id: string | null; mcp_session_id: string | null }
      | undefined;
    if (
      existing?.acp_session_id === input.acp_session_id &&
      existing.agent === input.agent &&
      existing.mcp_session_id === (input.mcp_session_id ?? null)
    )
      return {
        session: { id: existing.id, dispatch_id: id, acp_session_id: existing.acp_session_id },
      };
    if (isRequested(before)) bindRequestedRun(w, host!.config, host!.live, before, input);
    else if (before.run_id && input.mcp_session_id) resumeOwnerStart(w, before, input, host?.live);
    if (existing)
      w.update('worker_sessions', existing.id, { ended_at: w.now, end_reason: 'replaced' });
    const sessionId = newId('ws');
    w.insert('worker_sessions', {
      id: sessionId,
      dispatch_id: id,
      agent: input.agent,
      model: input.model ?? null,
      acp_session_id: input.acp_session_id,
      mcp_session_id: input.mcp_session_id ?? null,
      started_at: w.now,
    });
    w.update('dispatches', id, {
      agent: input.agent,
      model: input.model ?? null,
      run_id: input.run_id ?? before.run_id,
    });
    if (input.run_id && !before.run_id) bindBoxRows(w, id, input.run_id);
    const after = dispatch(read(w), id);
    changed(w, before, after, 'Runner bound worker session');
    return {
      session: { id: sessionId, dispatch_id: id, acp_session_id: input.acp_session_id },
      dispatch: view(after),
    };
  },
  end(
    w: WriteContext,
    id: string,
    token: string,
    input: {
      outcome: string;
      reason: string;
      observed_at?: string;
      usage?: Record<string, unknown> | null;
      cost_usd?: number | null;
      counts_for?: 'ticket';
    },
  ) {
    // An end isn't a sign that the worker goes on.
    const before = claimed(read(w), id, token);
    // The first end that its runner reported stays. An owner's stop is no failure (DKT-687).
    const limited = stoppedAtLimit(w.db, before);
    const outcome =
      before.end_outcome ?? (limited || before.stopped_by_owner_at ? 'interrupted' : input.outcome);
    const endedAt = laterOrNow(input.observed_at, w.now);
    const run = before.claimed_run_id
      ? (w.db.sqlite.prepare('SELECT state FROM runs WHERE id = ?').get(before.claimed_run_id) as
          { state: string } | undefined)
      : undefined;
    const needsGrace = run && ['open', 'needs_input'].includes(run.state);
    const session = w.db.sqlite
      .prepare(
        'SELECT id,usage_json FROM worker_sessions WHERE dispatch_id = ? ORDER BY (ended_at IS NULL) DESC, started_at DESC LIMIT 1',
      )
      .get(id) as { id: string; usage_json: string | null } | undefined;
    const priorUsage =
      before.end_outcome && session?.usage_json
        ? (JSON.parse(session.usage_json) as Record<string, unknown>)
        : {};
    const previousAgentCost = typeof priorUsage.cost_usd === 'number' ? priorUsage.cost_usd : 0;
    const agentCost =
      input.cost_usd ??
      (typeof input.usage?.cost_usd === 'number' ? input.usage.cost_usd : null) ??
      (before.end_outcome ? previousAgentCost : null);
    const usage =
      input.usage || agentCost !== null || Object.keys(priorUsage).length
        ? JSON.stringify({
            ...priorUsage,
            ...(input.usage ?? {}),
            ...(agentCost !== null ? { cost_usd: agentCost } : {}),
          })
        : null;
    if (session)
      w.update('worker_sessions', session.id, {
        ended_at: endedAt,
        end_reason: outcome,
        usage_json: usage,
      });
    else if (usage)
      w.insert('worker_sessions', {
        id: newId('ws'),
        dispatch_id: id,
        agent: before.agent ?? 'unknown',
        model: before.model,
        acp_session_id: null,
        mcp_session_id: null,
        started_at: before.created_at,
        ended_at: endedAt,
        end_reason: outcome,
        usage_json: usage,
      });
    const endReason = limited
      ? INVESTIGATOR_LIMIT
      : (before.end_outcome && before.end_reason) ||
        (before.stopped_by_owner_at ? OWNER_STOPPED : w.maskAgentText(input.reason));
    w.update('dispatches', id, {
      state: needsGrace ? 'ending' : 'ended',
      end_reason: endReason,
      // DKT-563: what the ticket did wrong says nothing about the provider, but still costs a try.
      ...settleBoxStart(
        w,
        before,
        outcome === 'failed' && input.counts_for !== 'ticket' ? 'failed' : 'other',
        endReason,
      ),
      end_outcome: outcome,
      ended_at: needsGrace ? null : endedAt,
      cost_usd:
        before.cost_usd == null && agentCost == null
          ? null
          : (before.cost_usd ?? 0) - previousAgentCost + (agentCost ?? 0),
      lease_until: needsGrace ? before.lease_until : endedAt,
      process_state: needsGrace ? 'exited' : before.process_state,
      state_observed_at: needsGrace ? w.now : before.state_observed_at,
    });
    const after = dispatch(read(w), id);
    changed(w, before, after, 'Runner ended dispatch');
    // Without a worker, or parked for one that is gone: nobody will work this run any more.
    // The owner's stop keeps a requested run parked for a message to wake.
    const kept = !!before.stopped_by_owner_at && run?.state === 'parked';
    if (isRequested(before) && !needsGrace && !kept) endRequestedRun(w, before, endReason);
    return {
      dispatch: view(after),
      cleanup_state: after.box_name && after.box_state !== 'deleted' ? 'pending' : 'none',
      restarts: before.restarts,
    };
  },
  heartbeat(
    w: WriteContext,
    input: {
      runner_id: string;
      machines: { id: string; state: string; reason?: string; facts: Record<string, unknown> }[];
      workers: {
        dispatch_id: string;
        lease_token: string;
        process_state: string;
        turn_state: string;
        last_output?: string;
        last_output_at?: string;
        last_write_at?: string;
      }[];
    },
    can?: RunnerCan,
  ) {
    keepRunsBoxes(w, !!can?.runsBoxes);
    const machines = input.machines.map((observation) => {
      const row = machine(read(w), observation.id);
      if (!row) return { id: observation.id, accepted: false, code: 'not_found' };
      const before = (parsed(row.facts_json, {}) ?? {}) as Record<string, unknown>;
      const known = before.github_token_projects;
      w.update('worker_machines', row.id, {
        state: observation.state,
        facts_json: JSON.stringify({
          // DKT-451: a runner's report of its machine keeps what it said of its tokens.
          ...(known === undefined ? {} : { github_token_projects: known }),
          // DKT-787: and of its box presets.
          ...(before.box_presets === undefined ? {} : { box_presets: before.box_presets }),
          provider_keys: before.provider_keys,
          ...observation.facts,
          version:
            observation.facts.version === undefined
              ? undefined
              : w.maskAgentText(String(observation.facts.version)),
          // DKT-757: the check's reason lives on the machine row; a report without one clears it.
          reason:
            observation.reason === undefined ? undefined : w.maskAgentText(observation.reason),
        }),
        last_seen: w.now,
      });
      const project = w.db.sqlite
        .prepare('SELECT project_key FROM worker_machines WHERE id = ?')
        .get(row.id) as { project_key: string | null };
      machineChanged(w, row, project.project_key);
      return { id: observation.id, accepted: true };
    });
    // DKT-451: the runner's own PC holds the tokens; a runner that says nothing changes nothing.
    if (can?.githubTokens || can?.providerKeys) {
      const reported = {
        ...(can.githubTokens && { github_token_projects: can.githubTokens }),
        ...(can.providerKeys && { provider_keys: can.providerKeys }),
      };
      const locals = w.db.sqlite
        .prepare("SELECT * FROM worker_machines WHERE kind = 'local'")
        .all() as (Machine & { project_key: string | null })[];
      for (const local of locals) {
        const facts = (parsed(local.facts_json, {}) ?? {}) as Record<string, unknown>;
        if (
          Object.entries(reported).every(
            ([field, value]) => JSON.stringify(facts[field]) === JSON.stringify(value),
          )
        )
          continue;
        w.update('worker_machines', local.id, {
          facts_json: JSON.stringify({ ...facts, ...reported }),
        });
        machineChanged(w, local, local.project_key);
      }
    }
    // DKT-787: the runner's box presets are its PC's too, masked again here; none said, none changed.
    if (can?.boxPresets) {
      const mask = (value: string) => w.maskAgentText(value);
      const presets = can.boxPresets.map((preset) =>
        Object.fromEntries(
          Object.entries(preset).map(([key, value]) => [
            key,
            typeof value === 'string'
              ? mask(value)
              : Array.isArray(value)
                ? value.map(mask)
                : value,
          ]),
        ),
      );
      const locals = w.db.sqlite
        .prepare("SELECT * FROM worker_machines WHERE kind = 'local'")
        .all() as (Machine & { project_key: string | null })[];
      for (const local of locals) {
        const facts = (parsed(local.facts_json, {}) ?? {}) as Record<string, unknown>;
        if (JSON.stringify(facts.box_presets) === JSON.stringify(presets)) continue;
        w.update('worker_machines', local.id, {
          facts_json: JSON.stringify({ ...facts, box_presets: presets }),
        });
        machineChanged(w, local, local.project_key);
      }
    }
    const instructions: { action: 'wake' | 'stop'; dispatch_id: string; reason: string }[] = [];
    const workers = input.workers.map((observation) => {
      try {
        // A refused worker must not leave its row half updated while other
        // workers in the same heartbeat remain accepted.
        return w.db.sqlite.transaction(() => {
          const before = claimed(read(w), observation.dispatch_id, observation.lease_token, true);
          if (before.runner_id !== input.runner_id)
            throw new ToolError('forbidden', 'This runner does not hold the dispatch.');
          runnerCalled(w, before);
          const limited = stoppedAtLimit(w.db, before);
          // DKT-687: the runner hears the owner's stop at each heartbeat while the dispatch is open
          // (a saved wake of its own ends on it), and after /end while the process lives.
          const stopNow = () =>
            instructions.push({
              action: 'stop',
              dispatch_id: before.id,
              reason: limited ? INVESTIGATOR_LIMIT : OWNER_STOPPED,
            });
          // /end is terminal evidence. A late host heartbeat cannot revive its
          // process observation, restart loss grace, or renew its claim.
          if (before.end_outcome !== null) {
            if ((limited || before.stopped_by_owner_at) && observation.process_state === 'alive')
              stopNow();
            return { dispatch_id: before.id, accepted: true, lease_until: before.lease_until };
          }
          let stopLifted = false;
          const until = new Date(Date.parse(w.now) + LEASE_MS).toISOString();
          const hostWrite = observation.last_write_at
            ? laterOrNow(observation.last_write_at, w.now)
            : null;
          const resumed =
            before.state === 'stalled' &&
            before.turn_state === 'idle' &&
            observation.turn_state === 'running';
          w.update('dispatches', before.id, {
            state: resumed ? 'working' : before.state,
            ...(resumed ? settleBoxStart(w, before, 'worked') : {}),
            process_state: observation.process_state,
            turn_state: observation.turn_state,
            state_observed_at:
              before.process_state !== observation.process_state ||
              resumed ||
              ((observation.process_state === 'exited' ||
                observation.process_state === 'unreachable') &&
                before.claimed_run_id &&
                !!w.db.sqlite
                  .prepare('SELECT 1 FROM runs WHERE id = ? AND last_signal_at >= ?')
                  .get(before.claimed_run_id, before.state_observed_at)) ||
              !before.state_observed_at
                ? w.now
                : before.state_observed_at,
            last_output:
              observation.last_output === undefined
                ? before.last_output
                : sanitizeAgentText(observation.last_output, (value) => w.maskAgentText(value)),
            last_output_at: observation.last_output_at
              ? laterOrNow(observation.last_output_at, w.now)
              : observation.last_output === undefined
                ? before.last_output_at
                : w.now,
            last_write_at:
              hostWrite && (!before.last_write_at || hostWrite > before.last_write_at)
                ? hostWrite
                : before.last_write_at,
            lease_until: until,
          });
          changed(w, before, dispatch(read(w), before.id), 'Runner reported worker heartbeat');
          if (
            observation.process_state === 'alive' &&
            observation.turn_state === 'idle' &&
            before.turn_state !== 'idle' &&
            before.state !== 'parked' &&
            before.state !== 'ending' &&
            before.claimed_run_id
          ) {
            const run = w.db.sqlite
              .prepare('SELECT state FROM runs WHERE id = ?')
              .get(before.run_id) as { state: string } | undefined;
            if (run && ['open', 'needs_input'].includes(run.state)) {
              const prior = w.db.sqlite
                .prepare(
                  "SELECT 1 FROM worker_messages WHERE dispatch_id = ? AND `from` = 'docket' AND body = ? LIMIT 1",
                )
                .get(before.id, IDLE_PROMPT);
              if (!prior) {
                const messageId = newId('msg');
                w.insert('worker_messages', {
                  id: messageId,
                  dispatch_id: before.id,
                  from: 'docket',
                  body: IDLE_PROMPT,
                  state: 'queued',
                  created_at: w.now,
                });
                w.event({
                  type: 'worker.updated',
                  summary: 'Docket prompted the worker after its turn ended without finish or park',
                  item_id: before.item_id,
                  project_key: before.project_key,
                  objects: [{ kind: 'dispatch', id: before.id }],
                  data: { dispatch: { id: before.id, idle_prompt: messageId } },
                });
              } else if (before.state !== 'stalled') {
                w.update('dispatches', before.id, {
                  state: 'stalled',
                  reason: 'Turn ended again without finish or park',
                });
                w.event({
                  type: 'worker.updated',
                  summary: `Worker stalled on ${before.item_id}: a second turn ended without finish or park`,
                  item_id: before.item_id,
                  project_key: before.project_key,
                  objects: [{ kind: 'dispatch', id: before.id }],
                  data: {
                    dispatch: { id: before.id, state: 'stalled' },
                    wake_reason: 'worker_stalled',
                  },
                });
              }
            }
          }
          // While a stopped worker's process lives nothing wakes it: a wake would lift the stop
          // that the runner is still carrying out. A message waits until the process is gone.
          const stopRunning = !!before.stopped_by_owner_at && observation.process_state === 'alive';
          if (before.state === 'parked' && before.claimed_run_id && !stopRunning) {
            const parked = w.db.sqlite
              .prepare(
                'SELECT state,item_id,waiting_on,parked_at,updated_at,parked_reason FROM runs WHERE id = ?',
              )
              .get(before.run_id) as
              | (Pick<RunRow, 'state' | 'item_id' | 'waiting_on' | 'parked_at' | 'updated_at'> & {
                  parked_reason: string | null;
                })
              | undefined;
            if (parked?.state === 'parked' && !projectPause(w.db, before.project_key)) {
              const held = !!w.db.sqlite
                .prepare(
                  `SELECT 1 FROM worker_settings s
                   LEFT JOIN items i ON i.id = ?
                   LEFT JOIN worker_epic_holds h ON h.item_id = CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END
                   WHERE s.project_key = ? AND (s.held = 1 OR COALESCE(h.held,0) = 1)`,
                )
                .get(before.item_id, before.project_key);
              // After the owner's stop (which empties its wait) only a later message wakes it.
              const stoppedAt = before.stopped_by_owner_at;
              const readyNow = !held && !stoppedAt && parkInfo(w.db, parked, w.now).resume_ready;
              const resumeSource = `resume:${before.run_id}:${parked.parked_at ?? parked.updated_at}`;
              const ready = w.db.sqlite
                .prepare(
                  `SELECT seq,summary FROM events WHERE type = 'run.resume_ready'
                   AND item_id = ? AND at >= ?
                   AND json_extract(data,'$.run_id') = ?
                   AND json_extract(data,'$.dispatch_id') = ?
                   AND NOT EXISTS (
                     SELECT 1 FROM events receipt WHERE receipt.type = 'worker.updated'
                       AND json_extract(receipt.data,'$.wake_instruction.source') = ?
                   )
                   ORDER BY seq DESC LIMIT 1`,
                )
                .get(
                  before.item_id,
                  parked.parked_at ?? parked.updated_at,
                  before.run_id,
                  before.id,
                  resumeSource,
                ) as { seq: number; summary: string } | undefined;
              const messages = w.db.sqlite
                .prepare(
                  `SELECT id,"from" AS sender FROM worker_messages WHERE dispatch_id = ? AND state = 'queued'
                   AND "from" <> 'docket' AND (? IS NULL OR created_at > ?) AND NOT EXISTS (
                     SELECT 1 FROM events receipt WHERE receipt.type = 'worker.updated'
                       AND json_extract(receipt.data,'$.wake_instruction.source') = 'message:' || worker_messages.id
                   ) ORDER BY created_at,id`,
                )
                .all(before.id, stoppedAt, stoppedAt) as { id: string; sender: string }[];
              const messageWakes = messages.some((message) => !held || message.sender === 'owner');
              const sources = [
                readyNow && ready && resumeSource,
                ...(messageWakes ? messages.map((message) => `message:${message.id}`) : []),
              ].filter((value): value is string => Boolean(value));
              if (sources.length > 0) {
                const reason = messageWakes
                  ? 'Queued message for parked worker'
                  : 'Run resume_ready';
                instructions.push({ action: 'wake', dispatch_id: before.id, reason });
                // The wake lifts the owner's stop.
                if (stoppedAt) {
                  w.update('dispatches', before.id, { stopped_by_owner_at: null });
                  stopLifted = true;
                }
                for (const source of sources)
                  w.event({
                    type: 'worker.updated',
                    summary: `Docket instructed the runner to wake ${before.item_id}: ${reason}`,
                    item_id: before.item_id,
                    project_key: before.project_key,
                    objects: [{ kind: 'dispatch', id: before.id }],
                    data: { wake_instruction: { dispatch_id: before.id, source, reason } },
                  });
              }
            }
          }
          if (limited || (before.stopped_by_owner_at && !stopLifted)) stopNow();
          // DKT-700: a parked run can't resume while its project is paused, so a box isn't made for it.
          const paused = projectPause(w.db, before.project_key) ? { paused: true } : {};
          return { dispatch_id: before.id, accepted: true, lease_until: until, ...paused };
        })();
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        return { dispatch_id: observation.dispatch_id, accepted: false, code: error.code };
      }
    });
    return { accepted: true, observed_at: w.now, machines, workers, instructions };
  },
  messages(r: ReadContext, id: string, token: string) {
    claimed(r, id, token);
    const rows = r.db.sqlite
      .prepare(
        "SELECT id, `from`, body, created_at FROM worker_messages WHERE dispatch_id = ? AND state = 'queued' ORDER BY created_at, id LIMIT 50",
      )
      .all(id) as { id: string; from: string; body: string; created_at: string }[];
    return { messages: rows };
  },
  acknowledge(w: WriteContext, id: string, token: string, ack: string[]) {
    const before = active(w, id, token);
    let didChange = false;
    for (const messageId of ack) {
      const row = w.db.sqlite
        .prepare('SELECT state FROM worker_messages WHERE id = ? AND dispatch_id = ?')
        .get(messageId, id) as { state: string } | undefined;
      if (!row) throw new ToolError('not_found', 'No message for this dispatch has that ID.');
      if (row.state === 'queued') {
        w.update('worker_messages', messageId, { state: 'delivered' });
        didChange = true;
      }
    }
    if (didChange) changed(w, before, dispatch(read(w), id), 'Runner acknowledged worker message');
    return this.messages(read(w), id, token);
  },
  boxEvent(
    w: WriteContext,
    id: string,
    token: string,
    input: {
      event: string;
      box_name: string;
      provider: string;
      observed_at?: string;
      box_hours?: number;
    },
    instance: string,
  ) {
    const before = dispatch(read(w), id);
    if (
      !before.lease_token_hash ||
      !timingSafeEqual(
        Buffer.from(before.lease_token_hash, 'hex'),
        Buffer.from(hash(token), 'hex'),
      ) ||
      (input.event !== 'deleted' &&
        (['ended', 'lost', 'queued'].includes(before.state) ||
          !before.lease_until ||
          before.lease_until <= w.now))
    )
      throw new ToolError('forbidden', 'This runner does not hold the box report lease.');
    if (
      input.box_name !== boxName(id, instance) ||
      (before.box_name && before.box_name !== input.box_name)
    )
      throw new ToolError('forbidden', 'Only the dispatch-owned box can be reported.');
    runnerCalled(w, before);
    const observedAt = laterOrNow(input.observed_at, w.now);
    const answer = (state: string) => ({
      box: { dispatch_id: id, name: input.box_name, state, observed_at: observedAt },
      cleanup_state: state === 'deleted' ? 'complete' : 'pending',
    });
    // DKT-527: the provider saved with the box counts, not the machine as it is now.
    const saved = savedProviders(w, id);
    if (input.event === 'deleted' && saved.earlier(input.provider)) {
      releaseBoxRows(w, before, input.provider, observedAt);
      return answer('deleted');
    }
    const selected = machine(read(w), before.machine_id);
    const provider =
      saved.latest ??
      (selected?.kind === 'box'
        ? (JSON.parse(selected.config_json) as { provider?: string }).provider
        : undefined);
    if (!provider || provider !== input.provider)
      throw new ToolError('conflict', 'This dispatch has no matching box provider.');
    if (before.box_state === 'deleted') {
      if (input.event !== 'deleted')
        throw new ToolError('conflict', 'Reserve the next box generation through wake first.');
      clearFinding(w, before);
      return answer('deleted');
    }
    // A pre-table or damaged dispatch must still accept its provider's deletion report.
    const openBox = w.db.sqlite
      .prepare('SELECT id FROM worker_boxes WHERE dispatch_id=? AND ended_at IS NULL')
      .get(id);
    if (!openBox) {
      if (!selected || selected.kind !== 'box')
        throw new ToolError('conflict', 'This dispatch has no matching box provider.');
      reserveBox(
        w.db,
        before.box_observed_at ?? before.created_at,
        id,
        selected.id,
        input.provider,
        selected.hourly_price_usd,
      );
    }
    if ((input.event === 'created' || input.event === 'failed') && !before.box_name)
      w.update('dispatches', id, {
        box_name: input.box_name,
        box_state: input.event,
        box_observed_at: observedAt,
      });
    else if (!before.box_name)
      throw new ToolError('conflict', 'Report box creation before later events.');
    else if (input.event === 'prepared') {
      // DKT-527: a remote worktree is on the box now; the box is unchanged. DKT-753 registers it.
      registerBox(w, before, 'remote_worktree', observedAt);
      changed(w, before, before, 'Runner reported box prepared');
      return answer('prepared');
    } else if (input.event === 'created') {
      if (before.box_state !== 'reserved')
        throw new ToolError('conflict', 'The previous box has not been deleted.');
      w.update('dispatches', id, { box_state: 'created', box_observed_at: observedAt });
    } else if (input.event === 'deleted') closeBox(w, before, observedAt, input.box_hours);
    else
      w.update('dispatches', id, {
        box_state: input.event,
      });
    if (input.event === 'created') {
      boxCreated(w.db, id, observedAt);
      registerBox(w, before, 'box', observedAt);
    }
    const after = dispatch(read(w), id);
    changed(w, before, after, `Runner reported box ${input.event}`);
    return answer(input.event);
  },
  /**
   * DKT-527: the sweep's report that a box is gone, without a lease. The runner sends it only after
   * a complete listing of its provider lacks the box, and only an ended or lost dispatch takes it.
   */
  boxGone(
    w: WriteContext,
    input: { dispatch_id: string; box_name: string; provider: string; observed_at?: string },
    instance: string,
    /** DKT-701: the owner's "This box is gone" says who found it gone. */
    summary = 'Runner found the box gone',
  ) {
    const id = input.dispatch_id;
    const before = sweptDispatch(w, id, input.box_name, instance);
    const observedAt = laterOrNow(input.observed_at, w.now);
    const answer = {
      box: { dispatch_id: id, name: input.box_name, state: 'deleted', observed_at: observedAt },
      cleanup_state: 'complete',
    };
    const saved = savedProviders(w, id);
    // A dispatch without any box row is compared with its machine, as before DKT-527.
    const current = saved.latest
      ? saved.open
      : machineHas(w, before, input.provider)
        ? input.provider
        : null;
    // An earlier provider's box, or a late one whose rows are all closed: the current box stays.
    if (input.provider !== current || before.box_state === 'deleted' || !before.box_name) {
      if (!saved.open) clearFinding(w, before);
      releaseBoxRows(w, before, input.provider, observedAt);
      return answer;
    }
    // A pre-table dispatch gets its row first, as the leased report does, so that its hours count.
    if (!saved.latest) {
      const selected = machine(read(w), before.machine_id)!;
      reserveBox(
        w.db,
        before.box_observed_at ?? before.created_at,
        id,
        selected.id,
        input.provider,
        selected.hourly_price_usd,
      );
    }
    closeBox(w, before, observedAt);
    changed(w, before, dispatch(read(w), id), summary);
    return answer;
  },
  /** DKT-527: what the sweep found on a box whose record closed; Docket tells the producer. */
  boxFinding(
    w: WriteContext,
    input: { dispatch_id: string; box_name: string; provider: string; finding: BoxFinding },
    instance: string,
  ) {
    const before = sweptDispatch(w, input.dispatch_id, input.box_name, instance);
    if (before.box_finding !== input.finding) {
      w.update('dispatches', before.id, { box_finding: input.finding, box_finding_at: w.now });
      changed(w, before, dispatch(read(w), before.id), 'Runner found a box it cannot delete');
    }
    return { dispatch_id: before.id, finding: input.finding };
  },
  /**
   * DKT-775: an SSH worker's worktree. "prepared", under the dispatch's lease, registers it once;
   * "kept" (with its reason) and "removed" come from the runner that ran it, after the end.
   */
  worktreeEvent(
    w: WriteContext,
    input: { dispatch_id: string; runner_id: string } & (
      | { event: 'prepared'; lease_token: string }
      | { event: 'kept'; reason: WorktreeKept }
      | { event: 'removed' }
    ),
  ) {
    const id = input.dispatch_id;
    const before = dispatch(read(w), id);
    if (input.event === 'prepared') {
      if (
        !before.lease_token_hash ||
        !timingSafeEqual(
          Buffer.from(before.lease_token_hash, 'hex'),
          Buffer.from(hash(input.lease_token), 'hex'),
        ) ||
        ['ended', 'lost', 'queued'].includes(before.state) ||
        !before.lease_until ||
        before.lease_until <= w.now
      )
        throw new ToolError('forbidden', 'This runner does not hold the worktree report lease.');
      if (machine(read(w), before.machine_id)?.kind !== 'ssh')
        throw new ToolError('conflict', 'Only a worker on an SSH machine reports its worktree.');
      runnerCalled(w, before);
      w.db.sqlite
        .prepare(
          `INSERT INTO resource_register (id,request_key,request_hash,kind,state,custody,item_id,run_id,
             dispatch_id,host_id,receipt_boundary,lease_holder,lease_expires_at,observed_at,
             observation_source,created_at,updated_at)
           VALUES (?,?,'','remote_worktree','active','exact',?,?,?,?,'after_start',?,?,?,'runner',?,?)
           ON CONFLICT (request_key) DO NOTHING`,
        )
        .run(
          newId('rrg'),
          sshWorktreeKey(id),
          before.item_id,
          before.run_id,
          id,
          before.machine_id!.slice(0, 80),
          id,
          w.now,
          w.now,
          w.now,
          w.now,
        );
    } else {
      if (!['ended', 'lost'].includes(before.state))
        throw new ToolError(
          'conflict',
          'Its worker still holds this worktree. Report it kept or removed only after its end.',
        );
      if (before.runner_id !== input.runner_id)
        throw new ToolError(
          'forbidden',
          'Only the runner that ran this dispatch reports its worktree.',
        );
      const row = sshWorktree(read(w), id);
      const values =
        input.event === 'removed'
          ? { state: 'released' as const, released_at: w.now, hold_reason: null }
          : { hold_reason: input.reason };
      if (
        row &&
        row.state !== 'released' &&
        (input.event === 'removed' || row.hold_reason !== input.reason)
      ) {
        w.update('resource_register', row.id, values);
        w.event({
          type: 'resource.register_changed',
          summary: `SSH worktree of ${id}: ${input.event === 'removed' ? 'released' : `kept (${input.reason})`}`,
          item_id: before.item_id,
          project_key: before.project_key,
          data: {
            action: input.event === 'removed' ? 'released' : 'held',
            dispatch_id: id,
            resource_id: row.id,
          },
          objects: [{ kind: 'dispatch', id }],
        });
      }
    }
    // As the box's "prepared": the report itself is recorded, also when it changes no row.
    changed(w, before, before, `Runner reported its worktree ${input.event}`);
    const after = sshWorktree(read(w), id);
    return { dispatch_id: id, registered: !!after, state: after?.state ?? null };
  },
  /** DKT-775: before removing a worktree, the runner asks whether Docket has it registered. */
  worktreeLookup(r: ReadContext, runnerId: string, ids: string[]) {
    const worktrees = [...new Set(ids)].map((id) => {
      const row = r.db.sqlite
        .prepare('SELECT state, runner_id FROM dispatches WHERE id = ?')
        .get(id) as { state: string; runner_id: string | null } | undefined;
      const tree = sshWorktree(r, id);
      return {
        dispatch_id: id,
        registered: !!tree && tree.state !== 'released',
        // Only the runner that ran it removes it, and only once it ended.
        ended: !!row && ['ended', 'lost'].includes(row.state) && row.runner_id === runnerId,
      };
    });
    return { worktrees };
  },
  /**
   * DKT-527: for each listed name, what Docket knows of its dispatch. Other names are never sent;
   * another instance's name, or one from before DKT-750, is not known here.
   */
  boxLookup(r: ReadContext, instance: string, runnerId: string, names: string[]) {
    const boxes = [...new Set(names)].map((name) => {
      const id = dispatchOfBox(name, instance);
      const row = id
        ? (r.db.sqlite
            .prepare('SELECT state, runner_id, project_key FROM dispatches WHERE id = ?')
            .get(id) as
            { state: string; runner_id: string | null; project_key: string } | undefined)
        : undefined;
      const providers = row
        ? (
            r.db.sqlite
              .prepare(
                'SELECT DISTINCT provider FROM worker_boxes WHERE dispatch_id=? ORDER BY generation',
              )
              .all(id) as { provider: string }[]
          ).map((one) => one.provider)
        : [];
      // DKT-753: the sweep deletes only a registered box, unless its record proves no agent ran.
      const registered = row
        ? (
            r.db.sqlite
              .prepare(
                `SELECT wb.provider FROM worker_boxes wb JOIN resource_register rr
                   ON rr.kind = 'box' AND rr.request_key = 'box_' || wb.dispatch_id || '_' || wb.generation
                 WHERE wb.dispatch_id=? GROUP BY wb.provider ORDER BY min(wb.generation)`,
              )
              .all(id) as { provider: string }[]
          ).map((one) => one.provider)
        : [];
      return {
        name,
        known: !!row,
        ended: !!row && ['ended', 'lost'].includes(row.state),
        mine: !!row && row.runner_id === runnerId,
        // Review B1: a requeued dispatch has no runner; one that another runner claimed is its.
        claimed_by_other: !!row?.runner_id && row.runner_id !== runnerId,
        providers,
        registered,
        // Review B2: the sweep reads the work with this project's token.
        ...(row && { project_key: row.project_key }),
      };
    });
    return { boxes };
  },
  /**
   * DKT-757: every machine, so that the runner can check one while no worker runs there. Each has
   * its stored config (no secrets) and the role agents, by name, of the projects whose workers
   * Docket starts and that can use it: its own project, or every such project for a shared one.
   */
  checkMachines(r: ReadContext) {
    const roles = new Map<string, string[]>();
    const settings = r.db.sqlite
      .prepare(
        `SELECT s.project_key, s.role_agents_json FROM worker_settings s
         JOIN projects p ON p.key = s.project_key
         WHERE s.started_by = 'docket' AND p.deleted_at IS NULL`,
      )
      .all() as { project_key: string; role_agents_json: string }[];
    for (const row of settings) {
      const agents = parsed(row.role_agents_json, {}) as Record<string, unknown> | null;
      roles.set(
        row.project_key,
        Object.values(agents ?? {}).filter((name): name is string => typeof name === 'string'),
      );
    }
    const rows = r.db.sqlite
      .prepare(
        'SELECT id, name, kind, project_key, config_json FROM worker_machines ORDER BY sort, id',
      )
      .all() as (Pick<Machine, 'id' | 'name' | 'kind' | 'config_json'> & {
      project_key: string | null;
    })[];
    const machines = rows.map((row) => {
      const names =
        row.kind === 'local'
          ? []
          : row.project_key === null
            ? [...roles.values()].flat()
            : (roles.get(row.project_key) ?? []);
      return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        project_key: row.project_key,
        config: parsed(row.config_json, {}) ?? {},
        agents: [...new Set(names)].sort(),
      };
    });
    return { machines };
  },
  /** DKT-527: the box machines, so that the sweep can list their providers before any claim. */
  /** DKT-527; DKT-750: with this Docket's instance, which the runner puts in its box names. */
  boxMachines(r: ReadContext, instance: string) {
    const rows = r.db.sqlite
      .prepare("SELECT id, config_json FROM worker_machines WHERE kind = 'box' ORDER BY sort, id")
      .all() as { id: string; config_json: string }[];
    const machines = rows.flatMap((row) => {
      try {
        const config = JSON.parse(row.config_json) as { provider?: unknown };
        return typeof config.provider === 'string'
          ? [{ id: row.id, provider: config.provider, config }]
          : [];
      } catch {
        return [];
      }
    });
    return { instance, machines, report_strays: true };
  },
};
