/**
 * The epic postmortem (DKT-60 FR-403–FR-405; DKT-57 feedback-loop.md v3 §2,
 * §3, §5; BUILD_SPEC §5.49).
 *
 * One record per epic, written by the producer in the Release run
 * (`update_item { id: <epic>, postmortem }`) and stored as rows
 * (`epic_postmortems`, `epic_lessons`) so the epic page, the measurement
 * script and a later trend advisor can query it without a migration. Docket
 * fills in the mid-flight summary, the coverage-gap count and the other
 * signals from the epic's own record; the producer sends only the lessons and
 * an answer for each `planning_miss` ticket. Each set replaces the whole
 * postmortem in one undoable event (`item.postmortem_set`).
 *
 * - **Validation** (feedback-loop test 6): at most 5 lessons; `cause_step`
 *   and tags from the fixed lists (each with use when / don't use when, in
 *   `@docket/shared` postmortem.ts); `other` only with a sentence saying why
 *   no listed step fits; a `project` lesson needs this project's proposal (an
 *   agent-file proposal or an amendment ticket), and a `note` has none.
 * - **The Release gate** `postmortem_incomplete` (FR-404): the postmortem is
 *   set, and every planning miss is named in a lesson's evidence or answered.
 *   An empty postmortem passes when there are none.
 * - **Lock** (FR-403): the producer records or corrects the postmortem while
 *   the evaluated epic state is postmortem_pending; after release or cancellation,
 *   only the owner edits it.
 * - **Recurring** (FR-405): a lesson whose evidence names an earlier epic of
 *   the project that kept lessons recurs; that is the consolidation step.
 * - Lessons stay in their project: no route to base Docket.
 */
import {
  COVERAGE_GAP_LABEL,
  LESSONS_MAX_MESSAGE,
  LESSON_CAUSE_STEPS,
  LESSON_CAUSE_STEP_GUIDANCE,
  LESSON_ROUTE_GUIDANCE,
  LESSON_TAGS,
  POSTMORTEM_LIMITS,
  ToolError,
  epicPostmortemInputSchema,
  type EpicPostmortem,
  type EpicPostmortemInput,
  type PostmortemLesson,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { newId } from './ids.js';
import { epicProducer, normaliseLabel } from './epic-producer.js';
import { midflightByEpic } from './midflight.js';
import { assertCallerRun, callerName, type ItemRow } from './model.js';
import type { InverseOp, WriteContext } from './write.js';
import type { PostmortemEligibility } from './workflow/postmortem-eligibility.js';

const inJson = (ids: readonly string[]) => JSON.stringify(ids);

interface PostmortemRow {
  epic_id: string;
  project_key: string;
  midflight_summary: string;
  coverage_gap_count: number;
  signals: string;
  planning_miss_answers: string;
  set_by: string;
  created_at: string;
  updated_at: string;
}

interface LessonRow {
  id: string;
  epic_id: string;
  position: number;
  text: string;
  cause_step: PostmortemLesson['cause_step'];
  tags: string;
  evidence: string;
  route: PostmortemLesson['route'];
  proposal_id: string | null;
}

/** What `midflight_summary` stores: counts by reason and the planning misses with notes. */
interface StoredMidflight {
  counts: Record<string, number>;
  planning_misses: { item: string; note: string }[];
}

type Answer = EpicPostmortem['answers'][number];

const parse = <T>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

function invalid(field: string, why: string, message: string): never {
  throw new ToolError('validation', message, { details: { fields: { [field]: why } } });
}

// ---- From the record ----

/**
 * The epic's mid-flight tickets by reason (`none`: no reason yet) and its
 * planning misses, while it is started; null once it isn't (closed, or never
 * started), when the stored summary stands.
 */
function liveMidflight(db: Db, epicId: string): StoredMidflight | null {
  const m = midflightByEpic(db, [epicId]).get(epicId);
  if (!m) {
    const started = db.sqlite
      .prepare("SELECT 1 FROM items WHERE id = ? AND status IN ('progress', 'review')")
      .get(epicId);
    return started ? { counts: {}, planning_misses: [] } : null;
  }
  const counts: Record<string, number> = {};
  const misses: StoredMidflight['planning_misses'] = [];
  for (const t of m.added) {
    const key = t.reason ?? 'none';
    counts[key] = (counts[key] ?? 0) + 1;
    if (t.reason === 'planning_miss') misses.push({ item: t.id, note: t.note ?? '' });
  }
  return { counts, planning_misses: misses };
}

function coverageGaps(db: Db, epicId: string): number {
  return (
    db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM items i WHERE i.epic_id = ? AND i.type = 'Bug'
         AND i.status <> 'canceled' AND EXISTS (SELECT 1 FROM item_labels il
           JOIN labels l ON l.id = il.label_id WHERE il.item_id = i.id AND l.name = ?)`,
      )
      .get(epicId, COVERAGE_GAP_LABEL) as { n: number }
  ).n;
}

/** Count additions from the same start boundary even after the epic is Done. */
function midflightAdditionCount(db: Db, epicId: string): number {
  const start = db.sqlite
    .prepare(
      `SELECT coalesce(es.first_progress_at, ep.created_at) AS epic_at,
         (SELECT min(ts.first_progress_at) FROM items t
          JOIN workflow_event_summary ts ON ts.item_id = t.id
          WHERE t.epic_id = ep.id) AS ticket_at
       FROM items ep LEFT JOIN workflow_event_summary es ON es.item_id = ep.id
       WHERE ep.id = ? AND ep.type = 'Epic'`,
    )
    .get(epicId) as { epic_at: string; ticket_at: string | null } | undefined;
  if (!start?.ticket_at) return 0;
  const since = start.ticket_at > start.epic_at ? start.ticket_at : start.epic_at;
  return (
    db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM items i
         JOIN workflow_event_summary s ON s.item_id = i.id
         WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release')
           AND i.archived_at IS NULL AND i.status <> 'canceled' AND i.split_from IS NULL
           AND s.last_join_epic_id = i.epic_id AND s.last_join_at > ?`,
      )
      .get(epicId, since) as { n: number }
  ).n;
}

