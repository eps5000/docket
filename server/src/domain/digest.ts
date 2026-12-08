/**
 * `get_digest` (owner decision 40; MCP_SPEC §5.2): one compact coordinator
 * snapshot, read from the services that already answer each question, so its
 * rules can't drift from theirs: what's ready and blocked (`search`), run
 * states and `resume_ready` (`views`, `recovery`), what waits on the owner and
 * which problems agents can act on, and the advisory roadmap "next to start"
 * (`views.needsYou`).
 *
 * Each section keeps its full `total` and at most `DIGEST_CAPS` rows. With a
 * `cursor`, every section keeps only the items events have touched since it,
 * and `changed` lists those events. Read-only.
 */
import {
  DIGEST_CAPS,
  ITEM_SUMMARY_FIELDS,
  LIMITS,
  ToolError,
  type Digest,
  type ItemSummary,
  type NeedsYouResponse,
  type Status,
  type ToolInput,
  type WaitingOn,
} from '@docket/shared';
import { activityText, type WaitKind } from '@docket/shared';
import type { ReadContext, ServiceDeps } from './contracts.js';
import { BlockIndex, OPEN_STORED_SQL, getRun } from './model.js';
import { nextWorkOf } from './next-work.js';
import { pausedForCoordinators, projectPause } from './project-pause.js';
import { WaitReader, digestWait } from './wait.js';
import { waitKindsOf } from './wait-kind.js';
import { unshapedByEpic } from './epic-readiness.js';
import { crossEpicTicketLinks } from './links.js';
import { inferredTypeCount } from './ticket-types.js';
import { releaseDetails } from './release.js';
import { openPartialExits } from './exit-reports.js';
import { projectNeedsShaping } from './shaping.js';
import { midflightByEpic } from './midflight.js';
import { planningRequestedRows } from './epic-planning.js';
import { parseJson } from './recovery-model.js';
import { nextToStartMoved } from './roadmap-read.js';
import { digestWorkflowLines } from './default-notices.js';
import { workflowProblemProject } from './problems.js';
import { runAdmission } from './run-admission.js';
import { evaluate, workflowPageDb } from './workflow/engine.js';
import { pageTicketFacts } from './workflow/facts.js';
import { primePlanningApprovalPage } from './workflow/planning-approval.js';
import { definitionFor } from './workflow/definition-for.js';
import { stateSeqs } from './workflow/token.js';
import {
  auditFreshAt,
  ENDED_RESOURCE_AUDIT_FRESH_MS,
  PARKED_AUDIT_FRESH_MS,
} from './orca-audit-freshness.js';

export interface DigestService {
  get(r: ReadContext, input: ToolInput<'get_digest'>): Digest;
}

/** Run states a coordinator acts on; finished runs aren't in the digest. */
const ACTIVE_RUN_STATES = new Set(['live', 'reported', 'needs_input', 'stale', 'parked']);
/** Decision 53: problems whose fix is to start or resume work, hidden while paused. */
const START_WORK_KINDS = new Set(['stale_run', 'failed_run', 'resume_unattended']);
/** DKT-60: the Workflow notes problems, which the digest shows to agents and the owner. */
const WORKFLOW_KINDS = new Set(['workflow_missing', 'workflow_switch_unreadable']);
/** Stale and parked first: those are the runs that need a decision. */
const RUN_ORDER: Record<string, number> = {
  stale: 0,
  parked: 1,
  needs_input: 2,
  live: 3,
  reported: 4,
};

const WAIT_ORDER: Record<WaitKind, number> = { blocked: 0, held: 1, queued: 2 };

const section = <T>(rows: readonly T[], cap: number) => ({
  total: rows.length,
  rows: rows.slice(0, cap),
});

/** Every page of a filter: the digest sorts and caps the whole list. */
function allOf(
  deps: ServiceDeps,
  r: ReadContext,
  project: string,
  filter: 'ready_to_start' | 'blocked',
): ItemSummary[] {
  const out: ItemSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = deps.services().search.searchItems(r, {
      project,
      filter,
      include_archived: false,
      fields: ITEM_SUMMARY_FIELDS.filter((field) => field !== 'workflow_state'),
      limit: LIMITS.page_max,
      ...(cursor ? { cursor } : {}),
    });
    out.push(...(page.items as ItemSummary[]));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return out;
}

