/** DKT-442: deterministic worker admission. Planning has no I/O or side effects. */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MAX_RESTARTS, type ItemType, type RouteResult } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { newId } from './ids.js';
import { BlockIndex, requireItem } from './model.js';
import { readyStates, transitiveUnlocks } from './next-work.js';
import {
  CLAIM_REFUSED,
  claimRetry,
  ticketStartRefusal,
  type TicketStartRefusal,
} from './epic-readiness.js';
import { workflowPageDb } from './workflow/engine.js';
import { projectPauses } from './project-pause.js';
import { resolveSwitches } from './workflow-switches.js';
import { SYSTEM_ACTOR, type WritePath } from './write.js';
import { workerMachinesService, SANDBOX_WAIT, sandboxProjects } from './worker-machines.js';
import {
  cloudCapReason,
  cloudMoney,
  nextBoxReason,
  exceedsWeeklyCap,
  reservation,
  spendInsights,
  weekDispatches,
  workerCosts,
  weekStartUtc,
  type CloudMoney,
} from './worker-cost.js';
import { composeWorkerBrief } from './worker-briefs.js';
import { superviseWorkers, verifiedWorkerWorkspace } from './worker-supervision.js';
import { workerLossSql } from './dispatches.js';
import { claimedRunSql } from './requested-workers.js';
import { OWNER_STOP_WAITS, OWNER_STOPPED } from './owner-stop.js';
import { parkedLeft } from './left-boxes.js';
import {
  BOXES_OFF,
  boxProviders,
  providerFull,
  providerWait,
  type BoxProvider,
} from './provider-health.js';

export interface DispatchState {
  now: string;
  invalid_capacity?: boolean;
  host_limit: number;
  epic_limit: number;
  projects: {
    key: string;
    started_by: 'orca' | 'docket';
    total_workers: number | null;
    held: boolean;
    paused: boolean;
    role_agents: Record<string, string>;
    invalid_settings?: boolean;
    invalid_fallback?: boolean;
    fallback?: string[];
    epic_run_cap?: number;
    memory_threshold_mb: number | null;
  }[];
  epics: { id: string; project: string; rank: number | null; held: boolean; paused: boolean }[];
  tickets: {
    id: string;
    project: string;
    epic: string | null;
    title: string;
    role: string;
    priority: number;
    unlocks: number;
    created_at: string;
    parts: string[];
    machine_ids?: string[];
    blocked_reason?: string;
    /** DKT-791: claim_lead's workflow gate refuses it now; the wait says why and who acts. */
    unclaimable?: string;
    /** DKT-687: its newest worker was stopped by the owner; only the owner's Start lifts it. */
    stopped?: boolean;
    /** DKT-530: the ticket's last box start failed. */
    box_retry?: BoxRetry;
  }[];
  active: {
    item_id: string;
    project: string;
    epic: string | null;
    role: string;
    state: string;
    machine_id: string | null;
    parts: string[];
    requested_by?: string;
    cap_wait?: boolean;
    dispatch_id?: string;
    box_failures?: number;
    failed_machine_id?: string | null;
    /** DKT-686: where the worker was lost that this requested one replaces. */
    lost_on?: { machine_id: string; unreachable: boolean } | null;
    /** DKT-789: its box is another Docket instance's (a restored row): it holds no machine slot. */
    other_box?: boolean;
  }[];
  machines: {
    id: string;
    name: string;
    project: string | null;
    kind: 'local' | 'ssh' | 'box';
    sort: number;
    slots: number | null;
    state: string;
    free_memory_mb: number | null;
    invalid_facts?: boolean;
    sandboxProjects?: Set<string> | undefined;
    /** DKT-530: a box machine's provider; machines of one provider share the record. */
    provider?: BoxProvider;
  }[];
  facts: {
    kind: 'github' | 'agent_limit';
    key: string;
    remaining?: number;
    reset_at: string | null;
  }[];
  cloud?: CloudMoney;
}

type BoxRetry = { failures: number; machine_id: string | null; reason: string | null };

export interface DispatchPlan {
  starts: {
    item_id: string;
    project: string;
    epic: string | null;
    role: string;
    machine_id: string;
    agent: string;
    reason: string;
  }[];
  waits: { item_id: string; project: string; epic: string | null; role: string; reason: string }[];
  /** DKT-530: queued dispatches that go to another machine. */
  moves: { dispatch_id: string; item_id: string; project: string; machine_id: string }[];
}

const openKey = (id: string, role: string) => `${id}\0${role}`;
const inUse = (map: Map<string, number>, key: string | null) => (key ? (map.get(key) ?? 0) : 0);
const add = (map: Map<string, number>, key: string | null, by = 1) => {
  if (key) map.set(key, inUse(map, key) + by);
};
const validLimit = (fact: DispatchState['facts'][number], now: string) =>
  !fact.reset_at || fact.reset_at > now;
const resetWords = (value: string | null) =>
  value ? ` until ${new Date(value).toISOString().slice(11, 16)} UTC` : '';
/** DKT-447: when the first of these agents is free again; null if any limit has no time. */
function earliestLimit(
  facts: Map<string, DispatchState['facts'][number]>,
  agents: string[],
): string | null {
  const resets = agents.map((agent) => facts.get(`agent_limit\0${agent}`)?.reset_at ?? null);
  if (!resets.length || resets.some((reset) => reset === null)) return null;
  return (resets as string[]).sort()[0]!;
}

function jsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Every candidate receives one start or one reason, in stable dispatch order. DKT-738: an owner's
 * Start lifts the owner's stop and, with `overCap`, the worker total, the epic run cap and slots
 * that follow the total; every other limit applies as for Docket's own start.
 */