/**
 * Counts Docket already records on the epic and its tickets (feedback-loop
 * §2 "Other signals"): `refusals.<kind>` (refused lead claims), partial exits,
 * readiness re-runs, parked hours and packets sent back. Zero counts are left out.
 */
function signalsOf(db: Db, epicId: string, now: string): Record<string, number> {
  const ids = [
    epicId,
    ...(
      db.sqlite.prepare('SELECT id FROM items WHERE epic_id = ?').all(epicId) as { id: string }[]
    ).map((r) => r.id),
  ];
  const events = (types: string[]) =>
    db.sqlite
      .prepare(
        `SELECT seq, item_id, type, at, data FROM events WHERE item_id IN (SELECT value FROM json_each(?))
         AND type IN (SELECT value FROM json_each(?)) ORDER BY seq`,
      )
      .all(inJson(ids), inJson(types)) as {
      seq: number;
      item_id: string | null;
      type: string;
      at: string;
      data: string | null;
    }[];
  const out: Record<string, number> = {};
  const add = (key: string, n: number) => {
    if (n > 0) out[key] = Math.round(((out[key] ?? 0) + n) * 10) / 10;
  };
  const workplan = db.sqlite
    .prepare(
      `SELECT count(*) AS versions FROM document_versions v JOIN documents d ON d.id = v.document_id
       WHERE d.item_id = ? AND d.kind = 'planning' AND d.name = 'workplan.md'`,
    )
    .get(epicId) as { versions: number };
  add('workplan_revisions', Math.max(0, workplan.versions - 1));

  // A verifier gap is the observable trigger. Count later ticket corrections
  // before the epic first reaches Ready; these are signals, not causal claims.
  const gap = db.sqlite
    .prepare(
      `SELECT min(r.note_event_seq) AS seq FROM readiness_results r
       WHERE r.result = 'gaps' AND r.item_id IN
         (SELECT id FROM items WHERE epic_id = ?)`,
    )
    .get(epicId) as { seq: number | null };
  if (gap.seq !== null) {
    const ready = events(['item.status_changed']).find(
      (e) =>
        e.item_id === epicId &&
        parse<{ status?: { new?: string } }>(e.data, {}).status?.new === 'ready',
    )?.seq;
    for (const e of events(['item.created', 'item.updated', 'item.split'])) {
      if (e.item_id === epicId || e.seq <= gap.seq || (ready !== undefined && e.seq >= ready))
        continue;
      const data = parse<{ split_from?: string; changed?: Record<string, unknown> }>(e.data, {});
      if (e.type === 'item.created' && !data.split_from) add('breakdown_added', 1);
      if (e.type === 'item.split') add('breakdown_split', 1);
      if (
        e.type === 'item.updated' &&
        ['outcome_md', 'acceptance'].some((field) => data.changed?.[field] !== undefined)
      )
        add('breakdown_rescoped', 1);
    }
  }
  for (const e of events(['claim.rejected'])) {
    const kind = Object.keys(parse<Record<string, unknown>>(e.data, {}))[0] ?? 'other';
    add(`refusals.${kind === 'conflict' ? 'lead_held' : kind}`, 1);
  }
  add('partial_exits', events(['run.finished_partly']).length);
  const rr = db.sqlite
    .prepare(
      `SELECT count(*) - count(DISTINCT item_id) AS n FROM readiness_results
       WHERE item_id IN (SELECT value FROM json_each(?))`,
    )
    .get(inJson(ids)) as { n: number };
  add('readiness_reruns', rr.n);
  for (const row of db.sqlite
    .prepare(
      `SELECT mid_epic_cause AS cause, count(*) AS n FROM questions
     WHERE item_id IN (SELECT value FROM json_each(?)) AND mid_epic_cause IS NOT NULL
     GROUP BY mid_epic_cause`,
    )
    .all(inJson(ids)) as { cause: string; n: number }[])
    add(`owner_questions.${row.cause}`, row.n);
  add(
    'send_backs',
    events(['review.decided']).filter((e) =>
      (parse<{ verdicts?: { kind?: string }[] }>(e.data, {}).verdicts ?? []).some(
        (v) => v.kind === 'changes',
      ),
    ).length,
  );
  // Parked hours: each park until the run resumed or ended (or now, while it waits).
  const runEvents = events(['run.parked', 'run.resumed', 'run.ended']);
  const parkedAt = new Map<string, string>();
  let ms = 0;
  for (const e of runEvents) {
    const run = parse<{ run_id?: string }>(e.data, {}).run_id;
    if (!run) continue;
    if (e.type === 'run.parked') {
      if (!parkedAt.has(run)) parkedAt.set(run, e.at);
    } else if (parkedAt.has(run)) {
      ms += Date.parse(e.at) - Date.parse(parkedAt.get(run)!);
      parkedAt.delete(run);
    }
  }
  for (const at of parkedAt.values()) ms += Math.max(0, Date.parse(now) - Date.parse(at));
  add('parked_hours', ms / 3_600_000);
  return out;
}

