/**
 * How an epic releases (owner decision 67, changed by DKT-151; BUILD_SPEC §5.47).
 *
 * **On the epic itself (DKT-151 R5).** An epic with no Release ticket (none, or
 * only canceled or archived ones) releases on itself: the gates below run on the
 * epic when it moves to Review (`submit_packet`) or Done, and Done closes it.
 * Creating an epic creates no Release, and creating or retyping a ticket to
 * Release is refused (`refuseNewRelease`; G1).
 *
 * **Through a legacy Release ticket.** An epic that still has its Release
 * ticket releases through it, unchanged: the Release can be renamed but not
 * canceled, archived, moved out or retyped while the epic is open
 * (`assertReleaseStays`); canceling the epic cancels it too. Every other open
 * ticket in the epic, bugs included, is one of its blockers in the one
 * evaluator (`automaticBlockers`, read by `BlockIndex`), with no link rows, and
 * links between it and its own epic are refused (`checkReleaseLink`). The epic
 * closes when it is done (`closeEpicWithRelease`).
 *
 * **Gates before Review or Done** (`release_gates`), on the Release ticket or
 * the epic: every other ticket Done, canceled or moved out; no open bugs; no
 * unsettled known gaps or partial exits in the epic; its own checklist (work
 * steps and agent checks) done at Done; Review allows open steps and checks
 * marked after_review; every ticket added mid-flight has a reason
 * (DKT-60 FR-402); the epic's postmortem is set and answers every planning
 * miss (FR-404).
 * DKT-177 binds the resource gate to register rows and ticket declarations;
 * unbound shared-service coverage does not block an epic.
 *
 * **Review** (DKT-146): a release gets no automatic human review item.
 * Existing accept-or-defer items on legacy Releases are marked for DKT-66 protection.
 */