export function planDispatch(state: DispatchState, owner?: { overCap: boolean }): DispatchPlan {
  const pastCaps = !!owner?.overCap;
  const cloud = state.cloud;
  const providerSpend = new Map(cloud?.providers.map((row) => [row.provider, row.spent]) ?? []);
  const projects = new Map(state.projects.map((p) => [p.key, p]));
  const epics = new Map(state.epics.map((e) => [e.id, e]));
  const machines = [...state.machines].sort(
    (a, b) =>
      a.sort - b.sort ||
      (a.kind === 'local' ? -1 : b.kind === 'local' ? 1 : 0) ||
      a.id.localeCompare(b.id),
  );
  const facts = new Map(
    state.facts.filter((f) => validLimit(f, state.now)).map((f) => [`${f.kind}\0${f.key}`, f]),
  );
  const github = state.facts.find(
    (f) =>
      f.kind === 'github' &&
      validLimit(f, state.now) &&
      typeof f.remaining === 'number' &&
      f.remaining < 500,
  );
  const projectUse = new Map<string, number>();
  const epicUse = new Map<string, number>();
  const machineUse = new Map<string, number>();
  const occupied = new Map<string, string>();
  const open = new Set<string>();
  const parked = new Set<string>();
  const providerOf = new Map(machines.map((m) => [m.id, m.provider]));
  const providerQueue = new Map<string, number>();
  /** Queued dispatches on a resting provider: they hold a machine slot only against each other. */
  const restingUse = new Map<string, number>();
  const rests = (box: BoxProvider | undefined) => !!box && box.state !== 'working';
  /** Each provider whose trial is taken in this plan, with the dispatch or ticket that took it. */
  const trials = new Map<string, object>();
  const mayTry = (row: DispatchState['active'][number], box: BoxProvider) =>
    box.trial &&
    !projects.get(row.project)?.held &&
    !projects.get(row.project)?.paused &&
    !epics.get(row.epic ?? '')?.held;
  const queued: DispatchState['active'] = [];
  const occupy = (machineId: string | null, by: 1 | -1) => {
    const box = providerOf.get(machineId ?? '');
    if (rests(box)) return add(restingUse, machineId, by);
    add(machineUse, machineId, by);
    add(providerQueue, box?.provider ?? null, by);
  };
  const spend = (machineId: string | null, boxes: 1 | -1, project: string) => {
    const box = cloud?.machines.find((row) => row.id === machineId);
    if (box) add(providerSpend, box.provider, boxes * (reservation(box, project) ?? 0));
  };
  const capWait = (machineId: string, project: string) => {
    const box = cloud?.machines.find((row) => row.id === machineId);
    return cloud && box
      ? nextBoxReason(cloud, machineId, providerSpend.get(box.provider), project)
      : null;
  };
  /** Only boxes could take it, and they are off. */
  const onlyOff = (project: string, allowed?: string[]) => {
    const able = machines.filter(
      (m) =>
        (!m.project || m.project === project) &&
        (!allowed || allowed.includes(m.id)) &&
        m.state !== 'not_working' &&
        !m.invalid_facts,
    );
    return able.length > 0 && able.every((m) => m.provider?.off);
  };
  let hostUse = 0;
  for (const row of state.active) {
    if (row.state === 'queued' && projects.get(row.project)?.started_by === 'orca') continue;
    const key = openKey(row.item_id, row.role);
    open.add(key);
    if (row.state === 'parked') {
      parked.add(key);
      continue;
    }
    if (row.state === 'queued' && onlyOff(row.project)) {
      // It can't start, so nothing waits behind it: no limit, no hour under the cap, no files.
      if (!row.cap_wait) spend(row.machine_id, -1, row.project);
      continue;
    }
    if (row.role !== 'producer') {
      hostUse++;
      add(projectUse, row.project);
      add(epicUse, row.epic);
      if (row.state !== 'queued') {
        if (!row.other_box) add(machineUse, row.machine_id);
      } else {
        // Placed anew below, so it gives back the amount that the snapshot reserved for it.
        queued.push(row);
        if (!row.cap_wait) spend(row.machine_id, -1, row.project);
      }
    }
    for (const part of row.role === 'implementer' ? row.parts : []) {
      const key = `${row.project}\0${part}`;
      if (!occupied.has(key)) occupied.set(key, row.item_id);
    }
  }
  const choose = (
    p: DispatchState['projects'][number],
    allowed: string[] | undefined,
    skip: string | null | (string | null)[],
    /** Wait for this resting provider instead: choose among its machines. */
    waitsFor: string | null = null,
  ) => {
    let memory: string | null = null;
    let capReason: string | null = null;
    let resting: string | null = null;
    let missingSandbox = false;
    let invalid = false;
    for (const m of machines) {
      if (
        (m.project && m.project !== p.key) ||
        (allowed && !allowed.includes(m.id)) ||
        [skip].flat().includes(m.id) ||
        m.state === 'not_working'
      )
        continue;
      if (m.sandboxProjects && !m.sandboxProjects.has(p.key)) {
        missingSandbox = true;
        continue;
      }
      if (m.invalid_facts) {
        invalid = true;
        continue;
      }
      if (m.provider?.off) continue;
      const wait = m.provider ? providerWait(m.provider) : null;
      if (waitsFor) {
        if (m.provider?.provider !== waitsFor) continue;
      } else if (m.provider && wait && (!m.provider.trial || trials.has(m.provider.provider))) {
        resting ??= wait;
        continue;
      }
      const used = inUse(machineUse, m.id) + (waitsFor ? inUse(restingUse, m.id) : 0);
      const slots = m.slots ?? (pastCaps ? Infinity : (p.total_workers ?? state.host_limit));
      if (used >= slots) continue;
      if (
        m.provider?.slots &&
        m.provider.used + inUse(providerQueue, m.provider.provider) >= m.provider.slots
      )
        continue;
      // DKT-757: only a machine known to be low is held; unknown memory never holds a start.
      if (
        p.memory_threshold_mb !== null &&
        m.free_memory_mb !== null &&
        m.free_memory_mb < p.memory_threshold_mb
      ) {
        memory ??= `Waits for free memory on ${m.name}`;
        continue;
      }
      const cap = capWait(m.id, p.key);
      if (cap) {
        capReason ??= cap;
        continue;
      }
      return { machine: m, reason: '' };
    }
    return {
      machine: null,
      reason:
        (missingSandbox ? SANDBOX_WAIT : null) ??
        capReason ??
        memory ??
        resting ??
        (invalid
          ? 'Machine facts need repair'
          : onlyOff(p.key, allowed)
            ? BOXES_OFF
            : 'Waiting for a free slot'),
    };
  };
  const take = (m: DispatchState['machines'][number], project: string, by: 1 | -1 = 1) => {
    occupy(m.id, by);
    spend(m.id, by, project);
  };
  const at = new Map(queued.map((row) => [row, machines.find((m) => m.id === row.machine_id)]));
  const holding = new Set<DispatchState['active'][number]>();
  const hold = (row: DispatchState['active'][number]) => {
    const m = at.get(row);
    // Without room under the cap it can't start, so it holds nothing.
    if (
      !m ||
      (m.sandboxProjects && !m.sandboxProjects.has(row.project)) ||
      capWait(m.id, row.project)
    )
      return;
    take(m, row.project);
    holding.add(row);
    // The trial goes to a queued dispatch first, unless something else holds it.
    if (m.provider && mayTry(row, m.provider) && !trials.has(m.provider.provider))
      trials.set(m.provider.provider, row);
  };
  queued.forEach(hold);
  // Every pass places each queued dispatch on the facts of now, so none is left behind on a machine
  // that filled up. It gives back only its own holds: nobody loses a slot without another one.
  for (let round = 0, moved = true; moved && round <= queued.length; round++) {
    moved = false;
    for (const row of queued) {
      const p = projects.get(row.project);
      if (!p || !row.dispatch_id) continue;
      const own = at.get(row);
      if (own && holding.delete(row)) take(own, row.project, -1);
      if (own?.provider && trials.get(own.provider.provider) === row)
        trials.delete(own.provider.provider);
      const gone = row.lost_on?.unreachable ? row.lost_on.machine_id : null;
      // The second try prefers another machine; after that the normal order, the failed one included.
      const place = (waitsFor: string | null) =>
        (row.box_failures === 1 && row.failed_machine_id
          ? choose(p, undefined, [row.failed_machine_id, gone], waitsFor).machine
          : null) ??
        // DKT-686: a requested worker starts again where it was, unless that machine was gone.
        (row.lost_on
          ? row.lost_on.unreachable
            ? choose(p, undefined, gone, waitsFor).machine
            : choose(p, [row.lost_on.machine_id], null, waitsFor).machine
          : null) ??
        choose(p, undefined, null, waitsFor).machine;
      // It moves within its provider while that rests: the runner asks before the next pass.
      const machine =
        place(null) ?? (rests(own?.provider) ? place(own!.provider!.provider) : null) ?? own;
      moved ||= machine !== own;
      at.set(row, machine);
      hold(row);
    }
  }
  const moves = queued.flatMap((row) => {
    const machine = at.get(row);
    return machine && machine.id !== row.machine_id
      ? [
          {
            dispatch_id: row.dispatch_id!,
            item_id: row.item_id,
            project: row.project,
            machine_id: machine.id,
          },
        ]
      : [];
  });
  const ordered = [...state.tickets].sort(
    (a, b) =>
      (epics.get(a.epic ?? '')?.rank ?? Number.MAX_SAFE_INTEGER) -
        (epics.get(b.epic ?? '')?.rank ?? Number.MAX_SAFE_INTEGER) ||
      a.priority - b.priority ||
      b.unlocks - a.unlocks ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );
  const starts: DispatchPlan['starts'] = [];
  const waits: DispatchPlan['waits'] = [];
  for (const t of ordered) {
    const key = openKey(t.id, t.role);
    if (open.has(key)) {
      if (parked.has(key))
        waits.push({
          item_id: t.id,
          project: t.project,
          epic: t.epic,
          role: t.role,
          reason: 'Worker parked',
        });
      continue;
    }
    const p = projects.get(t.project);
    const e = epics.get(t.epic ?? '');
    let reason: string | null = null;
    if (!p || p.started_by === 'orca') reason = 'Orca starts workers for this project';
    else if (p.invalid_settings) reason = 'Worker settings need repair';
    else if (p.invalid_fallback) reason = 'Agent fallback settings need repair';
    else if (p.paused) reason = 'Project paused';
    else if (p.held) reason = 'Project held';
    else if (e?.paused && t.role === 'implementer') reason = 'Epic paused';
    else if (e?.held) reason = 'Epic held';
    else if (t.unclaimable) reason = t.unclaimable;
    else if (t.stopped && !owner) reason = OWNER_STOPPED;
    else if (t.blocked_reason) reason = t.blocked_reason;
    else if (state.invalid_capacity) reason = 'Capacity facts need repair';
    else if (github) reason = `Starts wait for GitHub's limit${resetWords(github.reset_at)}`;
    const conflict =
      reason || t.role !== 'implementer'
        ? null
        : t.parts.map((part) => occupied.get(`${t.project}\0${part}`)).find(Boolean);
    if (!reason && conflict) reason = `Waits for ${conflict} (same files)`;
    if (
      !reason &&
      p &&
      !pastCaps &&
      (p.total_workers === null
        ? hostUse >= state.host_limit
        : inUse(projectUse, p.key) >= p.total_workers)
    )
      reason = 'Waiting for a free slot';
    if (
      !reason &&
      !pastCaps &&
      t.epic &&
      inUse(epicUse, t.epic) >= (p?.epic_run_cap ?? state.epic_limit)
    )
      reason = 'Waiting for a free slot';
    const candidates = p
      ? [p.role_agents[t.role], ...(p.fallback ?? [])].filter((v): v is string => !!v)
      : [];
    const agent = candidates.find((candidate) => !facts.has(`agent_limit\0${candidate}`));
    if (!reason && !agent)
      reason = `No working agent for ${t.role}s${resetWords(earliestLimit(facts, candidates))}`;
    const retry = t.box_retry;
    let chosen: DispatchState['machines'][number] | null = null;
    if (!reason && p) {
      const skip = retry?.failures === 1 ? retry.machine_id : null;
      let found = choose(p, t.machine_ids, skip);
      if (!found.machine && skip) found = choose(p, t.machine_ids, null);
      chosen = found.machine;
      if (!chosen) reason = found.reason;
    }
    if (reason) {
      waits.push({ item_id: t.id, project: t.project, epic: t.epic, role: t.role, reason });
      continue;
    }
    starts.push({
      item_id: t.id,
      project: t.project,
      epic: t.epic,
      role: t.role,
      machine_id: chosen!.id,
      agent: agent!,
      reason:
        retry?.reason ??
        (chosen!.state === 'unknown' ? 'Runner not connected' : 'Ready, free slot'),
    });
    open.add(openKey(t.id, t.role));
    hostUse++;
    add(projectUse, t.project);
    add(epicUse, t.epic);
    take(chosen!, t.project);
    if (chosen!.provider?.trial) trials.set(chosen!.provider.provider, t);
    if (t.role === 'implementer')
      for (const part of t.parts) occupied.set(`${t.project}\0${part}`, t.id);
  }
  return { starts, waits, moves };
}

