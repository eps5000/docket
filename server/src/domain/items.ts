/**
 * Items: create, edit, status transitions, labels and the owner's field and text edits (BUILD_SPEC §5.1; decision 22): the `items` service.
 *
 * US1 (T070) implements create, update (patch semantics, labels, dates with
 * `dates_set_by`), `set_status` with its guards, and `get_item`. US7 (T125)
 * adds the owner's `PATCH` (priority, the Inbox/Planning/Ready moves, and
 * inline text edits with the same limits, secret check and conflict
 * handling as agents, undoable; decision 22), `upsert_label`, and the label
 * page's *Move N to Ready*. US11 (T100) adds `Item.resume` and each run's
 * workspace (with its derived state) and `resume_ready`.
 */
import {
  OPEN_STATUSES,
  aliasNote,
  resolveType,
  type ItemTypeInput,
  ToolError,
  missingText,
  type ItemSummary,
  type ItemText,
  type ItemView,
  type StatusWarning,
  type Status,
} from '@docket/shared';
import { evaluate } from './workflow/engine.js';
import { workflowPrFacts } from './workflow/facts.js';
import {
  applyTransitions,
  assertEngineOwnedStatusMove,
  engineWrites,
  ownerStatusPinFields,
  ownerManualStatusMove,
  reconcileEpicReady,
  assertEpicReadyChildren,
} from './workflow/transitions.js';
import { manualStatusMove } from './workflow/transitions.js';
import { assertBugRegressionDone, assertBugRegressionReady } from './bug-regression.js';
import { ESTIMATED_TYPES, checkEstimate, estimateView } from './estimate.js';
import { assertDefinitionReleaseClear } from './workflow/release-refusal.js';
import {
  type DeliveryReceipt,
  type In,
  type ItemsService,
  type ReadContext,
  type ServiceDeps,
} from './contracts.js';
import { sessionFingerprint, setEpicProducer } from './epic-producer.js';
import { LEASE_EXPIRED_SUMMARY, assertNoItemsLeft, recordExit } from './exit-reports.js';
import { allocateItemId, newId } from './ids.js';
import { assertCrossEpicTicketBoundary, assertTicketMoveKeepsEpicBoundary } from './links.js';
import {
  assertAcceptanceKept,
  moveAcceptance,
  ownerSnapshot,
  readySnapshot,
  type MovedAcceptance,
} from './ready-acceptance.js';
import { RecoveryReader } from './recovery-model.js';
import { decidedPacketAwaitsMerge } from './review-merge.js';
import { assertReviewDestinationCanClose } from './review-transfer-guard.js';
import {
  BlockIndex,
  EVENT_COLUMNS,
  EVENT_FROM,
  activeLead,
  actorName,
  addedBy,
  assertCallerRun,
  callerName,
  checksOf,
  eventRow,
  leaseExpired,
  ms,
  requireItem,
  summarize,
  summaryOf,
  windowsOf,
  workStepsOf,
  type ItemRow,
  type RunRow,
  type StoredEvent,
} from './model.js';
import { inScopeOf } from './decisions.js';
import { canDeliverAnswer } from './messages.js';
import { assertDesignCleared } from './design-review.js';
import { activeSessionOf } from './onboarding-tag.js';
import {
  HoldRefusal,
  assertReadyGate,
  hasDeclared,
  onItemClosed,
  settleUndeclared,
} from './shared-changes.js';
import type { InverseOp, WriteContext } from './write.js';
import type { Db } from '../db/client.js';
import { choiceField } from './question-form.js';
import { addReportedBranch } from './radar.js';
import { producerHold } from './run-activity.js';
import { splitItem } from './split.js';
import { declaredOwnerSteps, ownerStepsOf } from './owner-step-requirements.js';
import {
  approveGaps,
  assertGapsApproved,
  clearApproval,
  editGaps,
  gapsCleared,
  gapsOf,
  knownGapsView,
  openGaps,
  assertTicketStartAllowed,
  type StoredGaps,
} from './epic-readiness.js';
import {
  assertExplorationFinish,
  assertReleaseClear,
  assertReleaseStays,
  checkReleaseLink,
  closeEpicWithRelease,
  refuseNewRelease,
  releaseOf,
  releaseTicketOf,
} from './release.js';
import { typeInfoOf } from './ticket-types.js';
import { clearShaping, markIfUnshaped, ownerShapingRequest } from './shaping.js';
import { assertEpicTriaged, setMidflightReason } from './midflight.js';
import {
  assertKnockOnsReady,
  assertNoCrossEpicTicketLinks,
  assertReadyAllowed,
  midflightStatus,
} from './readiness.js';
import { assertEpicPlanningReady } from './epic-planning.js';
import { setPostmortem } from './postmortem.js';
import { postmortemEligibility } from './workflow/postmortem-eligibility.js';
import { endChildrenForPlanningReset, endLeadForOwner } from './runs.js';
import { endChildrenForParent } from './run-children.js';

/** Fields that write their own event: sent alone, they write no `item.updated`. */
const OWN_EVENT_FIELDS = new Set(['midflight_reason', 'midflight_note', 'postmortem']);

const knownGapsField = (raw: unknown) => {
  const view = knownGapsView(raw);
  return view ? { known_gaps: view } : {};
};

/** Decision 42: `producer_hold`, only while the story is between workers. */
function holdField(db: Db, id: string, openRuns: number) {
  if (openRuns > 0) return {};
  const hold = producerHold(db, id);
  return hold
    ? {
        producer_hold: {
          producer: hold.producer,
          until: hold.until,
          last_worker: hold.last_worker,
        },
      }
    : {};
}