/** What a parked run waits on: "GF-4, coordinator". */
function waitingText(on: WaitingOn): string | null {
  const parts = [
    ...(on.items ?? []),
    on.orchestrator ? 'coordinator' : null,
    on.person ? 'a person' : null,
    on.until ? `until ${on.until}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

/** What waits on the owner, as one list: packets and questions first. */
function ownerRows(view: NeedsYouResponse, now: string): Digest['owner']['rows'] {
  if (view.owner_actions)
    return view.owner_actions.map((x) => ({
      kind: x.kind,
      item_id: x.item_id,
      text: x.action_text,
    }));
  const rows: Digest['owner']['rows'] = view.for_you_now.map((x) =>
    x.kind === 'packet'
      ? { kind: 'packet', item_id: x.item_id, text: x.stale ? `stale · ${x.title}` : x.title }
      : { kind: 'question', item_id: x.item_id, text: x.text },
  );
  for (const x of view.design_reviews ?? []) {
    rows.push({ kind: 'design_review', item_id: x.item.id, text: x.item.title });
  }
  for (const x of view.overlaps ?? []) {
    rows.push({
      kind: 'overlap',
      item_id: x.items[0].id,
      text: `with ${x.items[1].id} on ${x.parts.join(', ')}`,
    });
  }
  for (const x of view.undeclared_holds ?? []) {
    rows.push({ kind: 'undeclared_parts', item_id: x.item.id, text: x.item.title });
  }
  for (const x of view.resolutions ?? []) {
    rows.push({ kind: 'resolution', item_id: x.item_id, text: x.kind });
  }
  for (const x of view.project_decisions ?? []) {
    const overdue =
      x.provenance === 'relayed' &&
      x.authority === 'agent' &&
      Date.parse(now) - Date.parse(x.created_at) > 24 * 60 * 60 * 1000;
    rows.push({
      kind: overdue ? 'relayed_decision' : 'decision',
      item_id: null,
      text: overdue ? `Relayed instruction waiting for your confirmation: ${x.title}` : x.title,
    });
  }
  for (const x of view.onboarding_reviews ?? []) {
    rows.push({ kind: 'onboarding', item_id: null, text: x.id });
  }
  // DKT-60 FR-306: scope growth stays in front of the owner until acknowledged.
  for (const x of view.self_readied ?? []) {
    rows.push({
      kind: 'self_readied',
      item_id: x.item_id,
      text: `Added mid-flight and readied by its creator (${x.label})`,
    });
  }
  // DKT-60 FR-105: a project working without Workflow notes, or with a switch Docket can't read.
  for (const p of view.problems) {
    const project = WORKFLOW_KINDS.has(p.kind) ? workflowProblemProject(p.id) : null;
    if (!project) continue;
    rows.push({
      kind: p.kind,
      item_id: null,
      text:
        p.kind === 'workflow_missing'
          ? `${project} has no Workflow notes`
          : `${project}: a Switches line can't be read`,
    });
  }
  return rows;
}

/**
 * DKT-60 FR-114: tickets claimed from a recorded producer's session under
 * another label, while that lead is still open. Allowed (an in-process
 * subagent may be a fresh-context implementer), but custody stays in the
 * coordinator's findings rather than owner decisions.
 */
function producerSessionRows(r: ReadContext, project: string): Map<string, string> {
  const rows = r.db.sqlite
    .prepare(
      `SELECT e.item_id, json_extract(e.data, '$.producer_session_epic') AS epic, e.client, e.label
       FROM events e JOIN runs ru ON ru.id = json_extract(e.data, '$.run_id')
       WHERE e.project_key = ? AND e.type = 'claim.granted'
         AND json_extract(e.data, '$.producer_session') = 1
         AND ru.is_lead = 1 AND ru.state IN ${OPEN_STORED_SQL}
       ORDER BY e.seq`,
    )
    .all(project) as {
    item_id: string;
    epic: string | null;
    client: string | null;
    label: string | null;
  }[];
  return new Map(
    rows.map((x) => [
      x.item_id,
      `claimed from ${x.epic ?? 'an epic'}'s producer session${x.label ? ` as ${x.label}` : ''}`,
    ]),
  );
}