type DbTicket = {
  id: string;
  project_key: string;
  epic_id: string | null;
  title: string;
  type: string;
  priority: number;
  created_at: string;
};
type DbActive = {
  id: string;
  item_id: string;
  project_key: string;
  epic_id: string | null;
  role: string;
  state: string;
  machine_id: string | null;
  requested_by?: string;
  box_failures?: number;
  failed_machine_id?: string | null;
  lost_machine_id?: string | null;
  lost_unreachable?: number | null;
  own_box?: number;
};
type DbMachine = {
  id: string;
  name: string;
  project_key: string | null;
  kind: 'local' | 'ssh' | 'box';
  sort: number;
  slots: number | null;
  state: string;
  facts_json: string;
};

type LostDispatch = {
  id: string;
  item_id: string;
  role: string;
  run_id: string | null;
  restarts: number;
  workspace: string | null;
  label: string | null;
  state: string;
  end_outcome: string | null;
  end_reason: string | null;
  reason: string;
  was_loss: number;
  box_failures: number;
  failed_machine_id: string | null;
  stopped_by_owner_at: string | null;
  dispatch_end_reason: string | null;
};
type RetryHistory = {
  box: BoxRetry | null;
  lineage: LostDispatch | null;
  failed_starts: number;
  /** DKT-687: its newest worker was stopped by the owner. */
  stopped: boolean;
  latest_id: string;
  latest_reason: string;
};
export const FAILED_START_WAIT = 'Three tries failed; waits for its producer';
const STALE_QUEUE_REASON = 'Ticket no longer Ready to start';
const runDispatchSql = (run: string) =>
  `CASE WHEN json_valid(${run}.orchestrator) THEN json_extract(${run}.orchestrator,'$.dispatch_id') END`;
/**
 * A lost worker whose ticket is In progress or Review, so the planner won't restart it.
 * DKT-530: a claimed run counts as its dispatch's own before it is bound, and a later
 * dispatch that ended as stale, failed or never got a run hides no loss; neither does
 * the ended lead of one that failed between its claim and its binding. DKT-711 reads it too.
 */
export const NON_READY_LOSS_SQL = `WITH tried AS MATERIALIZED (
  SELECT d.rowid AS dispatch_rowid,d.run_id IS NULL AS unbound,d.id,d.item_id,d.project_key,d.state,d.reason,d.end_outcome,d.lead_released_at,
    d.created_at,coalesce(d.run_id,(
      SELECT own.id FROM runs own INDEXED BY runs_item
      WHERE own.item_id=d.item_id AND own.is_lead=1 AND ${runDispatchSql('own')}=d.id
      ORDER BY own.created_at DESC LIMIT 1)) AS run_id
  FROM worker_settings s CROSS JOIN dispatches d INDEXED BY dispatches_project_state
  JOIN items i ON i.id=d.item_id
  WHERE s.started_by='docket' AND d.project_key=s.project_key
    AND d.requested_by='docket' AND d.role='implementer'
    AND i.status IN ('progress','review') AND i.archived_at IS NULL
), judged AS MATERIALIZED (
  SELECT t.*,r.workspace,${workerLossSql('t', 'r')} AS was_loss
  FROM tried t LEFT JOIN runs r ON r.id=t.run_id
), latest AS MATERIALIZED (
  SELECT item_id,MAX(dispatch_rowid) AS dispatch_rowid FROM judged
  WHERE was_loss OR state<>'ended'
    OR NOT (run_id IS NULL OR reason='${STALE_QUEUE_REASON}' OR coalesce(end_outcome,'')='failed')
  GROUP BY item_id
)
SELECT d.id,d.item_id,d.project_key,d.run_id,d.workspace
FROM latest JOIN judged d ON d.dispatch_rowid=latest.dispatch_rowid
WHERE d.was_loss
  AND NOT EXISTS (
    SELECT 1 FROM runs other INDEXED BY runs_item
    WHERE other.item_id=d.item_id AND other.is_lead=1 AND other.id IS NOT d.run_id
      AND ${runDispatchSql('other')} IS NOT d.id
      AND (other.state IN ('open','needs_input','parked') OR (
        other.created_at>d.created_at AND NOT EXISTS (
          SELECT 1 FROM judged f
          WHERE f.run_id=other.id AND f.unbound AND f.state='ended' AND f.end_outcome='failed')))
  )`;
/** Reconsider older losses after a restart, but wake only for a current unheld ticket. */
export const NON_READY_LOSS_WAKE_SQL = `${NON_READY_LOSS_SQL}
  AND NOT EXISTS (
    SELECT 1 FROM events e INDEXED BY events_item_type_seq
    WHERE e.item_id=d.item_id AND e.type='run.wait_flagged'
      AND json_extract(e.data,'$.kind')='worker_lost_not_ready'
      AND json_extract(e.data,'$.dispatch_id')=d.id
  )`;
export const lostKey = (itemId: string, role: string) => `${itemId}\0${role}`;
export function lostDispatches(db: Db): Map<string, RetryHistory> {
  const rows = db.sqlite
    .prepare(
      `WITH candidate_items AS MATERIALIZED (
         SELECT DISTINCT d.item_id
         FROM dispatches d JOIN items i ON i.id=d.item_id
         WHERE d.requested_by='docket' AND d.state IN ('ended','lost')
           AND i.status='ready' AND i.type!='Epic' AND i.archived_at IS NULL
       ), ready_items AS MATERIALIZED (
         SELECT c.item_id AS id,
           (SELECT MAX(e.at) FROM events e WHERE e.item_id=c.item_id AND e.type='item.status_changed'
             AND json_extract(e.data,'$.status.old') IN ('planning','inbox')
             AND json_extract(e.data,'$.status.new')='ready') AS reset_at,
           (SELECT MAX(rm.created_at) FROM runs rm WHERE rm.item_id=c.item_id AND rm.is_lead=1
             AND rm.id NOT IN (
               SELECT run_id FROM dispatches WHERE requested_by='docket' AND run_id IS NOT NULL)
             AND NOT EXISTS (
               SELECT 1 FROM dispatches made
               WHERE made.requested_by='docket' AND made.id=${runDispatchSql('rm')}
             )) AS manual_at
         FROM candidate_items c
       )
       SELECT d.id,d.item_id,d.role,d.run_id,d.restarts,r.workspace,r.label,
              d.state,d.end_outcome,r.end_reason,d.reason,
              d.box_failures,d.failed_machine_id,d.end_reason AS dispatch_end_reason,
              d.stopped_by_owner_at,
              CASE WHEN d.run_id IS NOT NULL AND ${workerLossSql('d', 'r')} THEN 1 ELSE 0 END AS was_loss
       FROM ready_items i JOIN dispatches d ON d.item_id=i.id
       LEFT JOIN runs r ON r.id = d.run_id
       WHERE d.requested_by='docket' AND d.state IN ('ended','lost')
         AND (i.reset_at IS NULL OR d.created_at > i.reset_at)
         AND (i.manual_at IS NULL OR d.created_at > i.manual_at)
       ORDER BY d.item_id,d.role,d.rowid DESC`,
    )
    .all() as LostDispatch[];
  const latest = new Map<string, RetryHistory>();
  for (let at = 0; at < rows.length;) {
    const first = rows[at]!;
    const key = lostKey(first.item_id, first.role);
    let lineage: LostDispatch | null = null;
    let failed_starts = 0;
    let consecutive = true;
    let closed = false;
    let newestRelevant: LostDispatch | null = null;
    for (; at < rows.length && lostKey(rows[at]!.item_id, rows[at]!.role) === key; at++) {
      const row = rows[at]!;
      if (closed) continue;
      if (row.was_loss) {
        newestRelevant ??= row;
        lineage ??= row;
        consecutive = false;
        continue;
      }
      if (
        (row.state === 'ended' && row.end_outcome === 'failed') ||
        (row.state === 'lost' && row.run_id === null)
      ) {
        newestRelevant ??= row;
        if (consecutive) failed_starts++;
        continue;
      }
      if (row.reason === STALE_QUEUE_REASON || row.run_id === null || row.end_reason === 'released')
        continue;
      // Completed work closes older history, retaining newer failures and losses.
      closed = true;
    }
    const box = first.box_failures
      ? {
          failures: first.box_failures,
          machine_id: first.failed_machine_id,
          reason: first.end_outcome === 'failed' ? first.dispatch_end_reason : null,
        }
      : null;
    const stopped = !!first.stopped_by_owner_at;
    if (lineage || failed_starts || box || stopped)
      latest.set(key, {
        lineage,
        failed_starts,
        stopped,
        latest_id: (newestRelevant ?? first).id,
        latest_reason: (newestRelevant ?? first).reason,
        box,
      });
  }
  return latest;
}
const savedWorkspace = (row: LostDispatch) => verifiedWorkerWorkspace(row.workspace);