import {
  OPEN_STATUSES,
  RELEASE_GATES,
  RELEASE_GATE_LABELS,
  RELEASE_NAMED_MAX,
  RELEASE_WAYS_FORWARD,
  ToolError,
  bugCount,
  ticketCount,
  type EpicRelease,
  type EpicReleaseState,
  type ReleaseBug,
  type ReleaseDetail,
  type ReleaseGate,
  type ReleaseHold,
  type Status,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { Config } from '../config.js';
import { openPartialExit } from './exit-reports.js';
import { activeLead, currentSteps, checkRows, type ItemRow } from './model.js';
import { unclassifiedOf } from './midflight.js';
import { onItemClosed } from './shared-changes.js';
import type { InverseOp, WriteContext } from './write.js';
import { manualStatusMove, ownerManualStatusMove } from './workflow/transitions.js';
import { endChildrenForParent } from './run-children.js';
import { obsoleteProductionSmoke } from './production-check.js';
import { acceptedFailedCheckIds } from './packet-check-waivers.js';

const OPEN: ReadonlySet<Status> = new Set(OPEN_STATUSES);
const inJson = (ids: readonly string[]) => JSON.stringify(ids);

/** GF-2 before GF-10. */
export function compareKeys(a: string, b: string): number {
  const [pa, na] = splitKey(a);
  const [pb, nb] = splitKey(b);
  return pa.localeCompare(pb) || na - nb || a.localeCompare(b);
}
function splitKey(id: string): [string, number] {
  const m = /^(.*?)-(\d+)$/.exec(id);
  return m ? [m[1]!, Number(m[2])] : [id, 0];
}

/** Which open ticket is likeliest to finish first: the closer to done, the nearer. */
const NEAREST: Record<Status, number> = {
  done: 0,
  review: 1,
  progress: 2,
  ready: 3,
  planning: 4,
  inbox: 5,
  canceled: 6,
};
const nearestFirst = (a: Pick<TicketRow, 'id' | 'status'>, b: Pick<TicketRow, 'id' | 'status'>) =>
  NEAREST[a.status] - NEAREST[b.status] || compareKeys(a.id, b.id);

// ---- Reading ----

export interface ReleaseRow {
  id: string;
  title: string;
  status: Status;
  epic_id: string;
  type_info: string | null;
}

interface TicketRow {
  id: string;
  title: string;
  status: Status;
  type: ItemRow['type'];
  epic_id: string;
}

/** Each epic's Release (not archived), by epic ID. */
export function releasesOf(db: Db, epicIds: readonly string[]): Map<string, ReleaseRow> {
  const out = new Map<string, ReleaseRow>();
  if (epicIds.length === 0) return out;
  for (const r of db.sqlite
    .prepare(
      `SELECT id, title, status, epic_id, type_info FROM items
       WHERE type = 'Release' AND archived_at IS NULL
         AND epic_id IN (SELECT value FROM json_each(?))
       ORDER BY created_at, id`,
    )
    .all(inJson(epicIds)) as ReleaseRow[]) {
    if (!out.has(r.epic_id)) out.set(r.epic_id, r);
  }
  return out;
}

export function releaseOf(db: Db, epicId: string): ReleaseRow | null {
  return releasesOf(db, [epicId]).get(epicId) ?? null;
}

/**
 * DKT-151 R5: the epic's Release ticket when it releases through one (not
 * canceled or archived); null when it releases on itself.
 */
export function releaseTicketOf(db: Db, epicId: string): ReleaseRow | null {
  const r = releaseOf(db, epicId);
  return r && r.status !== 'canceled' ? r : null;
}

/**
 * The epic whose release gates `item` runs: a Release ticket's epic, or an
 * epic that releases on itself; null for anything else.
 */
export function gatedEpicOf(db: Db, item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>): string | null {
  if (item.type === 'Release') return item.epic_id;
  if (item.type === 'Epic' && !releaseTicketOf(db, item.id)) return item.id;
  return null;
}

/** Each epic's other tickets (not the Release, not archived), by epic ID. */
function ticketsOf(db: Db, epicIds: readonly string[]): Map<string, TicketRow[]> {
  const out = new Map<string, TicketRow[]>();
  if (epicIds.length === 0) return out;
  for (const t of db.sqlite
    .prepare(
      `SELECT id, title, status, type, epic_id FROM items
       WHERE epic_id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL
         AND type NOT IN ('Epic', 'Release')`,
    )
    .all(inJson(epicIds)) as TicketRow[]) {
    const list = out.get(t.epic_id) ?? [];
    list.push(t);
    out.set(t.epic_id, list);
  }
  return out;
}

const bugOf = (t: Pick<TicketRow, 'id' | 'title' | 'status'>): ReleaseBug => ({
  id: t.id,
  title: t.title,
  status: t.status as ReleaseBug['status'],
});

/**
 * The epic page's Release section, for each epic asked about that has one or ever could.
 * A caller that already holds every ticket of these epics passes them as `children`.
 */
export function releaseDetails(
  db: Db,
  epicIds: readonly string[],
  children?: ReadonlyMap<string, readonly ItemRow[]>,
): Map<string, ReleaseDetail> {
  const releases = releasesOf(db, epicIds);
  const tickets: ReadonlyMap<string, readonly Omit<TicketRow, 'epic_id'>[]> = children
    ? new Map(
        epicIds.map((epic) => [
          epic,
          (children.get(epic) ?? []).filter(
            (t) => t.archived_at === null && t.type !== 'Epic' && t.type !== 'Release',
          ),
        ]),
      )
    : ticketsOf(db, epicIds);
  const out = new Map<string, ReleaseDetail>();
  for (const epic of epicIds) {
    const r = releases.get(epic) ?? null;
    const open = (tickets.get(epic) ?? []).filter((t) => OPEN.has(t.status)).sort(nearestFirst);
    out.set(epic, {
      id: r?.id ?? null,
      title: r?.title ?? null,
      status: r?.status ?? null,
      left: open.map((t) => t.id),
      open_bugs: open
        .filter((t) => t.type === 'Bug')
        .sort((a, b) => compareKeys(a.id, b.id))
        .map(bugOf),
    });
  }
  return out;
}

/** Epic cards and Pick next epic: the Release, how many tickets it waits for, open bugs. */
export function epicReleases(db: Db, epicIds: readonly string[]): Map<string, EpicRelease> {
  return new Map([...releaseDetails(db, epicIds)].map(([epic, d]) => [epic, epicRelease(d)]));
}

export function epicRelease(d: ReleaseDetail): EpicRelease {
  return { id: d.id, left: d.left.length, open_bugs: d.open_bugs.length };
}

/** On a Release while other tickets in its epic are open; else null. */
export function releaseHoldOf(
  db: Db,
  item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
): ReleaseHold | null {
  if (item.type !== 'Release' || !item.epic_id) return null;
  const d = releaseDetails(db, [item.epic_id]).get(item.epic_id)!;
  if (d.left.length === 0) return null;
  return {
    epic: item.epic_id,
    left: d.left.length,
    waiting_on: d.left.slice(0, RELEASE_NAMED_MAX),
    open_bugs: d.open_bugs,
  };
}

// ---- The gates ----

/** One predicate for the engine, release facts, and direct Done refusal. */
export function acceptedFailedReleaseCheckIds(db: Db, epicId: string): ReadonlySet<string> {
  return acceptedFailedCheckIds(db, epicId);
}

export interface FailedGate {
  gate: ReleaseGate;
  /** The tickets (or, for `checklist`, the steps and checks) that fail it. */
  items: string[];
}

/** Each gate a Release, or an epic releasing on itself, fails, in order; empty when it may finish. */
export function releaseGates(
  db: Db,
  _config: Config | undefined,
  item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  settlingPartialRunId?: string,
  to: 'review' | 'done' = 'done',
  candidateFailedCheckIds?: ReadonlySet<string>,
): FailedGate[] {
  const epic = gatedEpicOf(db, item);
  if (!epic) return [];
  const failed: FailedGate[] = [];
  const tickets = ticketsOf(db, [epic]).get(epic) ?? [];
  const open = tickets.filter((t) => OPEN.has(t.status)).sort(nearestFirst);
  const openOther = open.filter((t) => t.type !== 'Bug').map((t) => t.id);
  const openBugs = open.filter((t) => t.type === 'Bug').map((t) => t.id);
  if (openOther.length > 0) failed.push({ gate: 'open_tickets', items: openOther });
  if (openBugs.length > 0) failed.push({ gate: 'open_bugs', items: openBugs });

  // Known gaps left open (decision 58) and partial exits nobody settled (decision 61), on
  // any ticket in the epic that isn't canceled, the Release (or the epic) included.
  const live = [...tickets.filter((t) => t.status !== 'canceled').map((t) => t.id), item.id];
  const unsettled = new Set<string>();
  for (const g of db.sqlite
    .prepare(
      `SELECT id, known_gaps FROM items WHERE known_gaps IS NOT NULL
       AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(inJson(live)) as { id: string; known_gaps: string }[]) {
    if (hasOpenGap(g.known_gaps)) unsettled.add(g.id);
  }
  // Most tickets have no partial lead exit. Seek the small candidate set once
  // before resolving its latest run and settlement, rather than probing every
  // ticket in a Release's epic on each read.
  const partialCandidates = db.sqlite
    .prepare(
      `SELECT DISTINCT item_id FROM runs WHERE is_lead = 1
       AND item_id IN (SELECT value FROM json_each(?))
       AND json_extract(exit_report, '$.outcome') = 'partial'`,
    )
    .all(inJson(live)) as { item_id: string }[];
  for (const { item_id: id } of partialCandidates) {
    const partial = openPartialExit(db, id);
    if (partial && partial.run.id !== settlingPartialRunId) unsettled.add(id);
  }
  if (unsettled.size > 0) {
    failed.push({ gate: 'unsettled', items: [...unsettled].sort(compareKeys) });
  }

  const steps =
    to === 'review'
      ? []
      : currentSteps(db, item.id).filter((s) => s.state !== 'done' && s.state !== 'skipped');
  const eligibleChecks = checkRows(db, item.id).filter((c) => !obsoleteProductionSmoke(c.text));
  const acceptedFailed =
    to === 'done' && item.type === 'Epic' && eligibleChecks.some((c) => c.state === 'fail')
      ? acceptedFailedReleaseCheckIds(db, item.id)
      : new Set<string>();
  const checks = eligibleChecks.filter(
    (c) =>
      (c.state !== 'pass' &&
        c.state !== 'skipped' &&
        !(
          c.state === 'fail' &&
          c.evidence?.trim() &&
          (acceptedFailed.has(c.id) || (item.type === 'Epic' && candidateFailedCheckIds?.has(c.id)))
        ) &&
        (to === 'done' || !c.after_review)) ||
      (to === 'done' && c.after_review === 1 && c.state === 'skipped' && !c.evidence?.trim()),
  );
  if (steps.length + checks.length > 0) {
    failed.push({
      gate: 'checklist',
      items: [...steps.map((s) => `step: ${s.text}`), ...checks.map((c) => `check: ${c.text}`)],
    });
  }
  // DKT-60 FR-402: every ticket added mid-flight carries a reason, stored or default.
  const unclassified = unclassifiedOf(db, epic);
  if (unclassified.length > 0) {
    failed.push({ gate: 'midflight_unclassified', items: unclassified.sort(compareKeys) });
  }
  return failed;
}

function hasOpenGap(raw: string): boolean {
  try {
    const v = JSON.parse(raw) as { gaps?: { settled?: string | null }[] };
    return Array.isArray(v.gaps) && v.gaps.some((g) => !g.settled);
  } catch {
    return false;
  }
}

const listed = (ids: readonly string[], max = 5) =>
  ids.length > max
    ? `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`
    : ids.join(', ');

/** The `release_gates` refusal: each failing gate, and what to do about it. */
export function releaseGatesError(
  item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  failed: readonly FailedGate[],
  to: 'review' | 'done',
): ToolError {
  const onEpic = item.type === 'Epic';
  const epic = onEpic ? item.id : item.epic_id;
  const parts = failed.map((f) => {
    switch (f.gate) {
      case 'open_tickets':
        return `${ticketCount(f.items.length)} still open: ${listed(f.items)}`;
      case 'open_bugs':
        return `${bugCount(f.items.length)} open: ${listed(f.items)}`;
      case 'unsettled':
        return `unsettled known gaps or partial exits on ${listed(f.items)} (record how each gap was settled with update_item known_gaps; settle each partial exit)`;
      case 'checklist':
        return `its own checklist isn't done: ${listed(f.items, 3)}`;
      case 'midflight_unclassified':
        return `${ticketCount(f.items.length)} added mid-flight without a reason: ${listed(f.items)} (set each with update_item midflight_reason and midflight_note)`;
    }
  });
  const holds = failed.some((f) => f.gate === 'open_tickets' || f.gate === 'open_bugs');
  const who = onEpic
    ? `Epic ${epic} releases on itself`
    : `${item.id} is the Release of epic ${epic}`;
  return new ToolError(
    'release_gates',
    `${who}, so it can't move to ${to === 'review' ? 'Review' : 'Done'} yet: ${parts.join('; ')}.${holds ? ` For each open ticket: ${RELEASE_WAYS_FORWARD.join('; or ')}.` : ''}`,
    {
      details: {
        epic,
        release: onEpic ? null : item.id,
        gates: failed.map((f) => ({
          gate: f.gate,
          label: RELEASE_GATE_LABELS[f.gate],
          items: f.items,
        })),
        ...(holds ? { ways_forward: ['finish', 'move', 'cancel'] } : {}),
      },
    },
  );
}