/** Problems an agent can act on: the agents' own, and any whose fix isn't the owner's. */
export function problemRows(view: NeedsYouResponse): Digest['problems']['rows'] {
  if (view.handled_by_others) {
    const agentIds = new Set((view.agent_problems ?? []).map((p) => `problem:${p.id}`));
    return view.handled_by_others
      .filter((x) => x.id.startsWith('problem:') && x.resolver !== 'docket')
      .sort(
        (a, b) =>
          Number(b.kind === 'person_wait_unmatched') - Number(a.kind === 'person_wait_unmatched') ||
          Number(b.escalated) - Number(a.escalated) ||
          // The legacy-link fix remains in Problems and the dedicated digest
          // section; don't let those durable links displace a due check-in.
          Number(a.kind === 'cross_epic_link') - Number(b.kind === 'cross_epic_link') ||
          Number(agentIds.has(b.id)) - Number(agentIds.has(a.id)),
      )
      .map((x) => ({
        id: x.id.slice('problem:'.length),
        kind: x.kind,
        item_id: x.item_id,
        fix: x.next_step,
      }));
  }
  const open = [...(view.agent_problems ?? []), ...view.problems];
  const seen = new Set<string>();
  const out: Digest['problems']['rows'] = [];
  for (const p of open) {
    if (
      p.explanation?.who !== 'agent' &&
      p.kind !== 'wait_missing_wake' &&
      p.kind !== 'dispatch_custody' &&
      // DKT-60 FR-105: the owner fixes these, but coordinators and producers must know.
      !WORKFLOW_KINDS.has(p.kind)
    )
      continue;
    const id = p.id ?? `${p.kind}:${p.item_id ?? ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      kind: p.kind,
      item_id: p.item_id,
      fix: p.explanation?.fix ?? p.reason,
    });
  }
  return out;
}

/** Decision 58: open epics In progress or in Review whose tickets aren't all at least Ready. */
function startedUnshaped(
  r: ReadContext,
  project: string,
): NonNullable<Digest['unshaped_epics']>['rows'] {
  const epics = r.db.sqlite
    .prepare(
      `SELECT id, title, status, priority FROM items
       WHERE project_key = ? AND type = 'Epic' AND archived_at IS NULL AND status IN ('progress', 'review')`,
    )
    .all(project) as { id: string; title: string; status: Status; priority: number }[];
  if (epics.length === 0) return [];
  const byEpic = unshapedByEpic(
    r.db,
    epics.map((e) => e.id),
  );
  return epics
    .filter((e) => (byEpic.get(e.id)?.length ?? 0) > 0)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .map((e) => ({ id: e.id, title: e.title, unshaped: byEpic.get(e.id)!.map((t) => t.id) }));
}

/** Decisions 64 and 67: open epics with open bugs, and the Release those bugs hold. */
function releaseBugs(r: ReadContext, project: string): NonNullable<Digest['release_bugs']>['rows'] {
  const epics = r.db.sqlite
    .prepare(
      `SELECT id, priority FROM items
       WHERE project_key = ? AND type = 'Epic' AND archived_at IS NULL
         AND status NOT IN ('done', 'canceled')`,
    )
    .all(project) as { id: string; priority: number }[];
  if (epics.length === 0) return [];
  const releases = releaseDetails(
    r.db,
    epics.map((e) => e.id),
  );
  return epics
    .filter((e) => (releases.get(e.id)?.open_bugs.length ?? 0) > 0)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .map((e) => {
      const release = releases.get(e.id)!;
      return { epic: e.id, release: release.id, bugs: release.open_bugs.map((b) => b.id) };
    });
}

/** Decision 62: open epics with tickets added after they started that are still in Inbox. */
function untriagedEpics(
  r: ReadContext,
  project: string,
): NonNullable<Digest['untriaged_epics']>['rows'] {
  const epics = r.db.sqlite
    .prepare(
      `SELECT id, title, priority FROM items
       WHERE project_key = ? AND type = 'Epic' AND archived_at IS NULL AND status IN ('progress', 'review')`,
    )
    .all(project) as { id: string; title: string; priority: number }[];
  if (epics.length === 0) return [];
  const added = midflightByEpic(
    r.db,
    epics.map((e) => e.id),
  );
  return epics
    .filter((e) => (added.get(e.id)?.untriaged ?? 0) > 0)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .map((e) => ({
      id: e.id,
      title: e.title,
      untriaged: added
        .get(e.id)!
        .added.filter((t) => t.untriaged)
        .map((t) => ({ id: t.id, type: t.type })),
    }));
}

export function createDigestService(deps: ServiceDeps): DigestService {
  return {
    get(r, input) {
      const sql = r.db.sqlite;
      const exists = sql
        .prepare('SELECT 1 FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(input.project);
      if (!exists) {
        throw new ToolError(
          'not_found',
          `No project ${input.project}. Call list_projects for the keys.`,
        );
      }
      if (input.cursor !== undefined && !/^\d+$/.test(input.cursor)) {
        throw new ToolError(
          'validation',
          'That cursor is not valid. Pass cursor from get_digest or next_cursor from get_changes.',
          { details: { fields: { cursor: 'not a change cursor' } } },
        );
      }
      const latest = (
        sql.prepare('SELECT coalesce(max(seq), 0) AS m FROM events').get() as { m: number }
      ).m;

      // With a cursor: the events since it, and the items they touched.
      const since = input.cursor === undefined ? null : Math.min(Number(input.cursor), latest);
      const events =
        since === null
          ? []
          : (sql
              .prepare(
                'SELECT seq, type, item_id FROM events WHERE project_key = ? AND seq > ? ORDER BY seq DESC',
              )
              .all(input.project, since) as {
              seq: number;
              type: string;
              item_id: string | null;
            }[]);
      const touched = new Set(events.flatMap((e) => (e.item_id ? [e.item_id] : [])));
      const keep = (id: string | null) => since === null || (id !== null && touched.has(id));
      // Only explicit recipient events reach the producer. A cursor selects new
      // notes, not every old producer note on a ticket touched for another reason.
      const producerWhere = `e.project_key = ? AND e.type = 'producer_note.added'
        AND json_extract(e.data, '$.to') = 'producer' AND (? IS NULL OR e.seq > ?)`;
      const producerArgs = [input.project, since, since];
      const producerTotal = (
        sql
          .prepare(`SELECT count(*) AS n FROM events e WHERE ${producerWhere}`)
          .get(...producerArgs) as { n: number }
      ).n;
      const producerNotes =
        producerTotal === 0
          ? null
          : {
              total: producerTotal,
              rows: (
                sql
                  .prepare(
                    `SELECT e.item_id, i.title, json_extract(e.data, '$.text') AS text, e.at
           FROM events e JOIN items i ON i.id = e.item_id
           WHERE ${producerWhere} ORDER BY e.seq DESC LIMIT ?`,
                  )
                  .all(...producerArgs, DIGEST_CAPS.producer_notes) as {
                  item_id: string;
                  title: string;
                  text: string;
                  at: string;
                }[]
              ).map((row) => ({
                ...row,
                title: row.title.slice(0, 44),
                text: row.text.slice(0, 44),
              })),
            };

      // Decision 53: nothing can start in a paused project, so nothing is offered.
      const pause = projectPause(r.db, input.project);
      const startable = pause ? [] : allOf(deps, r, input.project, 'ready_to_start');
      const ready = startable.filter((x) => keep(x.id));
      // Decision 48: what to start next, and the unowned tickets holding work up.
      const ranked = pause
        ? { next_work: [], bottlenecks: [] }
        : nextWorkOf(r.db, new BlockIndex(r.db), input.project, startable, r.now);
      // Decision 57: what needs attention first, then what is held, then what waits its turn.
      const kinds = waitKindsOf(r.db, r.now, new BlockIndex(r.db), deps.config);
      const blocked = allOf(deps, r, input.project, 'blocked')
        .filter((x) => keep(x.id))
        .map((x) => ({ x, wait: kinds.of(x.id) }))
        // Decision 67: a Release waiting its turn for the rest of its epic is expected, not news.
        .filter(({ x, wait }) => x.type !== 'Release' || (wait !== null && wait.kind !== 'queued'))
        .sort(
          (a, b) =>
            WAIT_ORDER[a.wait?.kind ?? 'queued'] - WAIT_ORDER[b.wait?.kind ?? 'queued'] ||
            a.x.priority - b.x.priority ||
            b.x.unblocks - a.x.unblocks ||
            a.x.id.localeCompare(b.x.id),
        );

      const producerSessions = producerSessionRows(r, input.project);
      const agents = deps.services().views.agents(r, { scope: input.project });
      const runs = agents.rows
        .filter(
          (x) =>
            x.row_kind === 'run' &&
            x.run_id !== null &&
            x.run_state !== null &&
            ACTIVE_RUN_STATES.has(x.run_state) &&
            keep(x.item_id),
        )
        .map((x) => ({
          item_id: x.item_id,
          run_id: x.run_id!,
          state: x.run_state!,
          label: x.label,
          resume_ready: x.lead_parked?.resume_ready ?? false,
          waiting: x.lead_parked ? waitingText(x.lead_parked.waiting_on) : null,
          ...(x.producer ? { producer: x.producer } : {}),
          ...(producerSessions.has(x.item_id)
            ? { producer_session: producerSessions.get(x.item_id)! }
            : {}),
          ...(x.activity ? { activity: activityText(x.activity) } : {}),
          ...(x.updated_by ? { updated_by: x.updated_by } : {}),
          ...(x.coordinator_park ? { coordinator_park: x.coordinator_park } : {}),
        }))
        .sort(
          (a, b) =>
            Number(b.resume_ready) - Number(a.resume_ready) ||
            Number(!!b.coordinator_park?.ended_at) - Number(!!a.coordinator_park?.ended_at) ||
            Number(!!b.activity) - Number(!!a.activity) ||
            (RUN_ORDER[a.state] ?? 9) - (RUN_ORDER[b.state] ?? 9) ||
            a.item_id.localeCompare(b.item_id),
        );

      // Decision 45: the wait card's short form, only on the parked rows the digest lists.
      const listed = runs.slice(0, DIGEST_CAPS.runs);
      const waits = listed.some((x) => x.state === 'parked') ? new WaitReader(r.db, r.now) : null;
      for (const row of listed) {
        if (!waits || row.state !== 'parked') continue;
        const run = getRun(r.db, row.run_id);
        if (run?.is_lead === 1)
          (row as Digest['runs']['rows'][number]).wait = digestWait(waits.card(run));
      }

      const view = deps
        .services()
        .views.needsYou(r, { scope: input.project }, { workflowStates: false });
      const owner = ownerRows(view, r.now).filter((x) => since === null || keep(x.item_id));
      const problems = problemRows(view).filter(
        (x) => (since === null || keep(x.item_id)) && !(pause && START_WORK_KINDS.has(x.kind)),
      );

      const leases = (
        sql
          .prepare(
            `SELECT part_key AS part, item_id, expires_at AS until FROM part_leases
             WHERE project_key = ? AND ended_at IS NULL AND expires_at > ?
             ORDER BY expires_at, part_key`,
          )
          .all(input.project, r.now) as Digest['leases']['rows']
      ).filter((x) => keep(x.item_id));

      // Host observations are read-only. Counts include every matching run; rows
      // carry no process IDs, paths, terminal output or artifact names.
      const resourceRuns = sql
        .prepare(
          `SELECT r.id, r.item_id, r.state, r.last_signal_at, r.orchestrator,
                r.resource_observation, i.epic_id
         FROM runs r JOIN items i ON i.id = r.item_id
         WHERE i.project_key = ? AND r.orchestrator IS NOT NULL
           AND (r.state IN ('open', 'parked', 'needs_input')
             OR r.updated_at >= ?)
         ORDER BY CASE WHEN r.state IN ('open', 'parked', 'needs_input') THEN 0 ELSE 1 END,
                  r.updated_at DESC LIMIT 80`,
        )
        .all(input.project, new Date(Date.parse(r.now) - 7 * 86_400_000).toISOString()) as {
        id: string;
        item_id: string;
        state: string;
        last_signal_at: string;
        orchestrator: string;
        resource_observation: string | null;
        epic_id: string | null;
      }[];
      const resourceRows: NonNullable<Digest['resource_inventory']>['rows']['rows'] = [];
      for (const run of resourceRuns) {
        if (!keep(run.item_id)) continue;
        const dispatch = parseJson<{ dispatch_id?: string }>(run.orchestrator)?.dispatch_id;
        if (!dispatch) continue;
        const audit = parseJson<{
          key: string;
          observed_at: string;
          terminal_state: string;
          protected_hold: boolean;
          live_terminals: number;
          suspected_processes: number;
          worktree_status: string;
          artifacts: string;
        }>(run.resource_observation);
        const stale =
          !audit ||
          audit.key !== dispatch ||
          !auditFreshAt(
            audit.observed_at,
            r.now,
            ['open', 'parked', 'needs_input'].includes(run.state)
              ? PARKED_AUDIT_FRESH_MS
              : ENDED_RESOURCE_AUDIT_FRESH_MS,
          );
        resourceRows.push({
          item_id: run.item_id,
          run_id: run.id,
          dispatch_id: dispatch,
          state:
            run.state === 'parked'
              ? 'parked'
              : ['open', 'needs_input'].includes(run.state)
                ? 'active'
                : 'completed',
          epic: run.epic_id,
          heartbeat_age_s:
            run.state === 'parked'
              ? null
              : Math.max(
                  0,
                  Math.floor((Date.parse(r.now) - Date.parse(run.last_signal_at)) / 1000),
                ),
          terminal_state: stale ? 'unknown' : audit.terminal_state,
          protected_hold: stale ? false : audit.protected_hold,
          live_terminals: stale ? 0 : audit.live_terminals,
          suspected_processes: stale ? 0 : audit.suspected_processes,
          worktree_status: stale ? 'unknown' : audit.worktree_status,
          artifacts: stale ? 'unknown' : audit.artifacts,
          stale,
        });
      }
      const admission = runAdmission(r.db, deps.config, input.project, null);
      const epicCounts = sql
        .prepare(
          `SELECT e.id AS epic, count(r.id) AS active FROM items e
           LEFT JOIN items i ON i.epic_id = e.id AND i.type != 'Epic'
           LEFT JOIN runs r ON r.item_id = i.id AND r.is_lead = 1
             AND r.state IN ('open', 'needs_input')
           WHERE e.project_key = ? AND e.type = 'Epic' AND e.archived_at IS NULL
             AND e.status NOT IN ('done', 'canceled')
           GROUP BY e.id ORDER BY active DESC, e.id`,
        )
        .all(input.project) as { epic: string; active: number }[];
      const shown = epicCounts.slice(0, 4).map(({ epic, active }) => `${epic} ${active} active`);
      const countText = shown.length
        ? `${shown.join(' · ')}${epicCounts.length > 4 ? ` · +${epicCounts.length - 4} more` : ''}`
        : '0 active in epics';
      const admissionLine = `${admission.per_epic} per epic (${admission.source === 'workflow_notes' ? 'Workflow notes' : 'config'}) · ${admission.global} global (config) · ${countText}`;
      const resourceInventory = resourceRows.length
        ? {
            queued: ready.length,
            active: resourceRows.filter((x) => x.state === 'active').length,
            parked: resourceRows.filter((x) => x.state === 'parked').length,
            completed: resourceRows.filter((x) => x.state === 'completed').length,
            global_limit: admission.global,
            global_active: admission.active_global,
            per_epic_limit: admission.per_epic,
            // A full-project count can differ from the six displayed rows.
            rows: section(resourceRows, DIGEST_CAPS.resource_inventory),
          }
        : null;

      const overlaps = (
        sql
          .prepare(
            `SELECT item_a, item_b, parts, state, outcome FROM part_overlaps
             WHERE project_key = ? AND state IN ('open', 'sequenced')
             ORDER BY raised_at DESC, id DESC`,
          )
          .all(input.project) as {
          item_a: string;
          item_b: string;
          parts: string;
          state: string;
          outcome: string | null;
        }[]
      )
        .filter((x) => since === null || touched.has(x.item_a) || touched.has(x.item_b))
        .map((x) => ({
          items: [x.item_a, x.item_b],
          parts: JSON.parse(x.parts) as string[],
          outcome: x.outcome ?? (x.state === 'sequenced' ? 'sequence' : 'owner'),
        }));
      const radar = (view.radar_findings ?? [])
        .map((x) => ({
          items: [x.item_a?.id ?? x.branch_a, x.item_b?.id ?? x.branch_b],
          parts: x.files,
          outcome: 'radar',
        }))
        .filter((x) => since === null || x.items.some((i) => touched.has(i)));

      // Decision 58: epics already started with Inbox or Planning tickets, a quiet flag.
      const unshaped = startedUnshaped(r, input.project).filter(
        (x) => since === null || keep(x.id) || x.unshaped.some((t) => keep(t)),
      );
      // Decision 64: the open bugs holding each epic's release.
      const held = releaseBugs(r, input.project).filter(
        (x) =>
          since === null ||
          keep(x.epic) ||
          (x.release !== null && keep(x.release)) ||
          x.bugs.some((b) => keep(b)),
      );
      // Decision 61: every digest, until someone acts on the ticket.
      const partly = openPartialExits(r.db, input.project).map(({ run, exit }) => ({
        item_id: run.item_id,
        title: (
          sql.prepare('SELECT title FROM items WHERE id = ?').get(run.item_id) as { title: string }
        ).title,
        run_id: run.id,
        label: run.label,
        ...(run.producer ? { producer: run.producer } : {}),
        via: exit.via,
        at: exit.at,
        left: exit.left,
      }));
      // Decision 62: the producer triages these: a bug to Ready, a story to the owner.
      const untriaged = untriagedEpics(r, input.project).filter(
        (x) => since === null || keep(x.id) || x.untriaged.some((t) => keep(t.id)),
      );
      // Decision 56: on a full snapshot only, so a repeated digest stays small.
      // Decision 65: tickets for the producer to give a planner (paused or not: shaping isn't starting work).
      const shaping = projectNeedsShaping(r.db, input.project)
        .filter((x) => keep(x.id))
        .map((x) => ({
          id: x.id,
          title: x.title,
          epic: x.epic,
          missing: x.missing,
          asked_by: x.asked_by,
          note: x.note,
        }));
      // DKT-153: the owner's planning requests, for a producer to claim (paused or not, like shaping).
      const planning = planningRequestedRows(r.db, input.project)
        .filter((x) => keep(x.id))
        .map((x) => ({
          id: x.id,
          title: x.title,
          at: x.request.at,
          note: x.request.note,
          ...(x.request.picked_up_by ? { picked_up_by: x.request.picked_up_by } : {}),
        }));
      const planningEpicIds = sql
        .prepare(
          `SELECT id FROM items WHERE project_key = ? AND type = 'Epic'
          AND status = 'planning' AND archived_at IS NULL ORDER BY priority, id`,
        )
        .all(input.project) as { id: string }[];
      const planningStages = planningEpicIds.filter((epic) => keep(epic.id));
      const crossEpic = crossEpicTicketLinks(r.db, { project: input.project }).filter(
        (x) => since === null || keep(x.from) || keep(x.to) || keep(x.from_epic) || keep(x.to_epic),
      );
      const update =
        since === null
          ? deps.services().installs.updateNoticeFor(r, { project: input.project })
          : null;
      // DKT-60 FR-202, FR-209: working from Docket's default, notes not based on it, and a
      // newer default to take in; on full snapshots only.
      const workflowLines = since === null ? digestWorkflowLines(r.db, input.project, r.now) : {};
      // Decision 67: Story and Task tickets whose type nobody has checked, on full snapshots.
      const inferred = since === null ? inferredTypeCount(r.db, input.project) : 0;
      // Use only the rows already selected for bounded digest sections. A row
      // appearing in several sections is evaluated once.
      const visibleIds = [
        ...ranked.next_work
          .filter((x) => keep(x.id))
          .slice(0, DIGEST_CAPS.next_work)
          .map((x) => x.id),
        ...ranked.bottlenecks
          .filter((x) => keep(x.id))
          .slice(0, DIGEST_CAPS.bottlenecks)
          .map((x) => x.id),
        ...ready.slice(0, DIGEST_CAPS.ready).map((x) => x.id),
        ...blocked.slice(0, DIGEST_CAPS.blocked).map(({ x }) => x.id),
        ...runs.slice(0, DIGEST_CAPS.runs).map((x) => x.item_id),
        ...planningStages.slice(0, 3).map((x) => x.id),
      ];
      const uniqueVisible = [...new Set(visibleIds)];
      const workflowDb = workflowPageDb(r.db);
      primePlanningApprovalPage(workflowDb, uniqueVisible);
      const workflowSnapshots = pageTicketFacts(r.db, uniqueVisible);
      const tokenSeqs = stateSeqs(r.db, uniqueVisible);
      const workflowDefinition = definitionFor(workflowDb, input.project);
      const ownerCache = new Map<string, ReturnType<typeof evaluate>['next_owner']>();
      return {
        project: input.project,
        admission: admissionLine,
        ...(pause ? { paused: pausedForCoordinators(input.project, pause) } : {}),
        ...(update ? { agent_files_update: update } : {}),
        ...workflowLines,
        ...(producerNotes ? { producer_notes: producerNotes } : {}),
        ...(unshaped.length > 0
          ? { unshaped_epics: section(unshaped, DIGEST_CAPS.unshaped_epics) }
          : {}),
        ...(held.length > 0 ? { release_bugs: section(held, DIGEST_CAPS.release_bugs) } : {}),
        ...(partly.length > 0
          ? { finished_partly: section(partly, DIGEST_CAPS.finished_partly) }
          : {}),
        ...(shaping.length > 0
          ? { needs_shaping: section(shaping, DIGEST_CAPS.needs_shaping) }
          : {}),
        ...(planning.length > 0
          ? { planning_requested: section(planning, DIGEST_CAPS.planning_requested) }
          : {}),
        workflow_state: {
          total: uniqueVisible.length,
          rows: uniqueVisible.map((id) => ({
            id,
            state: evaluate(workflowDb, id, r.now, {
              config: deps.config,
              snapshot: workflowSnapshots.get(id),
              token_seq: tokenSeqs.get(id),
              owner_cache: ownerCache,
              definition: workflowDefinition,
            }),
          })),
        },
        ...(crossEpic.length > 0
          ? { cross_epic_links: section(crossEpic, DIGEST_CAPS.cross_epic_links) }
          : {}),
        ...(untriaged.length > 0
          ? { untriaged_epics: section(untriaged, DIGEST_CAPS.untriaged_epics) }
          : {}),
        ...(inferred > 0 ? { inferred_types: inferred } : {}),
        // DKT-301: Needs You's own selector result, so the two can't disagree. On
        // every full snapshot (null for none); on a delta only when it may have moved.
        ...(since === null || nextToStartMoved(r, input.project, since, touched)
          ? { next_to_start: view.next_to_start ?? null }
          : {}),
        cursor: String(latest),
        since: since === null ? null : String(since),
        next_work: section(
          ranked.next_work.filter((x) => keep(x.id)),
          DIGEST_CAPS.next_work,
        ),
        bottlenecks: section(
          ranked.bottlenecks.filter((x) => keep(x.id)),
          DIGEST_CAPS.bottlenecks,
        ),
        ready: section(
          ready.map((x) => ({
            id: x.id,
            title: x.title,
            priority: x.priority,
            unblocks: x.unblocks,
          })),
          DIGEST_CAPS.ready,
        ),
        runs: section(runs, DIGEST_CAPS.runs),
        blocked: section(
          blocked.map(({ x, wait }) => ({
            id: x.id,
            title: x.title,
            priority: x.priority,
            unblocks: x.unblocks,
            blocked_by: x.blocked_by,
            wait: wait?.kind ?? 'queued',
            ...(wait && wait.kind !== 'queued' ? { why: wait.text } : {}),
          })),
          DIGEST_CAPS.blocked,
        ),
        owner: section(owner, DIGEST_CAPS.owner),
        problems: section(problems, DIGEST_CAPS.problems),
        leases: section(leases, DIGEST_CAPS.leases),
        ...(resourceInventory ? { resource_inventory: resourceInventory } : {}),
        conflicts: section([...overlaps, ...radar], DIGEST_CAPS.conflicts),
        changed: section(
          events.map((e) => ({ cursor: String(e.seq), item_id: e.item_id, type: e.type })),
          DIGEST_CAPS.changed,
        ),
      };
    },
  };
}