/** DKT-791: a ticket state that holds a start, in plain words; any other as the ticket page shows it. */
const HELD_AT: Partial<Record<string, string>> = {
  triage: 'added mid-flight, waiting for triage',
  scope_check: 'added mid-flight, waiting for its scope check',
  readiness_check: 'added mid-flight, waiting for its readiness check',
  owner_scope_decision: "added mid-flight, waiting for the owner's scope decision",
  drafting: 'still being written up',
  shaped: "waiting for its epic's Ready move",
};
const ACTOR: Record<string, string> = {
  owner: 'Owner',
  producer: 'Producer',
  planner: 'Planner',
  verifier: 'Verifier',
  implementer: 'Implementer',
  coordinator: 'Coordinator',
  promote_runner: 'Promotion runner',
};
/** A next step that already starts with who acts. */
const NAMED = new RegExp(`^(?:${Object.values(ACTOR).join('|')}): `);
/** DKT-791: the wait for a ticket claim_lead refuses, from the refusal itself: where, then who does what. */
export function unclaimableWait(refusal: TicketStartRefusal): string {
  const { substatus, next_owner } = refusal.state;
  const next = refusal.next_action ?? 'Open the ticket to see what it waits for';
  const who = next_owner && !NAMED.test(next) ? `${ACTOR[next_owner] ?? next_owner}: ` : '';
  return `Can't start yet: ${HELD_AT[substatus] ?? substatus}. ${who}${next}`.replace(/\.?$/, '.');
}
/** DKT-791: claim_lead's own workflow gate, as a wait; null when the claim would pass it. */
function startGate(db: Db, config: Config, now: string) {
  const page = workflowPageDb(db);
  return (ticket: { id: string; epic_id: string | null; type: ItemType }) => {
    const refusal = ticketStartRefusal(page, ticket, config, now);
    return refusal && unclaimableWait(refusal);
  };
}

// The cap and reserved spend are global. Only the projects we report are scoped.
function providerBudgets(state: DispatchState, project?: string) {
  const cloud = state.cloud;
  if (!cloud) return [];
  const machines = new Map(state.machines.map((m) => [m.id, m]));
  const keys = state.projects
    .map((p) => p.key)
    .filter((key) => !project || key === project)
    .sort();
  return cloud.providers.map(({ provider, cap, spent }) => {
    const candidates = cloud.machines.filter((m) => m.provider === provider);
    const blocked =
      cap === null
        ? []
        : keys.filter((key) => {
            let priced = false;
            for (const candidate of candidates) {
              const m = machines.get(candidate.id);
              if (
                !m ||
                (m.project && m.project !== key) ||
                m.state === 'not_working' ||
                m.invalid_facts ||
                m.provider?.off ||
                (m.sandboxProjects && !m.sandboxProjects.has(key))
              )
                continue;
              const price = reservation(candidate, key);
              if (price === null) continue;
              if (!exceedsWeeklyCap(spent, price, cap)) return false;
              priced = true;
            }
            return priced;
          });
    return { provider, weekly_cap_usd: cap, budget_wait_projects: blocked };
  });
}

/** One bounded snapshot; no event-history scan. Ready eligibility reuses Work's rule. */
export function dispatchState(db: Db, config: Config, now: string): DispatchState {
  const sql = db.sqlite;
  const paused = projectPauses(db);
  const settings = sql.prepare('SELECT * FROM worker_settings').all() as {
    project_key: string;
    started_by: 'orca' | 'docket';
    total_workers: number | null;
    held: number;
    role_agents_json: string;
    remote_sign_in_json: string;
    memory_threshold_mb: number | null;
  }[];
  const chats = new Map(
    (
      sql.prepare('SELECT project_key, fallback_json FROM chat_settings').all() as {
        project_key: string;
        fallback_json: string;
      }[]
    ).map((r) => {
      let fallback: unknown;
      try {
        fallback = JSON.parse(r.fallback_json);
      } catch {
        fallback = null;
      }
      return [
        r.project_key,
        Array.isArray(fallback) && fallback.every((v) => typeof v === 'string') ? fallback : null,
      ] as const;
    }),
  );
  const projects = settings.flatMap((r) => {
    const agents = jsonObject(r.role_agents_json);
    const valid =
      !!agents &&
      Object.values(agents).every((v) => typeof v === 'string') &&
      !!jsonObject(r.remote_sign_in_json);
    return [
      {
        key: r.project_key,
        started_by: r.started_by,
        total_workers: r.total_workers,
        held: !!r.held,
        paused: paused.has(r.project_key),
        role_agents: valid ? (agents as Record<string, string>) : {},
        invalid_settings: !valid,
        invalid_fallback: chats.get(r.project_key) === null,
        fallback: chats.get(r.project_key) ?? [],
        epic_run_cap: resolveSwitches(db, r.project_key, { epicRunCap: config.epicRunCap })
          .epic_run_cap.value,
        memory_threshold_mb: r.memory_threshold_mb,
      },
    ];
  });
  const epics = (
    sql
      .prepare(
        `SELECT i.id, i.project_key, i.status, h.held, e.rank FROM items i LEFT JOIN worker_epic_holds h ON h.item_id = i.id LEFT JOIN roadmap_entries e ON e.epic_id = i.id WHERE i.type = 'Epic' AND i.archived_at IS NULL`,
      )
      .all() as {
      id: string;
      project_key: string;
      status: string;
      held: number | null;
      rank: number | null;
    }[]
  ).map((r) => ({
    id: r.id,
    project: r.project_key,
    rank: r.rank,
    held: !!r.held,
    paused: !['ready', 'progress', 'review'].includes(r.status),
  }));
  const raw = sql
    .prepare(
      `SELECT id, project_key, epic_id, title, type, priority, created_at FROM items WHERE status = 'ready' AND type != 'Epic' AND archived_at IS NULL`,
    )
    .all() as DbTicket[];
  const index = new BlockIndex(db);
  const ready = readyStates(
    db,
    index,
    raw.map((r) => r.id),
    { ignorePause: true },
  );
  const eligible = raw.filter((r) => ready.get(r.id)?.startable);
  const gate = startGate(db, config, now);
  const lost = lostDispatches(db);
  const active = sql
    .prepare(
      `SELECT d.id,d.item_id, d.project_key, CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END AS epic_id, d.role, d.state, d.machine_id, d.requested_by, d.box_failures, d.failed_machine_id, lost.machine_id AS lost_machine_id, lost.process_state = 'unreachable' AS lost_unreachable,
         docket_own_box(d.box_name, d.id) AS own_box
       FROM dispatches d JOIN items i ON i.id = d.item_id
       LEFT JOIN dispatches lost ON d.state = 'queued' AND d.requested_by = 'producer' AND d.restarts > 0
         AND lost.id = (SELECT p.id FROM dispatches p WHERE p.project_key = d.project_key AND p.state = 'lost'
           AND p.item_id = d.item_id AND p.role = d.role AND p.restarts = d.restarts - 1
           ORDER BY p.ended_at DESC, p.id DESC LIMIT 1)
       WHERE d.state NOT IN ('ended','lost') ORDER BY d.created_at, d.id`,
    )
    .all() as DbActive[];
  const openRuns = sql
    .prepare(
      `SELECT r.item_id, i.project_key, i.epic_id FROM runs r JOIN items i ON i.id = r.item_id WHERE r.is_lead = 1 AND r.state IN ('open','needs_input') AND i.type != 'Epic' AND i.status NOT IN ('done','canceled')`,
    )
    .all() as { item_id: string; project_key: string; epic_id: string | null }[];
  const activeItems = new Set(active.filter((r) => r.role === 'implementer').map((r) => r.item_id));
  for (const r of openRuns)
    if (!activeItems.has(r.item_id))
      active.push({ ...r, id: '', role: 'implementer', state: 'working', machine_id: null });
  const parts = new Map<string, string[]>();
  for (const row of sql.prepare('SELECT item_id, part_key FROM item_shared_changes').all() as {
    item_id: string;
    part_key: string;
  }[]) {
    const list = parts.get(row.item_id) ?? [];
    list.push(row.part_key);
    parts.set(row.item_id, list);
  }
  const providers = boxProviders(db, now);
  const configured = sandboxProjects({ db });
  const machines = (
    sql
      .prepare(
        'SELECT id, name, project_key, kind, sort, slots, state, facts_json FROM worker_machines',
      )
      .all() as DbMachine[]
  ).map((r) => {
    const facts = jsonObject(r.facts_json);
    return {
      id: r.id,
      name: r.name,
      project: r.project_key,
      kind: r.kind,
      sort: r.sort,
      slots: r.slots,
      state: r.state,
      free_memory_mb: typeof facts?.free_memory_mb === 'number' ? facts.free_memory_mb : null,
      invalid_facts: !facts,
      sandboxProjects: configured.get(r.id),
      provider: providers.get(r.id),
    };
  });
  let invalid_capacity = false;
  const capacity = (
    sql.prepare('SELECT kind, key, value_json, reset_at FROM capacity_facts').all() as {
      kind: 'github' | 'agent_limit';
      key: string;
      value_json: string;
      reset_at: string | null;
    }[]
  ).flatMap((r) => {
    const value = jsonObject(r.value_json);
    if (!value) {
      invalid_capacity = true;
      return [];
    }
    return [
      {
        kind: r.kind,
        key: r.key,
        remaining: typeof value.remaining === 'number' ? value.remaining : undefined,
        reset_at: r.reset_at,
      },
    ];
  });
  const cloud = cloudMoney(db, now);
  return {
    now,
    invalid_capacity,
    host_limit: config.runAdmission,
    epic_limit: config.epicRunCap,
    projects,
    epics,
    tickets: eligible.map((r) => ({
      id: r.id,
      project: r.project_key,
      epic: r.epic_id,
      title: r.title,
      role: 'implementer',
      priority: r.priority,
      unlocks: transitiveUnlocks(index, r.id, (id) => index.type(id) !== 'Epic'),
      created_at: r.created_at,
      parts: parts.get(r.id) ?? [],
      unclaimable: gate({ id: r.id, epic_id: r.epic_id, type: r.type as ItemType }) ?? undefined,
      blocked_reason: (() => {
        const history = lost.get(lostKey(r.id, 'implementer'));
        if (!history) return undefined;
        if (history.failed_starts >= 3) return FAILED_START_WAIT;
        const prior = history.lineage;
        if (!prior) return undefined;
        if (prior.restarts >= MAX_RESTARTS) return 'Restarted twice; waits for its producer';
        if (!savedWorkspace(prior)) return 'Producer review: lost worker has no verified workspace';
        return undefined;
      })(),
      stopped: lost.get(lostKey(r.id, 'implementer'))?.stopped,
      box_retry: lost.get(lostKey(r.id, 'implementer'))?.box ?? undefined,
    })),
    active: active.map((r) => ({
      item_id: r.item_id,
      project: r.project_key,
      epic: r.epic_id,
      role: r.role,
      state: r.state,
      machine_id: r.machine_id,
      parts: r.role === 'implementer' ? (parts.get(r.item_id) ?? []) : [],
      requested_by: r.requested_by,
      dispatch_id: r.id,
      box_failures: r.box_failures,
      failed_machine_id: r.failed_machine_id,
      lost_on: r.lost_machine_id
        ? { machine_id: r.lost_machine_id, unreachable: !!r.lost_unreachable }
        : null,
      ...(r.own_box === 0 ? { other_box: true } : {}),
      cap_wait:
        r.state === 'queued' && r.machine_id !== null
          ? !!cloudCapReason(db, now, r.machine_id, r.id, cloud)
          : false,
    })),
    machines,
    facts: capacity,
    cloud,
  };
}