// ---- Validation ----

/** `other` names why none of the listed steps fits. */
const OTHER_REASON_RE =
  /\b(because|since|none of|no (listed |other )?step|doesn't fit|does not fit|didn't fit|outside (every|each|the) step)\b/i;

const listText = (xs: readonly string[]) => xs.join(', ');

/** Parse the producer's postmortem, with refusals that say what to send instead. */
function parseInput(raw: unknown): EpicPostmortemInput {
  const lessons = (raw as { lessons?: unknown } | null)?.lessons;
  if (Array.isArray(lessons) && lessons.length > POSTMORTEM_LIMITS.lessons_max) {
    invalid('postmortem.lessons', `at most ${POSTMORTEM_LIMITS.lessons_max}`, LESSONS_MAX_MESSAGE);
  }
  const parsed = epicPostmortemInputSchema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const path = ['postmortem', ...issue.path.map(String)].join('.');
  const last = String(issue.path[issue.path.length - 1] ?? '');
  const field =
    typeof issue.path[issue.path.length - 1] === 'number'
      ? issue.path[issue.path.length - 2]
      : last;
  if (field === 'cause_step') {
    invalid(
      path,
      'not in the list',
      `${path} must be one of ${listText(LESSON_CAUSE_STEPS)}: the earliest step that could reasonably have caught it, not the step where it surfaced.`,
    );
  }
  if (field === 'tags') {
    invalid(
      path,
      'not in the list',
      `${path}: tags come from ${listText(LESSON_TAGS)} (up to ${POSTMORTEM_LIMITS.tags_max}, only where the lesson text shows the tag applies).`,
    );
  }
  invalid(path, issue.message, `${path}: ${issue.message}`);
}

interface Proposal {
  id: string;
  state: string;
  target: string;
}