/** Throw `release_gates` when a Release, or an epic releasing on itself, would move to Review or Done with a gate failing. */
export function assertReleaseClear(
  db: Db,
  config: Config,
  item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  to: 'review' | 'done',
): void {
  const failed = releaseGates(db, config, item, undefined, to);
  if (failed.length > 0) throw releaseGatesError(item, failed, to);
}

// ---- The Release tab ----

/** DKT-151 FR-011: how an open epic releases, and each gate's state in order. */
export function epicReleaseState(
  db: Db,
  config: Config,
  epic: Pick<ItemRow, 'id' | 'type' | 'status'>,
): EpicReleaseState | null {
  if (epic.type !== 'Epic' || !OPEN.has(epic.status)) return null;
  const ticket = releaseTicketOf(db, epic.id);
  const failed = new Map(
    releaseGates(
      db,
      config,
      ticket
        ? { id: ticket.id, epic_id: epic.id, type: 'Release' }
        : { id: epic.id, epic_id: null, type: 'Epic' },
    ).map((f) => [f.gate, f.items]),
  );
  return {
    on: ticket ? 'ticket' : 'epic',
    release: ticket?.id ?? null,
    gates: RELEASE_GATES.map((gate) => ({
      gate,
      label: RELEASE_GATE_LABELS[gate],
      passed: !failed.has(gate),
      items: failed.get(gate) ?? [],
    })),
  };
}