type PassWrite = Parameters<WritePath['run']>[1] extends (ctx: infer C) => unknown ? C : never;
/** Called inside the pass transaction, once for the entire shared host. */
export function ensureThisPc(w: PassWrite): void {
  const existing = w.db.sqlite
    .prepare("SELECT id FROM worker_machines WHERE kind = 'local' AND project_key IS NULL LIMIT 1")
    .get();
  if (existing) return;
  const id = newId('wm');
  w.insert('worker_machines', {
    id,
    project_key: null,
    name: 'This PC',
    kind: 'local',
    config_json: '{}',
    slots: null,
    sort: 0,
    hourly_price_usd: null,
    weekly_cap_usd: null,
    state: 'unknown',
    facts_json: '{}',
    last_seen: null,
    version: 1,
  });
  w.event({
    type: 'worker.updated',
    summary: 'Docket added This PC',
    objects: [{ kind: 'worker_machine', id }],
    data: { machine: { id, version: 1 } },
  });
}

/** A dispatch's brief, stored as a document version that the runner reads back. */
export function storeBrief(
  w: PassWrite,
  config: Config,
  dispatchId: string,
  itemId: string,
  project: string,
  content: string,
  what: string,
): string {
  const documentId = newId('doc');
  const versionId = newId('dv');
  const name = `brief-dispatch-${dispatchId}.md`;
  const path = `${project}/${documentId}/v1/${name}`;
  const bytes = Buffer.from(content, 'utf8');
  const full = join(config.paths.docs, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, bytes, { flag: 'wx' });
  w.insert('documents', {
    id: documentId,
    project_key: project,
    item_id: itemId,
    name,
    kind: 'brief',
  });
  w.insert('document_versions', {
    id: versionId,
    document_id: documentId,
    version_no: 1,
    mime: 'text/markdown',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    path,
    created_by: 'Docket dispatcher',
  });
  w.event({
    type: 'document.added',
    summary: `${what} brief for ${itemId} stored`,
    item_id: itemId,
    project_key: project,
    data: { document_id: documentId, document_version_id: versionId, kind: 'brief' },
    objects: [{ kind: 'document', id: documentId }],
  });
  return versionId;
}

/** One queued worker, as the pass starts it: a takeover when a lost worker left its branch. */
export function queueWorker(
  w: PassWrite,
  config: Config,
  row: DispatchPlan['starts'][number],
  history: RetryHistory | undefined,
  summary = 'Docket queued a worker',
): string {
  const id = newId('dp');
  const prior = history?.lineage;
  const workspace = prior ? savedWorkspace(prior) : null;
  const takeover = prior && prior.run_id && workspace?.path && workspace.branch;
  let briefVersion: string | null = null;
  if (takeover) {
    const item = w.db.sqlite
      .prepare('SELECT title,type FROM items WHERE id = ?')
      .get(row.item_id) as { title: string; type: ItemType };
    const content = composeWorkerBrief({
      role: 'takeover',
      item: { id: row.item_id, title: item.title, type: item.type },
      workspace: {
        path: workspace!.path,
        branch: workspace!.branch,
        base_ref: workspace!.base_ref ?? 'origin/main',
      },
      agent_label: prior!.label ?? `${row.item_id.toLowerCase()}-implementer`,
      released_lead: prior!.run_id!,
    });
    briefVersion = storeBrief(w, config, id, row.item_id, row.project, content, 'Takeover');
  }
  w.insert('dispatches', {
    id,
    project_key: row.project,
    item_id: row.item_id,
    role: row.role,
    run_id: null,
    machine_id: row.machine_id,
    box_name: null,
    agent: row.agent,
    model: null,
    state: 'queued',
    reason: takeover ? `Takeover on ${workspace!.branch}: ${row.reason}` : row.reason,
    brief_document_version_id: briefVersion,
    requested_by: 'docket',
    restarts: prior ? prior.restarts + 1 : 0,
    box_failures: history?.box?.failures ?? 0,
    failed_machine_id: history?.box?.machine_id ?? null,
    created_at: w.now,
    ended_at: null,
    end_reason: null,
    version: 1,
  });
  w.event({
    type: 'worker.updated',
    summary,
    item_id: row.item_id,
    project_key: row.project,
    objects: [{ kind: 'dispatch', id }],
    data: { dispatch: { id, item_id: row.item_id, role: row.role, state: 'queued' } },
  });
  return id;
}

/** Serialized by SQLite's immediate write transaction; the unique open-role index is the final guard. */
export function runDispatcherPass(write: WritePath, config: Config): DispatchPlan {
  return write.run(
    { actor: SYSTEM_ACTOR, operation: 'dispatcher.pass', args: {}, idempotencyOnNoop: false },
    (w) => {
      const activeProject = w.db.sqlite
        .prepare("SELECT 1 FROM worker_settings WHERE started_by = 'docket' LIMIT 1")
        .get();
      superviseWorkers(w, config);
      const lossesOutsideReady = w.db.sqlite.prepare(NON_READY_LOSS_WAKE_SQL).all() as {
        id: string;
        item_id: string;
        project_key: string;
        run_id: string | null;
        workspace: string | null;
      }[];
      for (const row of lossesOutsideReady) {
        const branch = verifiedWorkerWorkspace(row.workspace)?.branch;
        w.event({
          type: 'run.wait_flagged',
          summary: `${row.run_id ? 'Worker lost' : 'Worker start failed before a run'} on ${row.item_id}; ${branch ? `branch ${branch}` : 'no verified branch'}. The producer must claim the ticket or start a takeover.`,
          item_id: row.item_id,
          project_key: row.project_key,
          objects: [{ kind: 'dispatch', id: row.id }],
          data: { kind: 'worker_lost_not_ready', dispatch_id: row.id },
        });
      }
      const queued = w.db.sqlite
        .prepare(
          `SELECT d.id,d.item_id,d.project_key,i.status,i.archived_at,d.run_id IS NOT NULL AS resume,
           EXISTS (SELECT 1 FROM runs r WHERE r.id=d.run_id AND r.is_lead=1
             AND r.state IN ('open','needs_input','parked')) AS live
         FROM dispatches d JOIN items i ON i.id=d.item_id
         WHERE d.state='queued' AND d.requested_by='docket' AND d.role='implementer'`,
        )
        .all() as {
        id: string;
        item_id: string;
        project_key: string;
        status: string;
        archived_at: string | null;
        resume: number;
        live: number;
      }[];
      const ready = readyStates(
        w.db,
        new BlockIndex(w.db),
        queued
          .filter((row) => !row.resume && row.status === 'ready' && !row.archived_at)
          .map((row) => row.item_id),
        { ignorePause: true },
      );
      // DKT-791: one that claim_lead's workflow gate now refuses ends too, before a worker starts.
      const gate = startGate(w.db, config, w.now);
      for (const row of queued) {
        // DKT-738: the owner's Start of a run the stop parked waits while that run can go on.
        if (row.resume && row.status === 'progress' && !row.archived_at && row.live) continue;
        if (
          !row.resume &&
          row.status === 'ready' &&
          !row.archived_at &&
          ready.get(row.item_id)?.startable &&
          !gate(requireItem(w.db, row.item_id))
        )
          continue;
        const reason = STALE_QUEUE_REASON;
        w.update('dispatches', row.id, {
          state: 'ended',
          end_outcome: 'ended',
          reason,
          end_reason: reason,
          ended_at: w.now,
        });
        w.event({
          type: 'worker.updated',
          summary: reason,
          item_id: row.item_id,
          project_key: row.project_key,
          objects: [{ kind: 'dispatch', id: row.id }],
          data: { dispatch: { id: row.id, state: 'ended', reason } },
        });
      }
      if (!activeProject) return { starts: [], waits: [], moves: [] };
      ensureThisPc(w);
      const plan = planDispatch(dispatchState(w.db, config, w.now));
      for (const move of plan.moves) {
        // The dispatch keeps its plain reason while it waits for the new machine.
        w.update('dispatches', move.dispatch_id, { machine_id: move.machine_id });
        w.event({
          type: 'worker.updated',
          summary: 'Docket moved a queued worker to the next free machine',
          item_id: move.item_id,
          project_key: move.project,
          objects: [{ kind: 'dispatch', id: move.dispatch_id }],
          data: { dispatch: { id: move.dispatch_id, machine_id: move.machine_id } },
        });
      }
      const lost = lostDispatches(w.db);
      for (const wait of plan.waits) {
        if (
          ![
            FAILED_START_WAIT,
            'Restarted twice; waits for its producer',
            'Producer review: lost worker has no verified workspace',
          ].includes(wait.reason)
        )
          continue;
        const history = lost.get(lostKey(wait.item_id, wait.role));
        if (!history || history.latest_reason === wait.reason) continue;
        w.update('dispatches', history.latest_id, { reason: wait.reason });
        w.event({
          type: 'run.wait_flagged',
          summary: `${wait.reason}. Fix the cause, then claim the ticket, or move it to Planning and back to Ready.`,
          item_id: wait.item_id,
          project_key: wait.project,
          objects: [{ kind: 'dispatch', id: history.latest_id }],
          data: {
            kind:
              wait.reason === FAILED_START_WAIT
                ? 'worker_start_exhausted'
                : wait.reason.startsWith('Restarted')
                  ? 'worker_restart_exhausted'
                  : 'worker_branch_unverified',
            dispatch_id: history.latest_id,
          },
        });
      }
      const openRole = w.db.sqlite.prepare(
        "SELECT 1 FROM dispatches WHERE item_id = ? AND role = ? AND state NOT IN ('ended','lost') LIMIT 1",
      );
      for (const row of plan.starts) {
        // Keep a stale or malformed candidate from aborting starts for the other tickets.
        if (openRole.get(row.item_id, row.role)) continue;
        queueWorker(w, config, row, lost.get(lostKey(row.item_id, row.role)));
      }
      return plan;
    },
  ).result;
}