/** A project lesson's proposal: an agent-file proposal or an amendment ticket in this project. */
function proposalOf(db: Db, project: string, id: string): Proposal | null {
  if (id.startsWith('afp_')) {
    const p = db.sqlite
      .prepare(
        'SELECT id, state, file_key FROM agent_file_proposals WHERE id = ? AND project_key = ?',
      )
      .get(id, project) as { id: string; state: string; file_key: string } | undefined;
    return p ? { id: p.id, state: p.state, target: p.file_key } : null;
  }
  const t = db.sqlite
    .prepare('SELECT id, status FROM items WHERE id = ? AND project_key = ?')
    .get(id, project) as { id: string; status: string } | undefined;
  return t ? { id: t.id, state: t.status, target: 'ticket' } : null;
}

function checkLessons(db: Db, epic: ItemRow, lessons: EpicPostmortemInput['lessons'] = []): void {
  lessons.forEach((l, i) => {
    const at = `postmortem.lessons.${i + 1}`;
    if (l.cause_step === 'other' && !OTHER_REASON_RE.test(l.text)) {
      invalid(
        `${at}.cause_step`,
        'other without a reason',
        `Lesson ${i + 1} uses cause_step other without saying why no listed step fits. ${LESSON_CAUSE_STEP_GUIDANCE.other.use} Add a sentence such as "because none of the steps covers …", or pick the earliest listed step that could have caught it.`,
      );
    }
    const tags = l.tags ?? [];
    if (new Set(tags).size !== tags.length) {
      invalid(`${at}.tags`, 'repeated', `Lesson ${i + 1} repeats a tag; give each tag once.`);
    }
    if (l.route === 'project' && !l.proposal_id) {
      invalid(
        `${at}.proposal_id`,
        'required for project',
        `Lesson ${i + 1} routes to project, so it needs proposal_id: the propose_agent_file_change (afp_…) or constitution amendment ticket you made for it. ${LESSON_ROUTE_GUIDANCE.project.use}`,
      );
    }
    if (l.route === 'note' && l.proposal_id) {
      invalid(
        `${at}.proposal_id`,
        'not with note',
        `Lesson ${i + 1} is a note, which changes no rule, so it has no proposal_id. If it became a proposal, route it to project.`,
      );
    }
    if (l.proposal_id && !proposalOf(db, epic.project_key, l.proposal_id)) {
      invalid(
        `${at}.proposal_id`,
        'not a proposal in this project',
        `Lesson ${i + 1}'s proposal ${l.proposal_id} isn't an agent-file proposal or ticket in ${epic.project_key}. A lesson changes only its own project: propose the change there (propose_agent_file_change) and send that proposal's ID.`,
      );
    }
    const evidence = l.evidence ?? [];
    if (evidence.length > 0) {
      const found = new Set(
        (
          db.sqlite
            .prepare(
              'SELECT id FROM items WHERE project_key = ? AND id IN (SELECT value FROM json_each(?))',
            )
            .all(epic.project_key, inJson(evidence)) as { id: string }[]
        ).map((r) => r.id),
      );
      const missing = evidence.filter((k) => !found.has(k));
      if (missing.length > 0) {
        invalid(
          `${at}.evidence`,
          'not in this project',
          `Lesson ${i + 1}'s evidence names ${listText(missing)}, not found in ${epic.project_key}. Evidence is ticket keys from this project's record (an earlier epic's key marks the lesson recurring).`,
        );
      }
    }
  });
}

function checkAnswers(input: EpicPostmortemInput, misses: readonly { item: string }[]): Answer[] {
  const answers = input.answers ?? [];
  const missIds = new Set(misses.map((m) => m.item));
  const seen = new Set<string>();
  const lessons = input.lessons?.length ?? 0;
  return answers.map((a, i) => {
    const at = `postmortem.answers.${i + 1}`;
    if (!missIds.has(a.item)) {
      invalid(
        `${at}.item`,
        'not a planning miss',
        `${a.item} isn't a planning_miss ticket in this epic's mid-flight record${misses.length ? ` (those are ${listText([...missIds])})` : ' (it has none)'}; answer only planning misses.`,
      );
    }
    if (seen.has(a.item))
      invalid(`${at}.item`, 'repeated', `${a.item} is answered twice; answer it once.`);
    seen.add(a.item);
    const reason = a.reason?.trim();
    if ((a.lesson === undefined) === !reason) {
      invalid(
        at,
        'lesson or reason',
        `Answer ${a.item} with lesson (the 1-based position of the lesson that covers it) or reason (one sentence on why no lesson is needed), not both and not neither.`,
      );
    }
    if (a.lesson !== undefined && a.lesson > lessons) {
      invalid(
        `${at}.lesson`,
        'no such lesson',
        `${a.item}'s answer points at lesson ${a.lesson}, but the postmortem has ${lessons}.`,
      );
    }
    return { item: a.item, lesson: a.lesson ?? null, reason: reason ?? null };
  });
}