// ---- Creating (refused) ----

/**
 * DKT-151 G1: a new Release ticket, or a ticket retyped to Release, is refused;
 * the epic releases on itself. Existing Release tickets stay valid.
 */
export function refuseNewRelease(id?: string): never {
  throw new ToolError(
    'validation',
    `${id ? `${id} can't become a Release` : "A Release ticket can't be created"}: an epic releases on itself now (DKT-151). Put integrated journeys, deploy and smoke checks on the epic's own checklist and follow its gates on the epic's Release tab. For an intermediate deploy others wait on, create an Implementation ticket with rollout: true.`,
    {
      details: {
        fields: { type: 'Release tickets are no longer created' },
        ways_forward: ['epic_release_tab', 'rollout_implementation'],
      },
    },
  );
}

// ---- Keeping it ----

const epicOpen = (db: Db, epicId: string) => {
  const e = db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epicId) as
    { status: Status } | undefined;
  return !!e && OPEN.has(e.status);
};

const STAYS_WORDS = {
  cancel: 'canceled',
  archive: 'archived',
  move: 'moved out of its epic',
  retype: 'given another type',
} as const;

/**
 * A Release can be renamed but not removed while its epic is open: not
 * canceled, archived, moved to another epic or retyped. Canceling the epic
 * cancels it along with it.
 */