type WorkerRow = RouteResult<'workers.list'>['groups'][number]['rows'][number];
/** Docket starts these tickets no more by itself: what happened, before the act that ends the wait. */
export const STUCK: Record<string, string> = {
  [FAILED_START_WAIT]: 'Three starts failed',
  'Restarted twice; waits for its producer': 'Restarted twice',
  'Producer review: lost worker has no verified workspace': 'The lost worker left no known branch',
};
/** Stored reasons that say only what the state says: anything else is a failure, behind Details. */
const ROUTINE = new Set([
  'Ready, free slot',
  'Runner not connected',
  'Run parked',
  'Agent started',
  'Preparing box',
  'Worker resumed activity',
  'Turn ended again without finish or park',
  'No output or Docket write for 30 minutes',
  'Wake retry pending',
  'Stopped by owner',
  'Started by the owner',
  'Started by the owner past the limits',
]);
/** A ticket's workers that may hold an undelivered message: two restarts and their failed starts. */
const RECENT_WORKERS = 6;

/** The owner view shares the planner's wait reasons and exposes hold versions for owner writes. */
const LEFT_SLOTS_SQL = `SELECT d.machine_id, d.state, d.reason,
    coalesce(r.parked_at, d.updated_at) AS since
  FROM dispatches d LEFT JOIN runs r ON r.id = d.run_id
  WHERE d.state IN ('ended','lost','parked') AND d.box_name IS NOT NULL
    AND coalesce(d.box_state,'') <> 'deleted' AND d.machine_id IS NOT NULL
    AND docket_own_box(d.box_name, d.id)`;