// ---- Writing ----

/**
 * FR-403: set (replace) an epic's postmortem. Epics only; the epic producer
 * may write while Done/postmortem_pending. One event, undoable.
 */
export function setPostmortem(
  w: WriteContext,
  epic: ItemRow,
  raw: unknown,
  eligibility: PostmortemEligibility,
): number {
  if (epic.type !== 'Epic') {
    invalid(
      'postmortem',
      'Epic only',
      `${epic.id} is a ${epic.type}; a postmortem belongs to an Epic. Send it on the epic (update_item { id: <epic>, postmortem }) in its Release run.`,
    );
  }
  const owner = w.actor.kind === 'owner';
  const producer = epicProducer(w.db, epic.id);
  const run = w.actor.run_id ? assertCallerRun(w.db, w.actor, w.now) : null;
  const producerWritingPending =
    eligibility.producerPending &&
    w.actor.kind === 'agent' &&
    !!producer &&
    !!run?.label &&
    normaliseLabel(run.label) === normaliseLabel(producer.name) &&
    run?.item_id === epic.id;
  if (eligibility.agentClosed && !owner && !producerWritingPending) {
    throw new ToolError(
      'forbidden',
      `Epic ${epic.id} is closed, so only the owner can change its postmortem. Ask the owner (ask_owner) if a lesson needs correcting.`,
    );
  }
  const input = parseInput(raw);
  checkLessons(w.db, epic, input.lessons);
  const before = w.get('epic_postmortems', epic.id) as PostmortemRow | undefined;
  const stored = parse<StoredMidflight>(before?.midflight_summary, {
    counts: {},
    planning_misses: [],
  });
  const midflight = liveMidflight(w.db, epic.id) ?? stored;
  const signals = signalsOf(w.db, epic.id, w.now);
  const midflightAdditions = midflightAdditionCount(w.db, epic.id);
  if (midflightAdditions > 0) signals.midflight_additions = midflightAdditions;
  const answers = checkAnswers(input, midflight.planning_misses);
  const lessons = input.lessons ?? [];

  const inverse: InverseOp[] = [];
  const oldLessons = lessonRows(w.db, epic.id);
  for (const l of oldLessons) inverse.push(w.remove('epic_lessons', l.id));
  const row = {
    midflight_summary: JSON.stringify(midflight),
    coverage_gap_count: coverageGaps(w.db, epic.id),
    signals: JSON.stringify(signals),
    planning_miss_answers: JSON.stringify(answers),
    set_by: callerName(w.db, w.actor),
  };
  inverse.push(
    before
      ? w.update('epic_postmortems', epic.id, row)
      : w.insert('epic_postmortems', { epic_id: epic.id, project_key: epic.project_key, ...row }),
  );
  lessons.forEach((l, i) => {
    inverse.push(
      w.insert('epic_lessons', {
        id: newId('lsn', Date.parse(w.now)),
        epic_id: epic.id,
        project_key: epic.project_key,
        position: i + 1,
        text: l.text.trim(),
        cause_step: l.cause_step,
        tags: JSON.stringify(l.tags ?? []),
        evidence: JSON.stringify(l.evidence ?? []),
        route: l.route,
        proposal_id: l.proposal_id ?? null,
      }),
    );
  });
  const what =
    lessons.length === 0 && answers.length === 0
      ? 'nothing to report'
      : [
          `${lessons.length} lesson${lessons.length === 1 ? '' : 's'}`,
          ...(answers.length
            ? [`${answers.length} planning miss${answers.length === 1 ? '' : 'es'} answered`]
            : []),
        ].join(', ');
  return w.event({
    type: 'item.postmortem_set',
    summary: `${owner ? 'You' : callerName(w.db, w.actor)} ${before ? 'updated' : 'wrote'} ${epic.id}'s postmortem: ${what}`,
    item_id: epic.id,
    project_key: epic.project_key,
    data: {
      lessons: lessons.map((l) => ({
        cause_step: l.cause_step,
        tags: l.tags ?? [],
        route: l.route,
        proposal_id: l.proposal_id ?? null,
      })),
      answers: answers.length,
      replaced: before ? oldLessons.length : null,
    },
    inverse,
  });
}