export function assertReleaseStays(
  db: Db,
  item: Pick<ItemRow, 'id' | 'type' | 'epic_id'>,
  change: keyof typeof STAYS_WORDS,
): void {
  if (item.type !== 'Release' || !item.epic_id || !epicOpen(db, item.epic_id)) return;
  throw new ToolError(
    'validation',
    `${item.id} is the Release of epic ${item.epic_id}, so it can't be ${STAYS_WORDS[change]} while the epic is open. Rename it if the name is wrong; to drop the epic, cancel the epic.`,
    { details: { epic: item.epic_id, release: item.id } },
  );
}

/**
 * Links between a Release and a ticket in its own epic: nothing inside the
 * epic depends on its Release, and it already depends on everything else.
 */
export function checkReleaseLink(db: Db, from: string, to: string): void {
  const rows = db.sqlite
    .prepare('SELECT id, type, epic_id FROM items WHERE id IN (?, ?)')
    .all(from, to) as { id: string; type: string; epic_id: string | null }[];
  const a = rows.find((r) => r.id === from);
  const b = rows.find((r) => r.id === to);
  if (!a || !b || !a.epic_id || a.epic_id !== b.epic_id) return;
  if (a.type === 'Release') {
    throw new ToolError(
      'validation',
      `${from} is the Release of epic ${a.epic_id}: nothing inside the epic depends on it. Link ${to} to the ticket it really waits for.`,
      { details: { release: from, epic: a.epic_id } },
    );
  }
  if (b.type === 'Release') {
    throw new ToolError(
      'validation',
      `${to} is the Release of epic ${b.epic_id}, so it already waits for ${from} and every other ticket in the epic. No link needed.`,
      { details: { release: to, epic: b.epic_id } },
    );
  }
}