export function readWorkers(db: Db, config: Config, now: string, project?: string) {
  const state = dispatchState(db, config, now);
  const plan = planDispatch(state);
  const orcaProjects = new Set(
    state.projects.filter((p) => p.started_by === 'orca').map((p) => p.key),
  );
  const sql = db.sqlite;
  const week = weekDispatches(db, weekStartUtc(now));
  const costs = workerCosts(db, now, week);
  const providers = new Map(state.machines.map((m) => [m.id, m.provider]));
  const occupied = new Map<string, number>();
  // DKT-452: a parked worker has no process; only a kept box still fills its slot.
  const freed = new Set(
    week
      .filter((d) => d.state === 'parked' && (d.box_state ?? 'deleted') === 'deleted')
      .map((d) => d.id),
  );
  for (const active of state.active)
    if (
      active.machine_id &&
      !active.other_box &&
      !freed.has(active.dispatch_id ?? '') &&
      !active.cap_wait &&
      !(
        active.state === 'queued' &&
        (providers.get(active.machine_id)?.state ?? 'working') !== 'working'
      ) &&
      !(active.state === 'queued' && orcaProjects.has(active.project))
    )
      occupied.set(active.machine_id, (occupied.get(active.machine_id) ?? 0) + 1);
  // DKT-701: a box whose worker ended or was lost holds its slot until it is reported deleted, as
  // the planner counts it (BOX_PROVIDERS_SQL).
  const left = new Map<string, number>();
  // A parked worker's kept box already fills its slot above; it counts as left behind once the
  // line shows it (DKT-701), so that its provider doesn't read as still running a box.
  type LeftSlot = { machine_id: string; state: string; reason: string | null; since: string };
  for (const box of sql.prepare(LEFT_SLOTS_SQL).all() as LeftSlot[]) {
    const parked = box.state === 'parked';
    if (parked && !parkedLeft(box.reason, box.since, now)) continue;
    if (!parked) occupied.set(box.machine_id, (occupied.get(box.machine_id) ?? 0) + 1);
    left.set(box.machine_id, (left.get(box.machine_id) ?? 0) + 1);
  }
  const machines = workerMachinesService
    .machines({ db, actor: SYSTEM_ACTOR, now }, project)
    .machines.map((m) => {
      const box = providers.get(m.id);
      const cloud = state.cloud;
      const machine = cloud?.machines.find((row) => row.id === m.id);
      const prices = machine?.projects;
      const spent = cloud?.providers.find((row) => row.provider === machine?.provider)?.spent;
      const reason = (key?: string) => (cloud ? nextBoxReason(cloud, m.id, spent, key) : null);
      const keys = prices ? [...prices.keys()].filter((key) => !project || key === project) : [];
      const blocked = keys.filter((key) => reason(key)?.startsWith('Weekly')).sort();
      return {
        ...(prices ? { project_prices_usd: Object.fromEntries(prices) } : {}),
        ...m,
        used_slots: occupied.get(m.id) ?? 0,
        left_slots: left.get(m.id) ?? 0,
        ...(prices ? { budget_wait_projects: blocked } : {}),
        cap_wait: keys.length
          ? blocked.length === keys.length
            ? reason(keys[0])
            : null
          : reason(project),
        ...(box ? { health: { state: box.state, message: box.message, until: box.until } } : {}),
      };
    });
  const leadRuns = new Map(
    (
      sql
        .prepare(
          "SELECT item_id, client, state, last_signal_at FROM runs WHERE is_lead = 1 AND state IN ('open','needs_input','parked') AND item_id IN (SELECT id FROM items WHERE type = 'Epic')",
        )
        .all() as {
        item_id: string;
        client: string;
        state: string;
        last_signal_at: string;
      }[]
    ).map((r) => [r.item_id, r]),
  );
  const epicChats = new Map(
    (
      sql
        .prepare(
          `SELECT c.id, c.item_id, coalesce(c.session_agent, c.agent) AS agent, c.model, c.status,
            EXISTS (SELECT 1 FROM runs r JOIN chat_turns t ON t.chat_id = c.id AND t.mcp_session_id = r.session_id
              WHERE r.item_id = c.item_id AND r.is_lead = 1 AND r.state IN ('open','needs_input','parked')) AS leads
          FROM chats c WHERE c.scope = 'epic'`,
        )
        .all() as {
        id: string;
        item_id: string;
        agent: string | null;
        model: string | null;
        status: string;
        leads: number;
      }[]
    ).map((c) => [c.item_id, c]),
  );
  const thisPc = machines.find((m) => m.kind === 'local')?.id ?? null;
  /** Docket runs a producer on this PC when its lead run belongs to the epic's chat. */
  const producerRow = (epicId: string) => {
    const lead = leadRuns.get(epicId);
    const chat = epicChats.get(epicId);
    const inChat = !!chat?.leads;
    const busy = !inChat || ['queued', 'running', 'waiting'].includes(chat.status);
    return {
      chat_id: chat?.id ?? null,
      machine_id: inChat ? thisPc : null,
      agent: (inChat ? chat.agent : null) ?? lead?.client ?? null,
      model: inChat ? chat.model : null,
      state: !lead ? 'waiting' : lead.state === 'parked' ? 'parked' : busy ? 'working' : 'idle',
      last_write_at: lead?.last_signal_at ?? null,
    };
  };
  // DKT-452: of each ticket and role, the newest worker and the one before it, whatever their week.
  const latest = new Map<string, string[]>(week.map((d) => [openKey(d.item_id, d.role), []]));
  const ofItems = sql
    .prepare(
      'SELECT id, item_id, role FROM dispatches WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, id',
    )
    .all(JSON.stringify([...new Set(week.map((d) => d.item_id))])) as typeof week;
  for (const d of ofItems) {
    const ids = latest.get(openKey(d.item_id, d.role));
    if (ids?.push(d.id) === RECENT_WORKERS + 1) ids.shift();
  }
  const shown = [...latest.values()].flatMap((ids) =>
    ids.slice(-2).map((id) => ({ id, recent: ids })),
  );
  const dispatches = sql
    .prepare(
      `SELECT d.id, d.item_id, i.title, d.project_key, CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END AS epic_id, d.role, ${claimedRunSql('d')} AS run_id, d.machine_id, d.agent, d.model, d.state, d.reason, d.requested_by, d.end_reason, d.end_outcome, d.stopped_by_owner_at, i.status AS item_status,
        CASE WHEN d.state = 'parked' AND json_valid(r.waiting_on) AND NOT EXISTS (SELECT 1 FROM events e
          WHERE e.item_id = d.item_id AND e.type = 'run.resume_ready' AND e.at >= coalesce(r.parked_at, r.updated_at)
            AND json_extract(e.data, '$.run_id') = r.id)
          THEN (SELECT group_concat(value, ', ') FROM json_each(r.waiting_on, '$.items')) END AS parked_on,
        CASE WHEN d.state = 'stalled' THEN (
          SELECT (SELECT c.at FROM chat_wakes c WHERE c.event_cursor = e.seq) FROM events e
          WHERE e.item_id = d.item_id AND e.type = 'worker.updated'
            AND json_extract(e.data, '$.wake_reason') = 'worker_stalled'
            AND json_extract(e.data, '$.dispatch.id') = d.id ORDER BY e.seq DESC LIMIT 1) END AS producer_told_at,
        CASE WHEN EXISTS (SELECT 1 FROM events e WHERE e.item_id = d.item_id AND e.type = 'worker.updated'
            AND e.at = d.created_at AND e.actor_kind = 'owner'
            AND json_extract(e.data, '$.dispatch.id') = d.id) THEN 'owner'
          WHEN d.requested_by = 'producer' AND d.restarts = 0 THEN 'producer'
          ELSE 'docket' END AS started_by,
        o.created_at AS owner_at, o.dispatch_id AS owner_dispatch, o.state AS owner_state, m.id AS message_id, o.id AS owner_id,
        m.\`from\` AS message_from, m.state AS message_state, m.created_at AS message_at,
        CASE WHEN r.workspace IS NULL THEN 0 WHEN NOT json_valid(r.workspace) THEN 1
          WHEN json_type(r.workspace) <> 'object' THEN 1
          ELSE coalesce(json_type(r.workspace, '$.path'), 'null') NOT IN ('text', 'null') END AS workspace_unreadable,
        d.created_at, d.ended_at,
        CASE WHEN d.state = 'starting' AND d.last_output GLOB 'Building Daytona snapshot from *'
          THEN d.last_output ELSE substr(d.last_output, -200) END AS last_output,
        d.last_output_at, r.last_signal_at, d.last_write_at, d.restarts, d.box_failures
    FROM json_each(?) x CROSS JOIN dispatches d ON d.id = x.value ->> '$.id' JOIN items i ON i.id = d.item_id
    LEFT JOIN runs r ON r.id = d.run_id
    LEFT JOIN worker_messages o ON o.id = (SELECT m3.id FROM json_each(x.value, '$.recent') w
      CROSS JOIN worker_messages m3 ON m3.dispatch_id = w.value
      WHERE m3.\`from\` = 'owner' ORDER BY m3.created_at DESC, m3.id DESC LIMIT 1)
    LEFT JOIN worker_messages m ON m.id = (SELECT m2.id FROM worker_messages m2
      WHERE m2.dispatch_id = d.id ORDER BY m2.created_at DESC, m2.id DESC LIMIT 1)
    ORDER BY d.created_at, d.id`,
    )
    .all(JSON.stringify(shown)) as {
    id: string;
    item_id: string;
    title: string;
    project_key: string;
    epic_id: string | null;
    role: string;
    run_id: string | null;
    machine_id: string | null;
    agent: string | null;
    model: string | null;
    state: string;
    reason: string;
    requested_by: string;
    started_by: 'docket' | 'owner' | 'producer';
    end_reason: string | null;
    end_outcome: string | null;
    stopped_by_owner_at: string | null;
    item_status: string;
    parked_on: string | null;
    producer_told_at: string | null;
    owner_at: string;
    owner_dispatch: string | null;
    owner_state: string | null;
    owner_id: string | null;
    message_id: string | null;
    message_from: 'owner' | 'producer' | 'docket' | null;
    message_state: 'queued' | 'delivered';
    message_at: string;
    workspace_unreadable: number;
    created_at: string;
    ended_at: string | null;
    last_output: string | null;
    last_output_at: string | null;
    last_signal_at: string | null;
    last_write_at: string | null;
    restarts: number;
    box_failures: number;
  }[];
  const weekCosts = new Map<string | null, number>();
  const finishedWeekEpics = new Set<string>();
  let totalWeekCost = 0;
  for (const row of week) {
    if (project && row.project_key !== project) continue;
    if (row.epic_id && (row.state === 'ended' || row.state === 'lost'))
      finishedWeekEpics.add(row.epic_id);
    const cost = costs.get(row.id)?.week_cost_usd ?? 0;
    weekCosts.set(row.epic_id, (weekCosts.get(row.epic_id) ?? 0) + cost);
    totalWeekCost += cost;
  }
  const finishedIds = [...finishedWeekEpics];
  const epics = sql
    .prepare(
      `SELECT i.id, i.project_key, i.title, i.producer, coalesce(h.held, 0) AS held, coalesce(h.version, 1) AS hold_version
    FROM items i LEFT JOIN worker_epic_holds h ON h.item_id = i.id
    WHERE i.type = 'Epic' AND i.archived_at IS NULL
      AND (i.status NOT IN ('done','canceled')${finishedIds.length ? ` OR i.id IN (${finishedIds.map(() => '?').join(',')})` : ''})
    ORDER BY i.id`,
    )
    .all(...finishedIds) as {
    id: string;
    project_key: string;
    title: string;
    producer: string | null;
    held: number;
    hold_version: number;
  }[];
  const lastRunner = sql.prepare('SELECT max(last_seen_at) AS at FROM chat_runners').get() as {
    at: string | null;
  };
  const runnerOn = !!lastRunner.at && Date.parse(now) - Date.parse(lastRunner.at) < 90_000;
  const titles = new Map(state.tickets.map((t) => [t.id, t.title]));
  const projectOf = new Map(state.projects.map((p) => [p.key, p]));
  const heldEpics = new Set(state.epics.filter((e) => e.held).map((e) => e.id));
  type Dispatch = (typeof dispatches)[number];
  const holdOf = (d: Dispatch) =>
    projectOf.get(d.project_key)?.paused
      ? 'Project paused'
      : projectOf.get(d.project_key)?.held
        ? 'Project held'
        : heldEpics.has(d.epic_id ?? '')
          ? 'Epic held'
          : null;
  /** A reason, and the part of it that the runner wrote: the page never shows that part raw. */
  type Reason = { reason: string; failure?: string };
  const boxWaits = new Map(
    [...providers.values()].flatMap((box) => {
      const reason = box && providerWait(box);
      return reason ? [[reason, { reason, failure: box.message ?? undefined }] as const] : [];
    }),
  );
  /** A failed start or wake that the dispatch stored: the page shows it only behind Details. */
  const storedFailure = (d: Dispatch) => {
    const reason = d.reason.replace(/^Takeover on [^:]+: /, '');
    return ROUTINE.has(reason) ? undefined : reason;
  };
  const queueReason = (d: Dispatch): Reason => {
    const wait = queueWait(d);
    const failure = d.box_failures ? storedFailure(d) : undefined;
    return failure && !wait.failure ? { ...wait, failure } : wait;
  };
  /** As the planner's onlyOff: boxes that are off are all that could take this project's work. */
  const onlyOffNow = (project: string) => {
    const able = state.machines.filter(
      (m) => (!m.project || m.project === project) && m.state !== 'not_working' && !m.invalid_facts,
    );
    return able.length > 0 && able.every((m) => m.provider?.off);
  };
  /** What a queued dispatch waits for now, in the order in which the runner's queue checks. */
  const queueWait = (d: Dispatch): Reason => {
    if (orcaProjects.has(d.project_key)) return { reason: 'Orca starts workers for this project' };
    const configured = state.machines.find((m) => m.id === d.machine_id)?.sandboxProjects;
    if (configured && !configured.has(d.project_key)) return { reason: SANDBOX_WAIT };
    const box = providers.get(d.machine_id ?? '');
    const cap = d.machine_id ? cloudCapReason(db, now, d.machine_id, d.id, state.cloud) : null;
    // In the order of the runner's queue: holds, then boxes that are off, then the cap.
    // DKT-700 (G39): only when no other machine could take it; one that is only full is the reason.
    const off = box?.off && (onlyOffNow(d.project_key) ? BOXES_OFF : 'Waiting for a free slot');
    const limit = holdOf(d) ?? (off || null) ?? cap;
    if (limit) return { reason: limit };
    const wait =
      box && (providerWait(box) ?? (providerFull(box) ? 'Waiting for a free slot' : null));
    const on = state.machines.find((m) => m.id === d.machine_id)?.name ?? 'a machine';
    const waits = wait ?? (runnerOn ? `Queued for ${on}` : 'Runner not connected');
    return boxWaits.get(waits) ?? { reason: waits };
  };
  const reasonOf = (d: Dispatch): Partial<Reason> => {
    if (d.state === 'queued') return queueReason(d);
    // DKT-687: a stop is said in Docket's words, never as a failure behind Details.
    if (d.stopped_by_owner_at) return { reason: OWNER_STOPPED };
    if (d.state === 'parked')
      return { ...(d.parked_on && { reason: `On ${d.parked_on}` }), failure: storedFailure(d) };
    const reason = d.end_reason ?? d.reason;
    return ['ended', 'lost'].includes(d.state) ? { reason, failure: reason } : { reason: d.reason };
  };
  const groups = epics
    .filter((e) => !project || e.project_key === project)
    .map((e) => ({
      epic_id: e.id,
      project: e.project_key,
      title: e.title,
      producer_label: e.producer,
      held: !!e.held,
      hold_version: e.hold_version,
      week_cost_usd: weekCosts.get(e.id) ?? 0,
      rows: [
        {
          role: 'producer',
          item_id: e.id,
          title: e.title,
          ...producerRow(e.id),
          dispatch_id: null,
          run_id: null,
          reason: null,
          elapsed_ms: null,
          last_output: null,
          last_output_at: null,
          restarts: 0,
          box_hours: null,
          box_cost_usd: null,
          agent_tokens: null,
          agent_cost_usd: null,
          cost_usd: null,
        },
      ] as WorkerRow[],
    }));
  const byEpic = new Map(groups.map((g) => [g.epic_id, g]));
  const noEpic = {
    epic_id: null as string | null,
    project: project ?? 'all',
    title: 'No epic',
    producer_label: null,
    held: false,
    hold_version: 1,
    week_cost_usd: [...weekCosts].reduce(
      (sum, [epicId, cost]) => sum + (epicId === null || !byEpic.has(epicId) ? cost : 0),
      0,
    ),
    rows: [] as (typeof groups)[number]['rows'],
  };
  // DKT-447: an open worker that left an agent at its limit for another, until that limit resets.
  // Not while it is parked, or while its own agent is limited too: then nothing was switched to.
  const switched = new Map(
    (
      sql
        .prepare(
          `SELECT ws.dispatch_id AS id, d.agent, min(f.reset_at) AS until
           FROM worker_sessions ws JOIN dispatches d ON d.id = ws.dispatch_id
           JOIN capacity_facts f ON f.kind = 'agent_limit' AND f.key = ws.agent
           WHERE ws.end_reason = 'replaced' AND ws.agent <> d.agent AND f.reset_at > ?
             AND d.state NOT IN ('ended', 'lost', 'parked')
             AND NOT EXISTS (SELECT 1 FROM capacity_facts c WHERE c.kind = 'agent_limit'
               AND c.key = d.agent AND (c.reset_at IS NULL OR c.reset_at > ?))
           GROUP BY ws.dispatch_id, d.agent`,
        )
        .all(now, now) as { id: string; agent: string; until: string }[]
    ).map((r) => [r.id, { agent: r.agent, until: r.until }]),
  );
  for (const d of dispatches) {
    if (project && d.project_key !== project) continue;
    (d.epic_id ? (byEpic.get(d.epic_id)?.rows ?? noEpic.rows) : noEpic.rows).push({
      ...(switched.has(d.id) ? { switched: switched.get(d.id) } : {}),
      role: d.role,
      item_id: d.item_id,
      title: d.title,
      dispatch_id: d.id,
      run_id: d.run_id,
      machine_id: d.machine_id,
      agent: d.agent,
      model: d.model,
      state: d.state,
      // DKT-453: who started it (an owner's Start is the queue event the owner wrote) and when.
      started_at: d.created_at,
      started_by: d.started_by,
      producer_told_at: d.producer_told_at,
      owner_message:
        d.owner_state === 'queued' && d.owner_id !== d.message_id
          ? { created_at: d.owner_at, earlier: d.owner_dispatch !== d.id }
          : null,
      ended_at: d.ended_at,
      end_outcome: d.end_outcome,
      ...(d.stopped_by_owner_at
        ? { stopped_by_owner_at: d.stopped_by_owner_at, item_status: d.item_status }
        : {}),
      reason: null,
      ...reasonOf(d),
      last_message: d.message_from && {
        from: d.message_from,
        state: d.message_state,
        created_at: d.message_at,
      },
      workspace_unreadable: !!d.workspace_unreadable,
      elapsed_ms: Math.max(0, Date.parse(d.ended_at ?? now) - Date.parse(d.created_at)),
      last_output: d.last_output,
      last_output_at: d.last_output_at,
      // Until the runner reports a first sign, the run's own: its claim was a write to Docket.
      last_write_at:
        d.last_write_at ??
        (d.run_id && !d.last_output_at && d.state !== 'stalled' ? d.last_signal_at : null),
      restarts: d.restarts,
      box_hours: costs.get(d.id)?.box_hours ?? null,
      box_cost_usd: costs.get(d.id)?.box_cost_usd ?? null,
      agent_tokens: costs.get(d.id)?.agent_tokens ?? null,
      agent_cost_usd: costs.get(d.id)?.agent_cost_usd ?? null,
      cost_usd: costs.get(d.id)?.cost_usd ?? null,
    });
  }
  const queued = dispatches
    .filter((d) => d.state === 'queued' && (!project || d.project_key === project))
    .map((d) => ({
      item_id: d.item_id,
      title: d.title,
      project: d.project_key,
      epic: d.epic_id,
      role: d.role,
      ...queueReason(d),
    }));
  /** DKT-791: the last failed start, when Docket refused its claim: its words say what to do. */
  const lastEnd = sql.prepare(
    `SELECT end_reason FROM dispatches WHERE item_id = ? AND role = ? AND requested_by = 'docket'
       AND state IN ('ended','lost') ORDER BY coalesce(ended_at, created_at) DESC, rowid DESC LIMIT 1`,
  );
  const refusedClaim = (w: DispatchPlan['waits'][number]) => {
    if (w.reason !== FAILED_START_WAIT) return null;
    const said = lastEnd.pluck().get(w.item_id, w.role);
    return typeof said === 'string' && said.startsWith(CLAIM_REFUSED) ? said : null;
  };
  const waitReason = (w: DispatchPlan['waits'][number]): Reason => {
    if (w.reason === OWNER_STOPPED) return { reason: OWNER_STOP_WAITS };
    if (!STUCK[w.reason]) return boxWaits.get(w.reason) ?? { reason: w.reason };
    const refused = refusedClaim(w);
    return refused
      ? {
          reason: `${STUCK[w.reason]}: ${refused.replace(/\.?$/, '.')} ${claimRetry(w.item_id)}`,
          failure: refused,
        }
      : {
          reason: `${STUCK[w.reason]}: Docket won't start it again until somebody claims it, or moves it to Planning and back to Ready`,
        };
  };
  const providerCosts = state.cloud?.providers ?? [];
  const limits = new Map(
    state.facts.filter((f) => validLimit(f, now)).map((f) => [`${f.kind}\0${f.key}`, f]),
  );
  /** DKT-447: the time in "No working agent for implementers until 08:59 UTC". */
  const agentLimitUntil = (w: DispatchPlan['waits'][number]) => {
    if (!/^No working agent for .+ until /.test(w.reason)) return {};
    const p = state.projects.find((one) => one.key === w.project);
    const candidates = p
      ? [p.role_agents[w.role], ...(p.fallback ?? [])].filter((v): v is string => !!v)
      : [];
    const until = earliestLimit(limits, candidates);
    return until ? { until } : {};
  };
  const github = state.facts.find(
    (f) => f.kind === 'github' && validLimit(f, now) && (f.remaining ?? 500) < 500,
  );
  return {
    machines,
    groups: [...groups, noEpic],
    waiting: [
      ...queued,
      ...plan.waits
        .filter((w) => !project || w.project === project)
        .map((w) => ({
          ...w,
          ...waitReason(w),
          title: titles.get(w.item_id),
          ...(github && w.reason.startsWith("Starts wait for GitHub's limit")
            ? { until: github.reset_at }
            : {}),
          ...agentLimitUntil(w),
        })),
    ],
    docket_projects: state.projects
      .filter((p) => p.started_by === 'docket' && (!project || p.key === project))
      .map((p) => p.key),
    week_cost_usd: totalWeekCost,
    insights: state.cloud ? spendInsights(db, now, state.cloud) : [],
    provider_budgets: providerBudgets(state, project),
    weekly_provider_costs: providerCosts.map((c) => ({
      machine_id: c.machine_id,
      provider: c.provider,
      cost_usd: c.spent,
    })),
    runner: {
      state: runnerOn ? ('working' as const) : ('off' as const),
      last_seen_at: lastRunner.at,
    },
  };
}

/** Ready, capacity, settings and run events debounce to one pass; a periodic scan recovers missed signals. */
export function startDispatcher(
  write: WritePath,
  config: Config,
  bus: {
    on(event: 'change', listener: () => void): unknown;
    off(event: 'change', listener: () => void): unknown;
  },
  onError: (error: unknown) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  const pass = () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      runDispatcherPass(write, config);
    } catch (error) {
      onError(error);
    } finally {
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      pass();
    }, 2_000);
    timer.unref();
  };
  bus.on('change', schedule);
  const interval = setInterval(pass, 60_000);
  interval.unref();
  schedule();
  return () => {
    if (timer) clearTimeout(timer);
    clearInterval(interval);
    bus.off('change', schedule);
  };
}