// ---- Reading ----

function lessonRows(db: Db, epicId: string): LessonRow[] {
  return db.sqlite
    .prepare('SELECT * FROM epic_lessons WHERE epic_id = ? ORDER BY position')
    .all(epicId) as LessonRow[];
}

/** Earlier epics of the project that kept lessons, among `keys`. */
function epicsWithLessons(db: Db, project: string, self: string, keys: string[]): Set<string> {
  if (keys.length === 0) return new Set();
  return new Set(
    (
      db.sqlite
        .prepare(
          `SELECT DISTINCT epic_id FROM epic_lessons WHERE project_key = ? AND epic_id <> ?
           AND epic_id IN (SELECT value FROM json_each(?))`,
        )
        .all(project, self, inJson(keys)) as { epic_id: string }[]
    ).map((r) => r.epic_id),
  );
}

/** Planning misses no lesson's evidence names and no answer covers. */
function unansweredOf(
  misses: readonly { item: string }[],
  lessons: readonly { evidence: string[] }[],
  answers: readonly Answer[],
): string[] {
  const covered = new Set([
    ...lessons.flatMap((l) => l.evidence),
    ...answers
      .filter((a) => a.reason || (a.lesson && a.lesson <= lessons.length))
      .map((a) => a.item),
  ]);
  return misses.map((m) => m.item).filter((id) => !covered.has(id));
}

/**
 * FR-405: the epic's postmortem as get_context and the epic page show it,
 * with each lesson's proposal state and recurring mark; null until it's set.
 * While the epic is started, the mid-flight counts and planning misses are
 * the live record's (tickets may join after it was written).
 */
export function postmortemOf(db: Db, epicId: string): EpicPostmortem | null {
  const row = db.sqlite.prepare('SELECT * FROM epic_postmortems WHERE epic_id = ?').get(epicId) as
    PostmortemRow | undefined;
  if (!row) return null;
  const midflight =
    liveMidflight(db, epicId) ??
    parse<StoredMidflight>(row.midflight_summary, { counts: {}, planning_misses: [] });
  const raw = lessonRows(db, epicId).map((l) => ({
    ...l,
    tags: parse<string[]>(l.tags, []),
    evidence: parse<string[]>(l.evidence, []),
  }));
  const earlier = epicsWithLessons(
    db,
    row.project_key,
    epicId,
    raw.flatMap((l) => l.evidence),
  );
  const lessons: PostmortemLesson[] = raw.map((l) => {
    const proposal = l.proposal_id ? proposalOf(db, row.project_key, l.proposal_id) : null;
    const recurringIn = l.evidence.filter((k) => earlier.has(k));
    return {
      id: l.id,
      text: l.text,
      cause_step: l.cause_step,
      tags: l.tags as PostmortemLesson['tags'],
      evidence: l.evidence,
      route: l.route,
      proposal_id: l.proposal_id,
      proposal_state: proposal?.state ?? null,
      proposal_target: proposal?.target ?? null,
      recurring: recurringIn.length > 0,
      ...(recurringIn.length ? { recurring_in: recurringIn } : {}),
    };
  });
  const answers = parse<Answer[]>(row.planning_miss_answers, []);
  return {
    epic: epicId,
    midflight: midflight.counts,
    coverage_gaps: row.coverage_gap_count,
    signals: parse<Record<string, number>>(row.signals, {}),
    lessons,
    answers,
    planning_misses: midflight.planning_misses,
    unanswered: unansweredOf(midflight.planning_misses, lessons, answers),
    set_by: row.set_by,
    set_at: row.updated_at,
  };
}

/**
 * FR-404: why the epic's postmortem holds its Release, or null when it
 * doesn't: `{ set: false }` when it isn't written, else the planning misses
 * nothing answers.
 */
export function postmortemHold(
  db: Db,
  epicId: string,
): { set: false; items: [] } | { set: true; items: string[] } | null {
  const pm = postmortemOf(db, epicId);
  if (!pm) return { set: false, items: [] };
  const left = pm.unanswered ?? [];
  return left.length > 0 ? { set: true, items: left } : null;
}