/** The moves `set_status` allows from each status (BUILD_SPEC §5.1). Review is entered by submit_packet. */
export const ALLOWED_MOVES: Record<Status, Status[]> = {
  inbox: ['planning', 'canceled'],
  planning: ['ready', 'canceled'],
  ready: ['planning', 'progress', 'canceled'],
  progress: ['ready', 'done', 'canceled'],
  review: ['progress', 'done', 'canceled'],
  done: ['progress'],
  canceled: [],
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (ids: string[]) => ids.join(', ');
const OPEN_SET: ReadonlySet<Status> = new Set(OPEN_STATUSES);

/** The owner's status moves on `PATCH /api/items/:id` (UI_SPEC §6.3 contextual actions). */
const OWNER_MOVES: Partial<Record<Status, Status[]>> = {
  inbox: ['planning'],
  planning: ['ready'],
  ready: ['planning'],
  progress: ['planning'],
  review: ['planning'],
};

/** How Activity names the fields the owner edits inline ("You edited the outcome"). */
const TEXT_NAMES = {
  title: 'title',
  description_md: 'description',
  outcome_md: 'outcome',
  acceptance: 'acceptance criteria',
} as const;

/** "a", "a and b", "a, b and c". */
const joinWords = (words: string[]) =>
  words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)!}`;

export function createItemsService(deps: ServiceDeps): ItemsService {
  // Only the item-page owner PATCH may attach the DKT-331 status-only Undo
  // marker. The same write context can contain engine status events.
  const ownerItemPageDonePatch = new WeakSet<WriteContext>();
  const windows = () => windowsOf(deps.config);
  const summary = (w: { db: WriteContext['db']; now: string }, id: string): ItemSummary =>
    summaryOf({ db: w.db, windows: windows(), now: w.now }, id);

  // ---- Labels and acceptance ----

  function labelId(w: WriteContext, project: string, name: string, created: string[]): string {
    const row = w.db.sqlite
      .prepare('SELECT id FROM labels WHERE project_key = ? AND name = ?')
      .get(project, name) as { id: string } | undefined;
    if (row) return row.id;
    const id = newId('lbl', ms(w.now));
    w.insert('labels', { id, project_key: project, name, brief_md: '' });
    created.push(name);
    return id;
  }

  function currentLabels(w: WriteContext, itemId: string): string[] {
    return (
      w.db.sqlite
        .prepare(
          'SELECT l.name FROM item_labels il JOIN labels l ON l.id = il.label_id WHERE il.item_id = ? ORDER BY l.name',
        )
        .all(itemId) as { name: string }[]
    ).map((r) => r.name);
  }

  function setLabels(
    w: WriteContext,
    item: { id: string; project_key: string },
    names: string[],
  ): string[] {
    const created: string[] = [];
    const want = [...new Set(names)].sort();
    const have = currentLabels(w, item.id);
    for (const name of have.filter((n) => !want.includes(n))) {
      const link = w.db.sqlite
        .prepare(
          'SELECT il.id FROM item_labels il JOIN labels l ON l.id = il.label_id WHERE il.item_id = ? AND l.name = ?',
        )
        .get(item.id, name) as { id: string };
      w.remove('item_labels', link.id);
    }
    for (const name of want.filter((n) => !have.includes(n))) {
      w.insert('item_labels', {
        id: newId('il', ms(w.now)),
        item_id: item.id,
        label_id: labelId(w, item.project_key, name, created),
      });
    }
    return created;
  }

  function setAcceptance(w: WriteContext, itemId: string, texts: string[]): void {
    for (const row of w.db.sqlite
      .prepare('SELECT id FROM acceptance_criteria WHERE item_id = ?')
      .all(itemId) as { id: string }[]) {
      w.remove('acceptance_criteria', row.id);
    }
    texts.forEach((text, position) => {
      w.insert('acceptance_criteria', {
        id: newId('ac', ms(w.now)),
        item_id: itemId,
        position,
        text,
      });
    });
  }

  function acceptanceOf(db: WriteContext['db'], itemId: string): string[] {
    return (
      db.sqlite
        .prepare('SELECT text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id')
        .all(itemId) as { text: string }[]
    ).map((r) => r.text);
  }

  /** An epic reference must be an Epic in the same project, and an epic can't have an epic. */
  function checkEpic(
    w: WriteContext,
    epic: string,
    item: { id?: string; project: string; type: string },
  ): void {
    if (item.type === 'Epic') {
      throw new ToolError(
        'validation',
        'An Epic cannot belong to another epic. Leave epic out for an Epic.',
        {
          details: { fields: { epic: 'not allowed on an Epic' } },
        },
      );
    }
    if (epic === item.id) {
      throw new ToolError(
        'validation',
        'An item cannot be its own epic. Pass an Epic in the same project.',
        {
          details: { fields: { epic: 'is the item itself' } },
        },
      );
    }
    const row = w.db.sqlite
      .prepare('SELECT type, project_key FROM items WHERE id = ?')
      .get(epic) as { type: string; project_key: string } | undefined;
    if (!row || row.type !== 'Epic' || row.project_key !== item.project) {
      throw new ToolError(
        'validation',
        `${epic} is not an Epic in ${item.project}. Pass an Epic from the same project (search_items type ["Epic"]).`,
        { details: { fields: { epic: 'must be an Epic in the same project' } } },
      );
    }
  }

  function checkDates(start: string | null | undefined, end: string | null | undefined): void {
    if (start && end && start > end) {
      throw new ToolError(
        'validation',
        `planned_start ${start} is after planned_end ${end}. Swap or fix the dates.`,
        {
          details: { fields: { planned_start: 'is after planned_end' } },
        },
      );
    }
  }

  // ---- Status ----

  /** May the caller act on the claim `lead` holds? Its own run, or the same agent client (FR-027). */
  const ownsLead = (w: WriteContext, lead: RunRow) =>
    w.actor.kind !== 'agent' || w.actor.run_id === lead.id || w.actor.client === lead.client;

  function refuse(
    id: string,
    from: Status,
    to: Status,
    extra: Record<string, unknown> = {},
    message?: string,
  ): never {
    const allowed = ALLOWED_MOVES[from];
    const hint =
      to === 'review' && from === 'progress'
        ? 'Hand off for review with submit_packet.'
        : allowed.length > 0
          ? `Allowed moves: ${allowed.join(', ')}.`
          : `${from} is final; nothing moves out of it.`;
    throw new ToolError(
      'validation',
      message ?? `Can't move ${id} from ${from} to ${to}. ${hint}`,
      { details: { allowed, ...extra } },
    );
  }

  /**
   * Decision 67: a type or rollout change from `update_item` or the owner's
   * edit, as columns to set and what changed. Story and Task mean
   * Implementation (with a note in the reply). Setting the type clears an
   * inferred mark, even when it stays the same.
   */
  function typeChange(
    w: WriteContext,
    before: ItemRow,
    input: {
      type?: ItemTypeInput | undefined;
      rollout?: boolean | undefined;
      epic?: string | null | undefined;
    },
  ): {
    set: Record<string, unknown>;
    changed: Record<string, { old: unknown; new: unknown }>;
  } {
    const set: Record<string, unknown> = {};
    const changed: Record<string, { old: unknown; new: unknown }> = {};
    const info = typeInfoOf(before.type_info);
    let type = before.type;
    if (input.type !== undefined) {
      const resolved = resolveType(input.type);
      if (resolved.alias) w.warn(aliasNote(resolved.alias, before.id));
      type = resolved.type;
      if ((type === 'Epic') !== (before.type === 'Epic')) {
        throw new ToolError(
          'validation',
          before.type === 'Epic'
            ? `${before.id} is an Epic and stays one: its tickets belong to it.`
            : `${before.id} can't become an Epic. Create an Epic and move tickets into it with update_item epic.`,
          { details: { fields: { type: 'an Epic stays an Epic' } } },
        );
      }
      if (before.type === 'Release' && type !== 'Release') {
        assertReleaseStays(w.db, before, 'retype');
      }
      // DKT-151 G1: no new Release tickets; the epic releases on itself.
      if (type === 'Release' && before.type !== 'Release') refuseNewRelease(before.id);
      if (type !== before.type || info?.inferred) {
        set.type = type;
        if (type === 'Bug' && before.type !== 'Bug') set.regression_gate = true;
        // DKT-365: a ticket becoming Implementation or Bug before Ready needs an estimate.
        if (
          ESTIMATED_TYPES.has(type) &&
          !ESTIMATED_TYPES.has(before.type) &&
          (before.status === 'inbox' || before.status === 'planning')
        )
          set.estimate_gate = true;
        set.type_info = info?.original ? { original: info.original } : null;
        changed.type = {
          old: info?.inferred ? `${before.type} (inferred)` : before.type,
          new: type,
        };
      }
    }
    if (input.rollout === true && type !== 'Implementation') {
      throw new ToolError(
        'validation',
        `Only an Implementation ticket can be a rollout; ${before.id} is ${type === 'Epic' ? 'an Epic' : 'a ' + type}.`,
        { details: { fields: { rollout: 'Implementation only' } } },
      );
    }
    const rollout = type === 'Implementation' ? (input.rollout ?? Boolean(before.rollout)) : false;
    if (rollout !== Boolean(before.rollout)) {
      set.rollout = rollout;
      changed.rollout = { old: Boolean(before.rollout), new: rollout };
    }
    return { set, changed };
  }

  /** Decision 67: canceling an epic cancels its open Release with it. */
  function cancelReleaseWith(w: WriteContext, epic: ItemRow, who: string): void {
    const release = releaseOf(w.db, epic.id);
    if (!release || release.status === 'done' || release.status === 'canceled') return;
    if (w.actor.kind === 'owner') ownerManualStatusMove(w, release.id, 'canceled', deps.config);
    else manualStatusMove(w, release.id, 'canceled');
    w.event({
      type: 'item.status_changed',
      summary: `${who} canceled ${release.id} with its epic ${epic.id}`,
      item_id: release.id,
      project_key: epic.project_key,
      data: {
        status: { old: release.status, new: 'canceled' },
        reason: `epic ${epic.id} canceled`,
      },
    });
    onItemClosed(w, release.id, 'canceled');
  }

  function openChildren(db: WriteContext['db'], epic: string): string[] {
    return (
      db.sqlite
        .prepare(
          "SELECT id FROM items WHERE epic_id = ? AND status NOT IN ('done', 'canceled') ORDER BY project_key, CAST(substr(id, instr(id, '-') + 1) AS INTEGER)",
        )
        .all(epic) as { id: string }[]
    ).map((r) => r.id);
  }

  /** `create_item` with `split_from` (decision 48): the rest of the call describes the new ticket. */
  function splitFromCreate(
    w: WriteContext,
    input: In<'create_item'>,
    from: NonNullable<In<'create_item'>['split_from']>,
  ): ItemSummary {
    const source = requireItem(w.db, from.id);
    if (input.project !== source.project_key) {
      throw new ToolError(
        'validation',
        `A split stays in ${source.project_key}. Pass project ${source.project_key}.`,
        { details: { fields: { project: 'must be the original ticket project' } } },
      );
    }
    const splitType = resolveType(input.type);
    // DKT-151 G1: a split never makes a Release; the refusal names the way forward.
    if (splitType.type === 'Release') refuseNewRelease();
    if (splitType.type === 'Epic') {
      throw new ToolError(
        'validation',
        'A split creates an Exploration, Design, Implementation or Bug ticket.',
        { details: { fields: { type: `must not be ${splitType.type}` } } },
      );
    }
    if (input.epic !== undefined && input.epic !== source.epic_id) {
      throw new ToolError('validation', "A split keeps the original's epic. Leave epic out.", {
        details: { fields: { epic: 'a split keeps the epic' } },
      });
    }
    for (const field of ['labels', 'blocked_by', 'acceptance'] as const) {
      if (input[field] !== undefined) {
        const hint =
          field === 'labels'
            ? "A split keeps the original's labels; change them afterwards with update_item."
            : field === 'blocked_by'
              ? 'In a split, choose blockers with split_from.also.'
              : 'In a split, acceptance comes from split_from.move and copy.';
        throw new ToolError('validation', hint, {
          details: { fields: { [field]: 'not with split_from' } },
        });
      }
    }
    checkDates(input.planned_start, input.planned_end);
    const carried = (from.also ?? []).filter((a) => a.kind === 'part');
    if (input.shared === 'none' && carried.length > 0) {
      throw new ToolError(
        'validation',
        "This split carries shared parts, so it can't declare none. Leave shared out, or list more parts in it.",
        { details: { fields: { shared: "not 'none' with parts in split_from.also" } } },
      );
    }
    const split = splitItem(w, deps.services().links, (id) => summary(w, id), {
      ...from,
      type: splitType.type,
      title: input.title,
      description_md: input.description_md,
      outcome_md: input.outcome_md,
      priority: input.priority,
      status: input.status,
      planned_start: input.planned_start,
      planned_end: input.planned_end,
      effort: input.effort,
    }).item;
    // Decision 65: the parts named in `shared` join the carried ones.
    if (input.shared !== undefined) {
      const keep = (
        w.db.sqlite
          .prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?')
          .all(split.id) as { part_key: string }[]
      ).map((r) => r.part_key);
      declareOnCreate(w, split.id, input.shared, keep);
    }
    if (splitType.alias) w.warn(aliasNote(splitType.alias, split.id));
    return shapedSummary(w, split.id);
  }

  /**
   * Decision 65: `create_item shared`, as `declare_shared_changes` would take
   * it. A key that isn't registered is registered with it; `keep` holds the
   * declarations a split already carried, kept as they are.
   */
  function declareOnCreate(
    w: WriteContext,
    id: string,
    shared: 'none' | string[],
    keep: string[] = [],
  ): void {
    const shared_ = deps.services().sharedChanges;
    if (shared === 'none') {
      shared_.declare(w, { id, none: true } as In<'declare_shared_changes'>);
      return;
    }
    const carried = w.db.sqlite
      .prepare(
        'SELECT part_key, change, note, design_impact, design_note, disputed FROM item_shared_changes WHERE item_id = ?',
      )
      .all(id) as {
      part_key: string;
      change: string;
      note: string | null;
      design_impact: string;
      design_note: string | null;
      disputed: number;
    }[];
    const changes = [
      ...carried.map((c) => ({
        part: c.part_key,
        change: c.change,
        ...(c.note ? { note: c.note } : {}),
        design_impact: c.design_impact,
        ...(c.design_note ? { design_note: c.design_note } : {}),
        disputed: c.disputed === 1,
      })),
      ...shared.filter((k) => !keep.includes(k)).map((part) => ({ part, change: 'change' })),
    ];
    shared_.declare(w, {
      id,
      changes,
      new_parts: shared.map((key) => ({ key })),
    } as In<'declare_shared_changes'>);
  }

  /** The new ticket's summary, marked Needs shaping when an agent left it unshaped. */
  function shapedSummary(w: WriteContext, id: string): ItemSummary {
    markIfUnshaped(w, id);
    return summary(w, id);
  }

  return {
    create(w, input) {
      if (input.split_from) return splitFromCreate(w, input, input.split_from);
      assertCallerRun(w.db, w.actor, w.now);
      const project = w.db.sqlite
        .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(input.project) as { key: string } | undefined;
      if (!project) {
        throw new ToolError(
          'not_found',
          `No project ${input.project}. Check the key with list_projects.`,
        );
      }
      // Decision 67: Story and Task are stored as Implementation, with a note.
      const { type, alias } = resolveType(input.type);
      if (input.epic) checkEpic(w, input.epic, { project: input.project, type });
      // DKT-151 G1: no new Release tickets; the epic releases on itself.
      if (type === 'Release') refuseNewRelease();
      if (input.rollout && type !== 'Implementation') {
        throw new ToolError('validation', 'Only an Implementation ticket can be a rollout.', {
          details: { fields: { rollout: 'Implementation only' } },
        });
      }
      checkDates(input.planned_start, input.planned_end);
      const blockers = [...new Set(input.blocked_by ?? [])];
      for (const b of blockers) {
        if (!w.get('items', b))
          throw new ToolError('not_found', `No item ${b}. Check the ID with search_items.`);
      }
      const id = allocateItemId(w.db.sqlite, input.project);
      const who = callerName(w.db, w.actor);
      // DKT-60 FR-307: an agent's ticket into a started epic waits in Inbox for triage.
      const status = midflightStatus(w, input.epic, input.status);
      const dated = input.planned_start !== undefined || input.planned_end !== undefined;
      w.insert('items', {
        id,
        project_key: input.project,
        type,
        rollout: input.rollout === true,
        title: input.title,
        description_md: input.description_md ?? '',
        outcome_md: input.outcome_md ?? '',
        status,
        regression_gate: type === 'Bug',
        estimate_gate: ESTIMATED_TYPES.has(type),
        ...(input.estimate
          ? {
              estimate: JSON.stringify(checkEstimate(input.estimate)),
              estimate_set_by: who,
              estimate_set_at: w.now,
            }
          : {}),
        priority: input.priority ?? 2,
        epic_id: input.epic ?? null,
        planned_start: input.planned_start ?? null,
        planned_end: input.planned_end ?? null,
        dates_set_by: dated ? who : null,
        dates_set_at: dated ? w.now : null,
        effort: input.effort ?? null,
        imported: false,
      });
      if (input.acceptance?.length) setAcceptance(w, id, input.acceptance);
      const createdLabels = input.labels?.length
        ? setLabels(w, { id, project_key: input.project }, input.labels)
        : [];
      w.event({
        type: 'item.created',
        summary: `${who} created ${type.toLowerCase()} ${id} ${input.title}`,
        item_id: id,
        project_key: input.project,
        data: {
          status,
          labels_created: createdLabels,
          ...(w.actor.session_id
            ? { creator_session: sessionFingerprint(w.actor.session_id) }
            : {}),
        },
      });
      if (alias) w.warn(aliasNote(alias, id));
      for (const blocker of blockers) {
        assertCrossEpicTicketBoundary(requireItem(w.db, blocker), requireItem(w.db, id));
        checkReleaseLink(w.db, blocker, id);
        const linkId = newId('lnk', ms(w.now));
        w.insert('links', {
          id: linkId,
          from_id: blocker,
          to_id: id,
          type: 'blocks',
          created_by: who,
        });
        w.event({
          type: 'link.added',
          summary: `${blocker} blocks ${id}`,
          item_id: id,
          project_key: input.project,
          data: { link_id: linkId, from: blocker, to: id, type: 'blocks' },
          objects: [
            { kind: 'item', id: blocker },
            { kind: 'link', id: linkId },
          ],
        });
      }
      // Decision 65: declared on creation, or Needs shaping.
      if (input.shared !== undefined) declareOnCreate(w, id, input.shared);
      return shapedSummary(w, id);
    },

    split(w, input) {
      return splitItem(w, deps.services().links, (id) => summary(w, id), input);
    },

    update(w, input) {
      const before = w.checkVersion(
        'items',
        input.id,
        input.expected_version,
      ) as unknown as ItemRow;
      requireItem(w.db, input.id);
      assertCallerRun(w.db, w.actor, w.now);
      // DKT-60 slice 1 (contract DKT-63): `producer` is DKT-68's (epic-producer.ts).
      if (input.producer !== undefined)
        setEpicProducer(w, { id: input.id, producer: input.producer });
      const set: Record<string, unknown> = {};
      const changed: Record<string, { old: unknown; new: unknown }> = {};
      const field = (key: keyof ItemRow, value: unknown) => {
        if (value === undefined) return;
        set[key] = value;
        if (before[key] !== value) changed[key] = { old: before[key], new: value };
      };
      field('title', input.title);
      field('description_md', input.description_md);
      field('outcome_md', input.outcome_md);
      field('priority', input.priority);
      if (input.epic !== undefined) {
        if (input.epic !== null)
          checkEpic(w, input.epic, {
            id: before.id,
            project: before.project_key,
            type: before.type,
          });
        assertTicketMoveKeepsEpicBoundary(w.db, before, input.epic);
        field('epic_id', input.epic);
      }
      if (input.effort !== undefined) field('effort', input.effort);
      if (input.estimate !== undefined) {
        // DKT-365: bookkeeping like effort; never a readiness or scope change.
        const next = JSON.stringify(checkEstimate(input.estimate));
        if (next !== before.estimate) {
          set.estimate = next;
          set.estimate_set_by = callerName(w.db, w.actor);
          set.estimate_set_at = w.now;
          changed.estimate = {
            old: before.estimate ? JSON.parse(before.estimate) : null,
            new: JSON.parse(next),
          };
        }
      }
      // Decision 67: a Release stays in its epic while the epic is open.
      if (input.epic !== undefined && input.epic !== before.epic_id) {
        assertReleaseStays(w.db, before, 'move');
      }
      const typed = typeChange(w, before, input);
      Object.assign(set, typed.set);
      Object.assign(changed, typed.changed);
      if (input.planned_start !== undefined || input.planned_end !== undefined) {
        const start =
          input.planned_start !== undefined ? input.planned_start : before.planned_start;
        const end = input.planned_end !== undefined ? input.planned_end : before.planned_end;
        checkDates(start, end);
        field('planned_start', input.planned_start);
        field('planned_end', input.planned_end);
        set.dates_set_by = callerName(w.db, w.actor);
        set.dates_set_at = w.now;
      }
      let labelsCreated: string[] = [];
      const labelsTouched =
        input.labels !== undefined ||
        input.add_labels !== undefined ||
        input.remove_labels !== undefined;
      if (labelsTouched) {
        const old = currentLabels(w, before.id);
        let next = input.labels ?? old;
        next = [...next, ...(input.add_labels ?? [])].filter(
          (n) => !(input.remove_labels ?? []).includes(n),
        );
        labelsCreated = setLabels(w, before, next);
        const now = currentLabels(w, before.id);
        if (now.join(',') !== old.join(',')) changed.labels = { old, new: now };
      }
      // DKT-60 FR-109, FR-110: lines stored at Ready are kept, or moved with move_acceptance.
      let moved: MovedAcceptance | null = null;
      if (input.move_acceptance !== undefined) {
        if (input.acceptance !== undefined) {
          throw new ToolError(
            'validation',
            'Send move_acceptance or acceptance, not both: move the lines first, then edit.',
            { details: { fields: { move_acceptance: 'not with acceptance' } } },
          );
        }
        moved = moveAcceptance(w, before, input.move_acceptance);
        Object.assign(set, moved.set);
        changed.acceptance = moved.changed;
      }
      if (input.acceptance !== undefined) {
        assertAcceptanceKept(w.db, w.actor, before.id, input.acceptance);
        const old = acceptanceOf(w.db, before.id);
        setAcceptance(w, before.id, input.acceptance);
        if (old.join('\n') !== input.acceptance.join('\n'))
          changed.acceptance = { old, new: input.acceptance };
      }
      // Decision 58: what implementation will settle, and how each one was.
      if (input.known_gaps !== undefined) {
        const was = gapsOf(w.db, before.id);
        const edit = editGaps(w, before, input.known_gaps);
        if (edit.changed) {
          set.known_gaps = edit.value;
          const brief = (g: StoredGaps | null) =>
            (g?.gaps ?? []).map((x) => ({
              gap: x.gap,
              reason: x.reason,
              settlement_plan: x.settlement_plan,
              settled: x.settled,
              approved: x.approved,
              added_by: x.added_by,
              added_at: x.added_at,
            }));
          changed.known_gaps = { old: brief(was), new: brief(edit.value) };
        }
      }
      if (input.owner_steps_reason !== undefined && input.owner_steps === undefined) {
        throw new ToolError(
          'validation',
          'owner_steps_reason needs owner_steps in the same update.',
        );
      }
      if (input.owner_steps !== undefined) {
        if (before.status === 'done' || before.status === 'canceled') {
          throw new ToolError(
            'validation',
            `${before.id} is closed; reopen it before changing owner steps.`,
          );
        }
        const old = declaredOwnerSteps(before);
        const next = input.owner_steps;
        const keys = next.map((step) => `${step.kind}:${step.target}`);
        if (new Set(keys).size !== keys.length)
          throw new ToolError('validation', 'Each owner step kind and target may appear once.');
        if (before.status !== 'inbox' && before.status !== 'planning') {
          if (!input.owner_steps_reason)
            throw new ToolError(
              'validation',
              'Give owner_steps_reason for a new owner step after Planning; existing steps stay protected.',
            );
          if (
            old.some(
              (step, index) =>
                step.kind !== next[index]?.kind ||
                step.target !== next[index]?.target ||
                step.text !== next[index]?.text,
            )
          )
            throw new ToolError(
              'validation',
              'Existing owner steps cannot be changed or removed after Planning; append a new step with a reason.',
            );
        }
        const by = callerName(w.db, w.actor);
        const stored = next.map((step) => {
          const prior = old.find(
            (row) => row.kind === step.kind && row.target === step.target && row.text === step.text,
          );
          return (
            prior ?? { ...step, source: 'declared' as const, declared_by: by, declared_at: w.now }
          );
        });
        const raw = JSON.stringify(stored);
        if (raw !== (before.owner_steps ?? '')) {
          set.owner_steps = raw;
          changed.owner_steps = { old, new: stored };
        }
      }
      const sent = Object.keys(input).filter(
        (k) => !['id', 'expected_version', 'run_id'].includes(k),
      );
      if (sent.length === 0) {
        throw new ToolError('validation', 'Nothing to update: send at least one field to change.', {
          details: { fields: {} },
        });
      }
      // DKT-60 FR-401: why it joined a started epic, with its own event.
      // A move must be recorded before the mid-flight lookup can see the new
      // epic and its join event. Both writes remain in this transaction.
      const reasonAfterEpicMove =
        changed.epic_id !== undefined &&
        (input.midflight_reason !== undefined || input.midflight_note !== undefined);
      let midflightSeq =
        !reasonAfterEpicMove &&
        (input.midflight_reason !== undefined || input.midflight_note !== undefined)
          ? setMidflightReason(w, before, input)
          : null;
      // DKT-60 FR-403: an epic's postmortem, as rows with its own event.
      const postmortemGate =
        input.postmortem !== undefined
          ? postmortemEligibility(w.db, before.id, w.now, deps.config)
          : null;
      const postmortemSeq = postmortemGate
        ? setPostmortem(w, before, input.postmortem, postmortemGate)
        : null;
      const pendingPostmortemSeq = postmortemGate?.reconcileAfterWrite ? postmortemSeq : null;
      if (sent.every((k) => OWN_EVENT_FIELDS.has(k))) {
        if (midflightSeq || pendingPostmortemSeq)
          applyTransitions(
            w,
            [before.id],
            { event_seq: pendingPostmortemSeq ?? midflightSeq! },
            w.now,
            deps.config,
          );
        return summary(w, before.id);
      }
      w.update('items', before.id, set);
      const names = Object.keys(changed).map((k) => (k === 'epic_id' ? 'epic' : k));
      // Decision 64: an open bug leaving its epic no longer holds that epic's release; say so.
      const bugLeft =
        before.type === 'Bug' && before.epic_id && changed.epic_id && OPEN_SET.has(before.status)
          ? ` (bug left ${before.epic_id}${input.epic ? ` for ${input.epic}` : ''}, so it no longer holds ${before.epic_id}'s release)`
          : '';
      const updatedSeq = w.event({
        type: 'item.updated',
        summary: `${callerName(w.db, w.actor)} updated ${before.id}: ${names.length > 0 ? names.join(', ') : 'no changes'}${bugLeft}${moved ? ` (${moved.data.lines.length} moved to ${moved.data.to})` : ''}`,
        item_id: before.id,
        project_key: before.project_key,
        data: {
          changed,
          labels_created: labelsCreated,
          ...(input.owner_steps_reason ? { owner_steps_reason: input.owner_steps_reason } : {}),
          ...(moved ? { moved_acceptance: moved.data } : {}),
        },
      });
      if (reasonAfterEpicMove)
        midflightSeq = setMidflightReason(w, requireItem(w.db, before.id), input);
      const affectedEpics = changed.epic_id
        ? [before.epic_id, input.epic]
            .filter((id): id is string => !!id)
            .filter((id) => ['progress', 'review'].includes(requireItem(w.db, id).status))
        : [];
      if (midflightSeq || pendingPostmortemSeq || affectedEpics.length > 0)
        applyTransitions(
          w,
          [...affectedEpics, ...(midflightSeq || pendingPostmortemSeq ? [before.id] : [])],
          { event_seq: updatedSeq },
          w.now,
          deps.config,
        );
      return summary(w, before.id);
    },

    ownerPatch(w, input) {
      const before = requireItem(w.db, input.id);
      if (before.version !== input.expected_version) staleEdit(w, before, input);
      if (input.status === 'done') {
        if (before.type !== 'Bug' && before.type !== 'Epic')
          throw new ToolError(
            'validation',
            'Only a Bug or Epic can close through the item-page status move.',
          );
        const extra = Object.keys(input).filter(
          (key) => !['id', 'expected_version', 'status', 'override_reason'].includes(key),
        );
        if (extra.length)
          throw new ToolError('validation', 'Close the item separately from other edits.');
        ownerItemPageDonePatch.add(w);
        try {
          deps.services().items.setStatus(w, {
            id: before.id,
            status: 'done',
            expected_version: input.expected_version,
            override_reason: input.override_reason,
          });
        } finally {
          ownerItemPageDonePatch.delete(w);
        }
        return itemText(w, before.id);
      }
      // DKT-60 FR-112 (contract DKT-63): the owner's set or clear is DKT-68's (epic-producer.ts).
      if (input.producer !== undefined)
        setEpicProducer(w, { id: input.id, producer: input.producer });
      const set: Record<string, unknown> = {};
      const changed: Record<string, { old: unknown; new: unknown }> = {};
      const inverse: InverseOp[] = [];
      const texts: string[] = [];
      for (const key of ['title', 'description_md', 'outcome_md'] as const) {
        const value = input[key];
        if (value === undefined || value === before[key]) continue;
        set[key] = value;
        changed[key] = { old: before[key], new: value };
      }
      if (input.priority !== undefined && input.priority !== before.priority) {
        set.priority = input.priority;
        changed.priority = { old: before.priority, new: input.priority };
      }
      // Decision 67: the type (clearing an inferred mark) and the rollout marker.
      const typed = typeChange(w, before, input);
      Object.assign(set, typed.set);
      Object.assign(changed, typed.changed);
      // Decision 65: asking for shaping goes on its own, never with a move.
      if (input.request_shaping && input.status !== undefined) {
        throw new ToolError('validation', 'Ask for shaping without moving the ticket.', {
          details: { fields: { request_shaping: 'not with status' } },
        });
      }
      let move: { from: Status; to: Status } | null = null;
      let pinOnly = false;
      if (input.status !== undefined && input.status !== before.status) {
        const from = before.status;
        const to = input.status;
        const ok =
          (from === 'inbox' && to === 'planning') ||
          (from === 'planning' && to === 'ready') ||
          ((['ready', 'progress', 'review'] as Status[]).includes(from) && to === 'planning');
        if (!ok) {
          throw new ToolError(
            'validation',
            `${before.id} is ${from}; here you can move Inbox items to Planning, Planning items to Ready, and Ready, In progress or Review items back to Planning.`,
            { details: { status: from, allowed: OWNER_MOVES[from] ?? [] } },
          );
        }
        // The Ready gate (decision 36): undeclared items need the owner's reason.
        if (to === 'ready' && before.type === 'Epic')
          assertEpicPlanningReady(w, before, {
            skipKnockOns: !!input.override_reason,
            enginePlanning: engineWrites(deps.config, 'planning'),
          });
        if (to === 'ready' && before.type === 'Epic')
          assertEpicReadyChildren(w, before.id, { skipKnockOns: !!input.override_reason });
        if (to === 'ready' && before.type !== 'Epic' && !input.override_reason)
          assertReadyGate(w.db, before, true);
        if (to === 'ready' && before.type !== 'Epic' && !input.override_reason)
          assertKnockOnsReady(w.db, [before], 'ready', undefined, true);
        // Decision 58: open known gaps move to Ready only with the owner's approval.
        if (to === 'ready' && !gapsCleared(gapsOf(w.db, before.id))) {
          if (!input.approve_gaps) {
            const open = openGaps(gapsOf(w.db, before.id));
            throw new ToolError(
              'validation',
              `${before.id} has ${open.length} open known gap${open.length === 1 ? '' : 's'}. Approve ${open.length === 1 ? 'it' : 'them'} to move it to Ready, or shape ${open.length === 1 ? 'it' : 'them'} first.`,
              { details: { known_gaps: open.map((g) => g.gap), approve: 'approve_gaps' } },
            );
          }
          approveGaps(w, deps, before, { via: 'item_page', move: false });
        }
        if (to === 'planning') Object.assign(set, clearApproval(w.db, before.id));
        if (to === 'planning' && from !== 'inbox') {
          // The owner can reset an item in one write. The ended run retains its
          // workspace and branch; Undo restores the status, never the claim.
          endLeadForOwner(w, before, 'owner_released', { reason: 'back to Planning' });
          endChildrenForPlanningReset(w, before);
          const packet = w.db.sqlite
            .prepare("SELECT id, round FROM packets WHERE item_id = ? AND state = 'open'")
            .get(before.id) as { id: string; round: number } | undefined;
          if (packet) {
            const packetInverse: InverseOp[] = [
              w.update('packets', packet.id, { state: 'withdrawn' }),
            ];
            for (const hr of w.db.sqlite
              .prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'")
              .all(before.id) as { id: string }[]) {
              packetInverse.push(w.update('hr_items', hr.id, { state: 'declared' }));
            }
            w.event({
              type: 'packet.withdrawn',
              summary: `Packet round ${packet.round} withdrawn: ${before.id} moved back to Planning`,
              item_id: before.id,
              project_key: before.project_key,
              data: { packet_id: packet.id, reason: 'back_to_planning' },
              objects: [{ kind: 'packet', id: packet.id }],
              inverse: packetInverse,
            });
          }
        }
        // Decision 65: Ready ends any request to shape it.
        if (to === 'ready') Object.assign(set, clearShaping(w.db, before.id));
        move = { from, to };
      }
      if (input.status !== undefined && !move) {
        const pinFields = ownerStatusPinFields(w, before.id, input.status, deps.config);
        if (pinFields) {
          Object.assign(set, pinFields);
          if (!move && before.status_pin !== pinFields.status_pin) {
            changed.status_pin = { old: before.status_pin, new: pinFields.status_pin };
            pinOnly = true;
          }
        }
      }
      // Decision 65: *Ask a planner to shape this*, from a refused Move to Ready.
      let asked: ReturnType<typeof ownerShapingRequest> | null = null;
      if (input.request_shaping) {
        asked = ownerShapingRequest(w.db, before, input.request_shaping.note, w.now);
        Object.assign(set, asked.set);
      }
      if (input.acceptance !== undefined) {
        const rows = w.db.sqlite
          .prepare(
            'SELECT id, text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id',
          )
          .all(before.id) as { id: string; text: string }[];
        const old = rows.map((r) => r.text);
        if (old.join('\n') !== input.acceptance.join('\n')) {
          for (const r of rows) inverse.push(w.remove('acceptance_criteria', r.id));
          input.acceptance.forEach((text, position) => {
            inverse.push(
              w.insert('acceptance_criteria', {
                id: newId('ac', ms(w.now)),
                item_id: before.id,
                position,
                text,
              }),
            );
          });
          changed.acceptance = { old, new: input.acceptance };
        }
      }
      for (const key of ['title', 'description_md', 'outcome_md', 'acceptance'] as const) {
        if (changed[key]) texts.push(TEXT_NAMES[key]);
      }
      // DKT-60 FR-109: the owner readying stores the lines, edits replace them, Planning clears them.
      const snapshot = ownerSnapshot(w, before.id, {
        to: move?.to ?? null,
        edited: changed.acceptance !== undefined,
      });
      if (snapshot !== undefined) set.ready_acceptance = snapshot;
      if (asked) changed.shaping = { old: before.shaping ?? null, new: asked.set.shaping };
      const edited =
        texts.length > 0 ||
        changed.priority !== undefined ||
        changed.type !== undefined ||
        changed.rollout !== undefined ||
        pinOnly ||
        asked !== null;
      // DKT-60 FR-401: the owner's reason, a correction when it changes one; its own event.
      const midflightSeq =
        input.midflight_reason !== undefined || input.midflight_note !== undefined
          ? setMidflightReason(w, before, input)
          : null;
      // DKT-60 FR-403: the owner edits the postmortem, also after the epic closed.
      const postmortemGate =
        input.postmortem !== undefined
          ? postmortemEligibility(w.db, before.id, w.now, deps.config)
          : null;
      const postmortemSeq = postmortemGate
        ? setPostmortem(w, before, input.postmortem, postmortemGate)
        : null;
      const pendingPostmortemSeq = postmortemGate?.reconcileAfterWrite ? postmortemSeq : null;
      // Nothing differs: no write and no event (the write path allows an explicit no-op).
      if (!edited && !move) {
        if (midflightSeq || pendingPostmortemSeq)
          applyTransitions(
            w,
            [before.id],
            { event_seq: pendingPostmortemSeq ?? midflightSeq! },
            w.now,
            deps.config,
          );
        return itemText(w, before.id);
      }
      if (move)
        inverse.push(
          ...ownerManualStatusMove(
            w,
            before.id,
            move.to,
            deps.config,
            set,
            undefined,
            input.override_reason,
          ),
        );
      else inverse.push(w.update('items', before.id, set));
      if (edited) {
        const parts: string[] = [];
        if (texts.length > 0) parts.push(`edited the ${joinWords(texts)}`);
        if (changed.priority) parts.push(`set ${before.id} to P${String(input.priority)}`);
        if (changed.type) {
          parts.push(
            changed.type.new === before.type
              ? `confirmed ${before.id}'s type, ${before.type}`
              : `set ${before.id}'s type to ${String(changed.type.new)}`,
          );
        }
        if (changed.rollout) {
          parts.push(
            changed.rollout.new
              ? `marked ${before.id} as a rollout`
              : `cleared ${before.id}'s rollout mark`,
          );
        }
        if (asked) {
          const note = asked.set.shaping.note;
          parts.push(
            `asked a planner to shape ${before.id} (${missingText(asked.missing)})${note ? `: ${note}` : ''}`,
          );
        }
        if (pinOnly) parts.push(`pinned ${before.id} at ${before.status}`);
        w.event({
          type: 'item.updated',
          summary: `You ${parts.join(' and ')}`,
          item_id: before.id,
          project_key: before.project_key,
          data: { changed, fields: Object.keys(changed) },
          inverse,
        });
      }
      if (move) {
        // One undo reverses both: the update event carries the inverse when there is one.
        const touch: InverseOp = { op: 'update', table: 'items', id: before.id, set: {} };
        const override = move.to === 'ready' ? input.override_reason : null;
        const overrideKind = hasDeclared(w.db, before.id)
          ? ' with an explicit Ready override'
          : ' without declaring its shared changes';
        const statusSeq = w.event({
          type: 'item.status_changed',
          summary: `You moved ${before.id} from ${move.from} to ${move.to}${override ? `${overrideKind}: ${override}` : ''}`,
          item_id: before.id,
          project_key: before.project_key,
          data: {
            status: { old: move.from, new: move.to },
            ...(override ? { override_reason: override } : {}),
          },
          inverse: edited ? [touch] : inverse,
        });
        if (move.to === 'ready' && before.type === 'Epic')
          reconcileEpicReady(w, before.id, { event_seq: statusSeq }, w.now, deps.config, {
            verifyReadyChildren: true,
          });
      }
      if (midflightSeq || pendingPostmortemSeq)
        applyTransitions(
          w,
          [before.id],
          { event_seq: pendingPostmortemSeq ?? midflightSeq! },
          w.now,
          deps.config,
        );
      return itemText(w, before.id);
    },

    clearStatusPin(w, input) {
      const item = requireItem(w.db, input.id);
      if (w.actor.kind !== 'owner')
        throw new ToolError('forbidden', 'Only the owner can clear a status pin.');
      if (!item.status_pin) return itemText(w, item.id);
      const inverse = w.update('items', item.id, {
        status_pin: null,
        status_pin_at: null,
        status_pin_by: null,
      });
      // Clearing the pin explicitly hands a historical disagreement back to
      // the engine. Keep the snapshot deletion in this event so Undo restores it.
      const cutoverInverse = w.get('workflow_cutover_disagreements', item.id)
        ? w.remove('workflow_cutover_disagreements', item.id)
        : null;
      const seq = w.event({
        type: 'item.updated',
        summary: `You cleared the status pin on ${item.id}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { fields: ['status_pin'] },
        inverse: cutoverInverse ? [inverse, cutoverInverse] : [inverse],
      });
      if (item.type === 'Epic')
        reconcileEpicReady(w, item.id, { event_seq: seq }, w.now, deps.config);
      else applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
      return itemText(w, item.id);
    },

    setStatus(w, input) {
      const item = w.checkVersion('items', input.id, input.expected_version) as unknown as ItemRow;
      requireItem(w.db, input.id);
      assertCallerRun(w.db, w.actor, w.now);
      if (input.override_reason !== undefined && !input.override_reason.trim())
        throw new ToolError('validation', 'Give a reason for the override.');
      if (input.override_reason && w.actor.kind === 'agent')
        throw new ToolError('forbidden', 'Only the owner may use override_reason.');
      if (item.type === 'Epic' && input.status === 'done') {
        if (engineWrites(deps.config, 'release') && !releaseTicketOf(w.db, item.id))
          assertDefinitionReleaseClear(
            w.db,
            deps.config,
            item,
            w.now,
            'done',
            !!input.override_reason && w.actor.kind === 'owner',
          );
        else {
          assertEpicTriaged(w.db, item);
          if (!input.override_reason) assertReleaseClear(w.db, deps.config, item, 'done');
          if (!input.override_reason && !releaseTicketOf(w.db, item.id))
            assertDefinitionReleaseClear(w.db, deps.config, item, w.now, 'done');
        }
      }
      assertEngineOwnedStatusMove(w, item.id, input.status, deps.config);
      const from = item.status;
      const to = input.status;
      const agent = w.actor.kind === 'agent';
      if (input.override_reason && to !== 'ready' && to !== 'done')
        throw new ToolError('validation', 'An override goes with Ready or Done.');
      if (!ALLOWED_MOVES[from].includes(to)) refuse(item.id, from, to);
      // Onboarding never makes anything Ready (decision 31; US15 scenario 3).
      if (to === 'ready' && activeSessionOf(w.db, w.actor, item.project_key)) {
        throw new ToolError(
          'forbidden',
          `You're onboarding ${item.project_key}: leave ${item.id} in ${from}. The owner moves items to Ready after reviewing the onboarding.`,
        );
      }

      let lead = activeLead(w.db, item.id);
      if (lead && leaseExpired(lead, w.now)) {
        // The claim is already over; end it as such before moving.
        w.update('runs', lead.id, {
          state: 'interrupted',
          end_reason: 'lease_expired',
          summary: LEASE_EXPIRED_SUMMARY,
        });
        endChildrenForParent(w, lead.id);
        lead = undefined;
      }
      const endsClaim =
        (from === 'progress' && to === 'ready') || to === 'done' || to === 'canceled';
      if (lead && endsClaim && !ownsLead(w, lead)) {
        const holder = actorName({ kind: 'agent', client: lead.client, label: lead.label });
        throw new ToolError(
          'forbidden',
          `${item.id} is led by ${holder}; only its lead can move it to ${to}. Pick another item, or ask the owner.`,
          { current: { lead_client: lead.client, lead_label: lead.label, run_id: lead.id } },
        );
      }

      // The Ready gate (decision 36; FR-159): planning → ready needs a declaration, or none.
      // Giving up work (progress → ready) isn't gated: the item was Ready before.
      if (from === 'planning' && to === 'ready') {
        // DKT-148: the owner's epic Ready decision precedes ticket gap handling.
        if (item.type === 'Epic')
          assertEpicPlanningReady(w, item, {
            enginePlanning: engineWrites(deps.config, 'planning'),
          });
        if (item.type === 'Epic')
          assertEpicReadyChildren(w, item.id, { skipKnockOns: !!input.override_reason });
        if (item.type !== 'Epic' && w.actor.kind === 'agent')
          assertNoCrossEpicTicketLinks(w.db, item);
        assertReadyGate(w.db, item);
        if (item.type !== 'Epic') assertKnockOnsReady(w.db, [item]);
        // Decision 58: open known gaps need the owner's approval; the refusal asks for it.
        if (w.actor.kind !== 'owner') assertGapsApproved(w, deps, item);
        if (!input.override_reason) assertBugRegressionReady(w.db, item.id);
        // DKT-60 FR-303, FR-304: the Ready switch, then a current pass by someone else.
        assertReadyAllowed(w, item);
      }
      if (to === 'done') {
        const pr = workflowPrFacts(w.db, item.id, w.now);
        if (pr.open) {
          const name = pr.openIdentity ? `PR ${pr.openIdentity}` : 'A linked PR';
          if (agent)
            throw new ToolError(
              'conflict',
              `${name} is open on ${item.id}. Merge or close it before marking the ticket Done.`,
            );
          w.warn(`${name} is still open on ${item.id}.`);
        }
      }
      // Decision 39: an unapproved change to an approved design pauses this item.
      if (to === 'done') assertDesignCleared(w.db, item, 'close', !agent);
      if (to === 'done' && !input.override_reason) assertBugRegressionDone(w.db, item.id);
      // Decision 67: a Release finishes only once its gates pass (64's open bugs among them).
      // An epic releasing on itself (DKT-151) runs them after its triage check, below.
      if (to === 'done' && item.type !== 'Epic')
        assertReleaseClear(w.db, deps.config, item, 'done');
      // Decision 67: an Exploration finishes with its findings, linked to the tickets using them.
      if (to === 'done') assertExplorationFinish(w.db, item, input.reason);
      // Decision 61: not while a partial exit's items are left; the owner may close it anyway.
      if (to === 'done' && agent) assertNoItemsLeft(w.db, item, w.actor.run_id);
      if (from === 'ready' && to === 'progress') {
        // Child tickets start only in their computed Build or Release phase.
        if (item.type !== 'Epic') {
          assertTicketStartAllowed(w.db, item, deps.config, w.now);
          assertDesignCleared(w.db, item, 'start', !agent);
          const s = summary(w, item.id);
          if (s.blocked) {
            refuse(
              item.id,
              from,
              to,
              { blocked_by: s.blocked_by },
              `${item.id} is blocked by ${list(s.blocked_by)}. It can start once they clear.`,
            );
          }
        }
      }
      if (to === 'done') {
        const undecided = (
          w.db.sqlite
            .prepare(
              "SELECT id FROM hr_items WHERE item_id = ? AND state IN ('declared', 'ready') ORDER BY position, id",
            )
            .all(item.id) as { id: string }[]
        ).map((r) => r.id);
        const allowed = ALLOWED_MOVES[from].filter((s) => s !== 'done');
        if (undecided.length > 0) {
          throw new ToolError(
            'validation',
            `Can't close ${item.id}: ${plural(undecided.length, 'human review item is', 'human review items are')} undecided. Submit a packet with submit_packet.`,
            {
              details: {
                allowed,
                reason: `${plural(undecided.length, 'human review item is', 'human review items are')} undecided: ${list(undecided)}`,
              },
            },
          );
        }
        const unplaced = w.db.sqlite
          .prepare(
            `SELECT h.id FROM hr_items h WHERE h.item_id = ? AND h.state = 'deferred'
            AND h.follow_up_item_id IS NULL AND NOT EXISTS
              (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id)
            ORDER BY h.position, h.id`,
          )
          .all(item.id) as { id: string }[];
        if (unplaced.length > 0)
          throw new ToolError(
            'validation',
            `Move the old deferred review ${unplaced.map((h) => h.id).join(', ')} on ${item.id} to named later work before closing it.`,
          );
        if (decidedPacketAwaitsMerge(w.db, item.id)) {
          throw new ToolError(
            'conflict',
            `${item.id}'s review is recorded, but its PR has not merged. Link the merged PR or wait for primary GitHub sync, then close the ticket.`,
          );
        }
        // Decisions 36 and 39 (FR-162, FR-181): undeclared parts get the three questions. Safe
        // ones join the declaration; one that needs the owner holds the close, and the
        // refusal raises the question in a write of its own.
        if (input.changed_files?.length) {
          const held = settleUndeclared(w, deps.services().links, item, input.changed_files, true);
          if (held.parts.length > 0) throw new HoldRefusal(item, held.parts, held.files);
        }
        if (item.type === 'Epic') {
          const open = openChildren(w.db, item.id);
          if (open.length > 0) {
            // Decision 67: an epic closes on its own when its Release is done.
            const release = releaseOf(w.db, item.id);
            const how =
              release && open.includes(release.id)
                ? ` The epic closes on its own when its Release, ${release.id}, is done.`
                : '';
            throw new ToolError(
              'validation',
              `Can't close epic ${item.id}: ${list(open)} ${open.length === 1 ? 'is' : 'are'} still open. Finish or cancel ${open.length === 1 ? 'it' : 'them'} first.${how}`,
              { details: { allowed, reason: `open children: ${list(open)}`, open_children: open } },
            );
          }
        }
      }
      if (to === 'canceled') {
        assertReviewDestinationCanClose(w.db, item.id, 'cancel');
        // Decision 67: a Release goes only with its epic.
        assertReleaseStays(w.db, item, 'cancel');
        if (agent && !input.reason) {
          throw new ToolError('validation', `Say why you are canceling ${item.id}: pass reason.`, {
            details: { fields: { reason: 'is required to cancel' } },
          });
        }
        // Decision 64: shipping without a bug is deliberate, so canceling one in an epic needs a reason.
        if (item.type === 'Bug' && item.epic_id && !input.reason?.trim()) {
          throw new ToolError(
            'validation',
            `Say why you are canceling bug ${item.id}: while it is open it holds epic ${item.epic_id}'s release. Pass reason.`,
            { details: { fields: { reason: 'is required to cancel a bug in an epic' } } },
          );
        }
        if (item.type === 'Epic') {
          // Decision 67: its Release is canceled along with it.
          const release = releaseOf(w.db, item.id);
          const open = openChildren(w.db, item.id).filter((id) => id !== release?.id);
          if (open.length > 0) {
            throw new ToolError(
              'validation',
              `Can't cancel epic ${item.id}: ${list(open)} ${open.length === 1 ? 'is' : 'are'} still open. Finish or cancel ${open.length === 1 ? 'it' : 'them'} first.`,
              { details: { allowed: ALLOWED_MOVES[from], open_children: open } },
            );
          }
        }
      }
      if (from === 'done' && to === 'progress' && agent && !input.reason) {
        throw new ToolError('validation', `Say why you are reopening ${item.id}: pass reason.`, {
          details: { fields: { reason: 'is required to reopen' } },
        });
      }

      // ---- Apply ----
      const who = callerName(w.db, w.actor);
      const project = item.project_key;
      if (lead && endsClaim) {
        const [state, endReason] =
          to === 'done'
            ? (['finished', 'finished'] as const)
            : to === 'canceled'
              ? (['interrupted', 'canceled'] as const)
              : (['interrupted', 'released'] as const);
        w.update('runs', lead.id, {
          state,
          end_reason: endReason,
          // Decision 61: the run's line says how it ended.
          summary:
            to === 'done'
              ? `Closed ${item.id} as Done`
              : to === 'canceled'
                ? `Ended: ${item.id} was canceled`
                : `Gave up the lead${input.reason ? `: ${input.reason}` : ''}`,
        });
        const endedSeq = w.event({
          type: to === 'done' ? 'run.ended' : 'claim.released',
          summary:
            to === 'done'
              ? `Lead run finished: ${item.id} closed`
              : to === 'canceled'
                ? `Lead run interrupted: ${item.id} canceled`
                : `${who} gave up the lead on ${item.id}`,
          item_id: item.id,
          project_key: project,
          data: {
            run_id: lead.id,
            end_reason: endReason,
            // Undo of an owner Done restores the item, never an ended run.
            ...(to === 'done' && !agent ? { undo_status_only: true } : {}),
          },
          objects: [{ kind: 'run', id: lead.id }],
        });
        endChildrenForParent(w, lead.id);
        // Decision 61: closing as Done is a complete exit.
        if (to === 'done') {
          recordExit(w, lead, item, { outcome: 'complete', left: [] }, 'done', endedSeq);
        }
      }
      if (to === 'canceled') {
        const packet = w.db.sqlite
          .prepare("SELECT id, round FROM packets WHERE item_id = ? AND state = 'open'")
          .get(item.id) as { id: string; round: number } | undefined;
        if (packet) {
          w.update('packets', packet.id, { state: 'withdrawn' });
          for (const hr of w.db.sqlite
            .prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'")
            .all(item.id) as { id: string }[]) {
            w.update('hr_items', hr.id, { state: 'declared' });
          }
          w.event({
            type: 'packet.withdrawn',
            summary: `Packet round ${packet.round} withdrawn: ${item.id} canceled`,
            item_id: item.id,
            project_key: project,
            data: { packet_id: packet.id },
            objects: [{ kind: 'packet', id: packet.id }],
          });
        }
      }
      const set: Record<string, unknown> = {};
      // Decision 58: back in Planning, its known gaps need the owner's approval again.
      if (to === 'planning') Object.assign(set, clearApproval(w.db, item.id));
      // Decision 65: Ready ends any request to shape it.
      if (to === 'ready') Object.assign(set, clearShaping(w.db, item.id));
      // DKT-60 FR-109: Ready stores the lines; only the owner moving it back clears them.
      if (from === 'planning' && to === 'ready') Object.assign(set, readySnapshot(w, item.id));
      if (to === 'planning' && !agent) set.ready_acceptance = null;
      if (to === 'done') {
        set.closed_by = w.actor.kind === 'owner' ? 'owner' : 'agent';
        set.closed_at = w.now;
        // Decision 67: an Exploration's findings are its closing reason.
        if (item.type === 'Exploration') set.findings_md = input.reason!.trim();
      } else if (from === 'done') {
        set.closed_by = null;
        set.closed_at = null;
      }
      const statusInverse =
        w.actor.kind === 'owner'
          ? ownerManualStatusMove(
              w,
              item.id,
              to,
              deps.config,
              set,
              undefined,
              input.override_reason,
            )
          : [manualStatusMove(w, item.id, to, set)];
      const ownerBugDoneUndo =
        ownerItemPageDonePatch.has(w) && item.type === 'Bug' && to === 'done' && !agent;
      const ownerEpicDoneUndo =
        ownerItemPageDonePatch.has(w) && item.type === 'Epic' && to === 'done' && !agent;
      const statusSeq = w.event({
        type: 'item.status_changed',
        summary: `${who} moved ${item.id} from ${from} to ${to}${input.reason ? `: ${input.reason}` : ''}`,
        item_id: item.id,
        project_key: project,
        data: {
          status: { old: from, new: to },
          ...(input.reason ? { reason: input.reason } : {}),
          ...(item.type === 'Epic' && to === 'done' && input.override_reason
            ? { override_reason: input.override_reason }
            : {}),
          // Decision 36: what the close reported, for the radar and the record.
          ...(to === 'done' && input.branch ? { branch: input.branch } : {}),
          ...(to === 'done' && input.changed_files
            ? { changed_files: input.changed_files.length }
            : {}),
          ...(ownerBugDoneUndo ? { owner_bug_done_undo: true } : {}),
          ...(ownerEpicDoneUndo ? { owner_epic_done_undo: true } : {}),
        },
        // DKT-331/DKT-360: owner item-page Done offers status-only Undo. The
        // inverse contains the previous stored status and exact pin fields.
        ...(ownerBugDoneUndo || ownerEpicDoneUndo ? { inverse: statusInverse } : {}),
      });
      if (to === 'ready' && item.type === 'Epic')
        reconcileEpicReady(w, item.id, { event_seq: statusSeq }, w.now, deps.config, {
          verifyReadyChildren: true,
        });
      // B41: the close's branch joins the item's reported branches.
      if (to === 'done') addReportedBranch(w, item.id, input.branch);
      // Decision 36: Done and canceled end the item's leases and its overlaps.
      if (to === 'done' || to === 'canceled') onItemClosed(w, item.id, to);
      // Decision 67: the epic closes with its Release, and its Release goes with it when canceled.
      if (to === 'done') closeEpicWithRelease(w, item, deps.config);
      if (to === 'canceled' && item.type === 'Epic') cancelReleaseWith(w, item, who);
      const result = summary(w, item.id);
      if (to !== 'done' || !agent) return result;
      const blockers = new BlockIndex(w.db);
      if (blockers.hasMergedPr(item.id)) return result;
      const waiting = [
        ...new Set(
          (blockers.dependents.get(item.id) ?? [])
            .filter(
              (link) =>
                blockers.rule(link) === 'merged' &&
                OPEN_SET.has(blockers.status(link.to_id) ?? 'done'),
            )
            .map((link) => link.to_id),
        ),
      ];
      if (waiting.length === 0) return result;
      const status_warning: StatusWarning = {
        code: 'merged_pr_missing',
        text: `No merged PR is known for ${item.id}. ${list(waiting)} still wait for its merge; link the merged PR with link_artifact.`,
        items: waiting,
      };
      return { ...result, status_warning };
    },

    get(r: ReadContext, input: In<'get_item'>) {
      return readItem(r, input);
    },

    upsertLabel(w, input) {
      assertCallerRun(w.db, w.actor, w.now);
      const project = w.db.sqlite
        .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(input.project) as { key: string } | undefined;
      if (!project) {
        throw new ToolError(
          'not_found',
          `No project ${input.project}. Check the key with list_projects.`,
        );
      }
      const row = w.db.sqlite
        .prepare('SELECT id, brief_md FROM labels WHERE project_key = ? AND name = ?')
        .get(input.project, input.name) as { id: string; brief_md: string | null } | undefined;
      const who = callerName(w.db, w.actor);
      const brief = input.brief_md;
      if (row && (brief === undefined || brief === (row.brief_md ?? ''))) {
        // Silence preserves: nothing to change, nothing recorded.
        return { project: input.project, name: input.name, brief_md: row.brief_md || null };
      }
      const id = row?.id ?? newId('lbl', ms(w.now));
      const briefFields =
        brief !== undefined ? { brief_md: brief, brief_by: who, brief_at: w.now } : {};
      const inverse = row
        ? w.update('labels', id, briefFields)
        : w.insert('labels', {
            id,
            project_key: input.project,
            name: input.name,
            brief_md: '',
            ...briefFields,
          });
      w.event({
        type: 'label.upserted',
        summary: row
          ? `${who} updated the brief of #${input.name}`
          : `${who} created label #${input.name}${brief ? ' with a brief' : ''}`,
        project_key: input.project,
        data: { name: input.name, created: !row, brief_changed: brief !== undefined },
        objects: [{ kind: 'label', id }],
        inverse: [inverse],
      });
      return { project: input.project, name: input.name, brief_md: brief || null };
    },

    moveLabelToReady(w, input) {
      const label = w.db.sqlite
        .prepare('SELECT id FROM labels WHERE project_key = ? AND name = ?')
        .get(input.project, input.name) as { id: string } | undefined;
      if (!label) {
        throw new ToolError('not_found', `No label #${input.name} in ${input.project}.`);
      }
      const matches = w.db.sqlite
        .prepare(
          `SELECT i.id, i.type FROM items i JOIN item_labels il ON il.item_id = i.id
             WHERE il.label_id = ? AND i.status = 'planning' AND i.archived_at IS NULL
             ORDER BY CAST(substr(i.id, instr(i.id, '-') + 1) AS INTEGER)`,
        )
        .all(label.id) as { id: string; type: string }[];
      const ids = matches.map((r) => r.id);
      if (ids.length === 0) {
        throw new ToolError('validation', `Nothing with #${input.name} is in Planning.`);
      }
      // The Ready gate (decision 36): every item must have declared its shared changes.
      const undeclared = ids.filter((id) => !hasDeclared(w.db, id));
      if (undeclared.length > 0) {
        throw new ToolError(
          'not_declared',
          `Declare the shared parts ${undeclared.join(', ')} will change (or none) before ${undeclared.length === 1 ? 'it moves' : 'they move'} to Ready. Open each item's Shared changes.`,
          { details: { items: undeclared } },
        );
      }
      assertKnockOnsReady(
        w.db,
        ids.map((id) => requireItem(w.db, id)),
      );
      // Decision 58: a ticket with open known gaps needs its own approval on its page.
      const gapped = ids.filter((id) => !gapsCleared(gapsOf(w.db, id)));
      if (gapped.length > 0) {
        throw new ToolError(
          'validation',
          `${gapped.join(', ')} ${gapped.length === 1 ? 'has' : 'have'} open known gaps. Approve them on ${gapped.length === 1 ? 'its' : 'each'} item page, or shape them first.`,
          { details: { items: gapped } },
        );
      }
      // The label action is another owner route into Ready. Check every epic
      // before writing any item so a mixed label moves atomically or refuses.
      for (const match of matches) {
        if (match.type === 'Epic') {
          assertEpicPlanningReady(w, requireItem(w.db, match.id), {
            enginePlanning: engineWrites(deps.config, 'planning'),
          });
          assertEpicReadyChildren(w, match.id);
        }
      }
      let lastStatusSeq: number | null = null;
      for (const id of ids) {
        const inverse = ownerManualStatusMove(w, id, 'ready', deps.config, {
          ...clearShaping(w.db, id),
          ...readySnapshot(w, id),
        });
        lastStatusSeq = w.event({
          type: 'item.status_changed',
          summary: `You moved ${id} from planning to ready (#${input.name})`,
          item_id: id,
          project_key: input.project,
          data: { status: { old: 'planning', new: 'ready' }, label: input.name },
          inverse,
        });
      }
      for (const match of matches) {
        if (match.type === 'Epic')
          reconcileEpicReady(w, match.id, { event_seq: lastStatusSeq! }, w.now, deps.config, {
            verifyReadyChildren: true,
          });
      }
      return ids;
    },
  };

  /** The owner's edit was based on an old version: `conflict` with the latest text and who changed it. */
  function staleEdit(
    w: WriteContext,
    current: ItemRow,
    input: { expected_version: number; [k: string]: unknown },
  ): never {
    const last = w.db.sqlite
      .prepare(
        `SELECT actor_kind, client, label, at, data FROM events
         WHERE item_id = ? AND type IN ('item.updated', 'item.status_changed')
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(current.id) as
      | {
          actor_kind: string;
          client: string | null;
          label: string | null;
          at: string;
          data: string | null;
        }
      | undefined;
    const by = last
      ? last.actor_kind === 'owner'
        ? 'you'
        : actorName({ kind: last.actor_kind as 'agent', client: last.client, label: last.label })
      : null;
    const fields = last?.data
      ? Object.keys((JSON.parse(last.data) as { changed?: object }).changed ?? {})
      : [];
    const names = fields
      .filter((f): f is keyof typeof TEXT_NAMES => f in TEXT_NAMES)
      .map((f) => TEXT_NAMES[f]);
    const what = by
      ? ` (${by} ${names.length > 0 ? `edited the ${joinWords(names)}` : 'changed it'})`
      : '';
    throw new ToolError(
      'conflict',
      `${current.id} changed since you opened it${what}. Their version is shown; reapply yours if it still makes sense.`,
      {
        current: {
          ...itemText(w, current.id),
          changed_by: by,
          changed_at: last?.at ?? current.updated_at,
          expected_version: input.expected_version,
        },
      },
    );
  }

  function itemText(w: { db: WriteContext['db']; now: string }, id: string): ItemText {
    const row = requireItem(w.db, id);
    return {
      ...summary(w, id),
      description_md: row.description_md,
      outcome_md: row.outcome_md,
      acceptance: acceptanceOf(w.db, id),
    };
  }

  // ---- get_item (MCP_SPEC §5.2, §3.2) ----

  function readItem(
    r: ReadContext,
    input: In<'get_item'>,
  ): { item: ItemView; delivery: DeliveryReceipt | null } {
    const { db, now } = r;
    const sql = db.sqlite;
    const row = requireItem(db, input.id);
    const index = new BlockIndex(db);
    const base = summarize({ db, windows: windows(), now, index }, [row])[0]!;
    const workflow_state = evaluate(db, row.id, now, { config: deps.config });
    const view = input.view ?? 'standard';
    const wanted = (key: string) =>
      !input.fields || input.fields.includes(key as never) || key === 'id' || key === 'version';

    const questions = sql
      .prepare(
        `SELECT id, run_id, asked_by, asking_session_id, asking_client,
                successor_session_id, successor_client, successor_reviewed_at,
                text, created_at, answer, answered_at, answer_choice FROM questions
         WHERE item_id = ? AND withdrawn_at IS NULL AND (answered_at IS NULL OR read_by_agent_at IS NULL)
         ORDER BY created_at DESC, id DESC`,
      )
      .all(row.id) as {
      id: string;
      run_id: string | null;
      asked_by: string;
      asking_session_id: string | null;
      asking_client: string | null;
      successor_session_id: string | null;
      successor_client: string | null;
      successor_reviewed_at: string | null;
      text: string;
      created_at: string;
      answer: string | null;
      answered_at: string | null;
      answer_choice: string | null;
    }[];
    // A newer open question must not hide an unread answer from its own agent.
    const answerToDeliver = [...questions].reverse().find(
      (question) =>
        question.answered_at !== null &&
        canDeliverAnswer(
          db,
          r.actor,
          {
            run_id: question.run_id,
            item_id: row.id,
            asked_by: question.asked_by,
            asking_session_id: question.asking_session_id,
            asking_client: question.asking_client,
            successor_session_id: question.successor_session_id,
            successor_client: question.successor_client,
            successor_reviewed_at: question.successor_reviewed_at,
          },
          input.coordinator_dispatch_id,
          now,
          question.asking_session_id ? deps.liveSession?.(question.asking_session_id) : undefined,
          deps.config.liveWindowMs,
        ),
    );
    const openQuestion =
      answerToDeliver ??
      (r.actor.kind === 'owner'
        ? questions[0]
        : questions.find((question) => question.answered_at === null)) ??
      questions[0];
    const answerDeliverable = openQuestion !== undefined && openQuestion === answerToDeliver;
    // The owner may revisit the answer they wrote. Only the authenticated
    // asking agent can receive and consume its one-time delivery receipt.
    const answerVisible = r.actor.kind === 'owner' || answerDeliverable;
    const notes = sql
      .prepare(
        'SELECT id, text, created_at FROM owner_notes WHERE item_id = ? AND read_by_agent_at IS NULL ORDER BY created_at, id',
      )
      .all(row.id) as { id: string; text: string; created_at: string }[];

    // Step details only in the full view (decision 33): standard shows a marker, so its budget holds.
    const work = workStepsOf(db, row.id, { details: (input.view ?? 'standard') === 'full' });
    const checks = checksOf(db, row.id);

    if (view === 'summary') {
      const out: ItemView = {
        ...base,
        workflow_state,
        counts: {
          work_done: work.steps.filter((s) => s.state === 'done').length,
          work_total: work.steps.length,
          checks_pass: checks.filter((c) => c.state === 'pass').length,
          checks_total: checks.length,
        },
        has_open_question: openQuestion !== undefined,
        unread_owner_notes_count: notes.length,
      };
      return { item: pick(out, wanted), delivery: null };
    }

    const full = view === 'full';
    const linkRows = sql
      .prepare(
        `SELECT l.id, l.from_id, l.to_id, l.type, l.satisfied_when, l.reason, i.id AS other, i.title, i.status, i.project_key
         FROM links l JOIN items i ON i.id = CASE WHEN l.from_id = ? THEN l.to_id ELSE l.from_id END
         WHERE l.from_id = ? OR l.to_id = ? ORDER BY i.project_key, CAST(substr(i.id, instr(i.id, '-') + 1) AS INTEGER)`,
      )
      .all(row.id, row.id, row.id) as {
      id: string;
      from_id: string;
      to_id: string;
      type: 'blocks' | 'relates';
      satisfied_when: 'done' | 'merged' | 'verified' | null;
      reason: string | null;
      other: string;
      title: string;
      status: Status;
      project_key: string;
    }[];
    const ref = (l: (typeof linkRows)[number]) => ({
      link_id: l.id,
      reason: l.reason,
      id: l.other,
      title: l.title,
      status: l.status,
      project: l.project_key,
    });
    const blockRef = (l: (typeof linkRows)[number]) => {
      const waiting = index.waitingFor(l);
      return {
        ...ref(l),
        satisfied_when: index.rule(l),
        cleared: waiting === null,
        waiting_for: waiting,
      };
    };

    const hr = (
      sql.prepare('SELECT * FROM hr_items WHERE item_id = ? ORDER BY position, id').all(row.id) as {
        id: string;
        text: string;
        state: 'declared' | 'ready' | 'approved' | 'deferred';
        added_by: string;
        last_decision: string | null;
        follow_up_item_id: string | null;
        version: number;
      }[]
    ).map((h) => {
      const last = h.last_decision
        ? (JSON.parse(h.last_decision) as Record<string, unknown>)
        : null;
      return {
        id: h.id,
        text: h.text,
        state: h.state,
        added_by: addedBy(h.added_by),
        added_by_client: h.added_by === 'owner' ? null : h.added_by.split(' · ')[0]!,
        locked: h.state === 'ready',
        version: h.version,
        last_decision: last
          ? {
              kind: last.kind as 'approve' | 'changes' | 'defer',
              note: (last.note as string | null) ?? null,
              round: Number(last.round ?? 0),
              at: String(last.at ?? ''),
              result_ref: (last.result_ref as string | null) ?? null,
            }
          : null,
        follow_up_item_id: h.follow_up_item_id,
      };
    });
    let reviewedWithEpic: string | null = null;
    if (hr.length === 0 && row.epic_id) {
      const n = sql
        .prepare('SELECT count(*) AS n FROM hr_items WHERE item_id = ?')
        .get(row.epic_id) as { n: number };
      if (n.n > 0) reviewedWithEpic = row.epic_id;
    }

    const runRows = sql
      .prepare(
        `SELECT * FROM runs WHERE item_id = ?
         ORDER BY CASE WHEN state IN ('open', 'needs_input', 'parked') THEN 0 ELSE 1 END,
                  CASE WHEN state IN ('open', 'needs_input', 'parked') THEN created_at END,
                  updated_at DESC, id`,
      )
      .all(row.id) as RunRow[];
    const openRuns = runRows.filter((x) => ['open', 'needs_input', 'parked'].includes(x.state));
    const ended = runRows
      .filter((x) => !['open', 'needs_input', 'parked'].includes(x.state))
      .slice(0, 5);

    const labels = base.labels;
    // Active records in scope (decisions.ts, the one scope rule), owner first.
    const decisions = inScopeOf(db, { ...row, labels }).map((d) => ({
      id: d.id,
      title: d.title,
      authority: d.authority,
    }));

    const documents = (
      sql
        .prepare(
          `SELECT d.id AS document_id, d.name, d.kind, v.id AS version_id, v.version_no, v.mime, v.size, v.sha256, v.created_at, v.created_by
           FROM documents d JOIN document_versions v ON v.document_id = d.id
           WHERE d.item_id = ? AND v.version_no = (SELECT max(version_no) FROM document_versions WHERE document_id = d.id)
           ORDER BY d.name`,
        )
        .all(row.id) as {
        document_id: string;
        name: string;
        kind: 'planning' | 'packet_attachment' | 'import_report' | 'brief' | 'other';
        version_id: string;
        version_no: number;
        mime: string;
        size: number;
        sha256: string;
        created_at: string;
        created_by: string;
      }[]
    ).map((d) => ({
      document_id: d.document_id,
      name: d.name,
      kind: d.kind,
      latest: {
        document_version_id: d.version_id,
        version_no: d.version_no,
        mime: d.mime,
        size: d.size,
        sha256: d.sha256,
        created_at: d.created_at,
        created_by: d.created_by,
      },
    }));

    // Commits on the item, and on its children for an epic-level packet (§5.6).
    const commitsFor = sql
      .prepare(
        `SELECT sha, branch, reported_at FROM commits
         WHERE item_id = ? OR item_id IN (SELECT id FROM items WHERE epic_id = ?)
         ORDER BY reported_at DESC, id DESC`,
      )
      .all(row.id, row.type === 'Epic' ? row.id : '') as {
      sha: string;
      branch: string | null;
      reported_at: string;
    }[];
    const sameSha = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
    const packets = (
      sql
        .prepare(
          'SELECT id, round, state, built_from_commit, created_at, criteria_changed_at FROM packets WHERE item_id = ? ORDER BY round',
        )
        .all(row.id) as {
        id: string;
        round: number;
        state: 'open' | 'decided' | 'withdrawn';
        built_from_commit: string | null;
        created_at: string;
        criteria_changed_at: string | null;
      }[]
    ).map((p) => ({
      packet_id: p.id,
      round: p.round,
      state: p.state,
      stale:
        p.state === 'open' &&
        (p.criteria_changed_at !== null ||
          commitsFor.some(
            (c) =>
              ms(c.reported_at) > ms(p.created_at) &&
              !sameSha(c.sha.toLowerCase(), (p.built_from_commit ?? '').toLowerCase()),
          )),
      built_from_commit: p.built_from_commit ?? '',
      created_at: p.created_at,
    }));
    const commits = (
      sql
        .prepare(
          'SELECT sha, branch, reported_at FROM commits WHERE item_id = ? ORDER BY reported_at DESC, id DESC LIMIT ?',
        )
        .all(row.id, full ? 20 : 3) as { sha: string; branch: string | null; reported_at: string }[]
    ).map((c) => ({ sha: c.sha, branch: c.branch, at: c.reported_at }));
    const artifacts = sql
      .prepare(
        'SELECT kind, label, url, state FROM artifacts WHERE item_id = ? ORDER BY created_at, id',
      )
      .all(row.id) as { kind: string; label: string; url: string | null; state: string | null }[];
    const events = (
      sql
        .prepare(
          `SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM} WHERE e.item_id = ? ORDER BY e.seq DESC LIMIT ?`,
        )
        .all(row.id, full ? 20 : 5) as StoredEvent[]
    ).map(eventRow);

    const splitInto = (
      sql
        .prepare(
          "SELECT id FROM items WHERE split_from = ? ORDER BY CAST(substr(id, instr(id, '-') + 1) AS INTEGER)",
        )
        .all(row.id) as { id: string }[]
    ).map((x) => x.id);
    const recovery = new RecoveryReader(db, windows(), now);
    const item: ItemView = {
      ...base,
      workflow_state,
      description_md: row.description_md,
      outcome_md: row.outcome_md,
      acceptance: acceptanceOf(db, row.id),
      owner_steps: ownerStepsOf(db, row),
      ...(() => {
        const estimate = estimateView(row);
        return estimate ? { estimate } : {};
      })(),
      links: {
        blocks: linkRows.filter((l) => l.type === 'blocks' && l.from_id === row.id).map(blockRef),
        blocked_by: linkRows.filter((l) => l.type === 'blocks' && l.to_id === row.id).map(blockRef),
        relates: linkRows.filter((l) => l.type === 'relates').map(ref),
      },
      checklist: {
        plan_version: work.version,
        work: work.steps,
        checks,
        human_review: hr,
        reviewed_with_epic: reviewedWithEpic,
      },
      runs: [...openRuns, ...ended].map((x) => recovery.runView(x, { external: full })),
      decisions,
      open_question: openQuestion
        ? {
            id: openQuestion.id,
            text: openQuestion.text,
            asked_at: openQuestion.created_at,
            answer: answerVisible ? openQuestion.answer : null,
            answered_at: openQuestion.answered_at,
            ...choiceField(answerVisible ? openQuestion.answer_choice : null),
          }
        : null,
      ...(row.split_from ? { split_from: row.split_from } : {}),
      ...(splitInto.length > 0 ? { split_into: splitInto } : {}),
      resume: wanted('resume') ? deps.services().recovery.itemResume(r, { item_id: row.id }) : null,
      ...holdField(db, row.id, openRuns.length),
      // Decision 58: what implementation will settle, and the owner's approval.
      ...knownGapsField(row.known_gaps),
      unread_owner_notes: notes.map((n) => ({ id: n.id, text: n.text, at: n.created_at })),
      documents,
      packets,
      commits,
      artifacts,
      dates_set_by: row.dates_set_by,
      closed_by: row.closed_by,
      recent_events: events,
    };
    const picked = pick(item, wanted);

    // Owner notes and an answer are returned once, then marked read (§5.7): only what was shown.
    const deliveredNotes = wanted('unread_owner_notes') ? notes.map((n) => n.id) : [];
    const deliveredAnswer =
      wanted('open_question') &&
      openQuestion &&
      openQuestion.answered_at !== null &&
      answerDeliverable
        ? openQuestion.id
        : null;
    const delivery: DeliveryReceipt | null =
      deliveredNotes.length > 0 || deliveredAnswer
        ? {
            item_id: row.id,
            owner_note_ids: deliveredNotes,
            question_id: deliveredAnswer,
            coordinator_dispatch_id: input.coordinator_dispatch_id,
            delivered_to: actorName({ ...r.actor, label: input.agent_label ?? r.actor.label }),
          }
        : null;
    return { item: picked, delivery };
  }
}

/** Only the wanted top-level fields (`id` and `version` always). */
function pick(item: ItemView, wanted: (key: string) => boolean): ItemView {
  return Object.fromEntries(Object.entries(item).filter(([k]) => wanted(k))) as ItemView;
}