// ---- Closing the epic ----

/**
 * The epic closes when its Release is done (decision 67), in the same write:
 * its lead run ends, and it moves to Done as the same caller. It stays open,
 * with a note, while human review items on the epic are undecided.
 */
export function closeEpicWithRelease(
  w: WriteContext,
  release: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  config: Config,
): InverseOp[] {
  const inverse: InverseOp[] = [];
  if (release.type !== 'Release' || !release.epic_id) return inverse;
  const epic = w.db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get(release.epic_id) as
    ItemRow | undefined;
  if (!epic || !OPEN.has(epic.status)) return inverse;
  const undecided = w.db.sqlite
    .prepare(
      "SELECT count(*) AS n FROM hr_items WHERE item_id = ? AND state IN ('declared', 'ready')",
    )
    .get(epic.id) as { n: number };
  if (undecided.n > 0) {
    w.warn(
      `Epic ${epic.id} stays open: ${undecided.n} human review item${undecided.n === 1 ? ' is' : 's are'} on it undecided. Its Release ${release.id} is done.`,
    );
    return inverse;
  }
  const lead = activeLead(w.db, epic.id);
  if (lead) {
    inverse.push(
      w.update('runs', lead.id, {
        state: 'finished',
        end_reason: 'finished',
        summary: `Closed ${epic.id} as Done with its Release ${release.id}`,
      }),
    );
    w.event({
      type: 'run.ended',
      summary: `Lead run finished: ${epic.id} closed with its Release`,
      item_id: epic.id,
      project_key: epic.project_key,
      data: { run_id: lead.id, end_reason: 'finished' },
      objects: [{ kind: 'run', id: lead.id }],
    });
    endChildrenForParent(w, lead.id);
  }
  const closeFields = {
    closed_by: w.actor.kind === 'owner' ? 'owner' : 'agent',
    closed_at: w.now,
  };
  inverse.push(
    ...(w.actor.kind === 'owner'
      ? ownerManualStatusMove(w, epic.id, 'done', config, closeFields)
      : [manualStatusMove(w, epic.id, 'done', closeFields)]),
  );
  w.event({
    type: 'item.status_changed',
    summary: `${epic.id} closed: its Release ${release.id} is done`,
    item_id: epic.id,
    project_key: epic.project_key,
    data: { status: { old: epic.status, new: 'done' }, release: release.id },
    objects: [{ kind: 'item', id: release.id }],
  });
  onItemClosed(w, config, epic.id, 'done');
  return inverse;
}

/**
 * Decision 67: an Exploration finishes with its findings, linked to the tickets
 * that use them. `findings` is the write-up (set_status reason, or the packet
 * summary); throws `validation` when it or the link is missing.
 */
export function assertExplorationFinish(
  db: Db,
  item: Pick<ItemRow, 'id' | 'type'>,
  findings: string | null | undefined,
): void {
  if (item.type !== 'Exploration') return;
  if (!findings?.trim()) {
    throw new ToolError(
      'validation',
      `${item.id} is an Exploration: it finishes with its findings. Pass reason: a short write-up with a recommendation.`,
      { details: { fields: { reason: 'the findings are required to close an Exploration' } } },
    );
  }
  const linked = db.sqlite
    .prepare(
      `SELECT 1 FROM links WHERE from_id = @id OR (type = 'relates' AND to_id = @id) LIMIT 1`,
    )
    .get({ id: item.id });
  if (!linked) {
    throw new ToolError(
      'validation',
      `Link ${item.id} to the tickets that use its findings first (link_items: blocks, or relates), then close it.`,
      { details: { reason: 'findings_unlinked' } },
    );
  }
}
