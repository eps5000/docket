/**
 * The context bundle (BUILD_SPEC §5.15; MCP_SPEC §5.2 `get_context`;
 * FR-040): everything an agent needs to work on an item, in one bounded,
 * response. It changes nothing, except that an answer it shows is given
 * (DKT-649).
 *
 * **Sections, in priority order:**
 * 1. essentials: title, status, outcome, acceptance, the questions and the
 *    answers that are ready (cut open questions first, then acceptance and
 *    outcome, then the newest answers; what is cut stays unread and is
 *    marked; the most urgent question is never cut), and a *count* of unread owner notes (never delivered here:
 *    `get_item` delivers them and marks them read);
 * 2. active decision records in scope, owner records first (decisions.ts
 *    `inScopeOf`, the one scope rule);
 * 3. the epic's outcome, and the briefs of the item's labels;
 * 4. blockers (cleared or what each waits for, from B11's `BlockIndex`)
 *    and dependents. `blocked_by` is a safety fact (MCP_SPEC §3.1: the
 *    text says "none" when it is empty), so unresolved blockers are kept
 *    with the essentials; only cleared ones and dependents can be cut;
 * 4b. the current step (decision 33): the step in state `current`, else the
 *    first `todo`, with its details, cut inline with a marker that points
 *    at `get_step`, or left out with one when nothing of it fits;
 * 4c. problems (decision 37): the item's open problems in the owner's words
 *    (what's wrong, what fixes it, who acts, with the ID `propose_resolution`
 *    takes) and its newest proposed resolutions with the owner's choice;
 *    rendered after shared changes; when they don't fit, resolutions go
 *    first, then problems from the end, with a marker;
 * 4d. shared changes (decision 36): the item's declaration, other in-flight
 *    items' declared changes to its parts, up to 30 other in-flight
 *    declarations, its leases and radar findings (`get_context.shared`);
 *    rendered after the Workflow notes, cut before them;
 * 5. the project's Workflow notes (decision 29; agent-files.ts), the
 *    current non-empty version, else Docket's default labelled as such
 *    (DKT-60 FR-202, `effectiveNotes`): placed after sections 1–4, so it is the
 *    first of 1–5 to be cut; a cut is marked inline (`…truncated`), and
 *    notes left out entirely get a `…truncated; workflow notes …` line;
 * 6. Markdown planning documents on the item and its epic, newest version
 *    of each: text until the budget runs out, then names and versions;
 * 7. the latest decided review round: its verdicts and notes;
 * 8. on an epic, the decisions the owner's answers wrote on its tickets
 *    (DKT-570): listed with the decisions, but placed last, so they never
 *    crowd out a section above.
 *
 * **Budgets:** `small` 1,000, `medium` 3,000, `large` 8,000 tokens, counted
 * as characters ÷ 4 on the compact text (`renderContext`, the exact text
 * block the tool returns). Sections are filled in order, so essentials and
 * decisions are never cut while anything below them is kept. A cut is
 * always marked: a `…` at the cut, and a `…truncated; <what>; <how to read
 * it>` line (a planning document's own line says which version to read).
 *
 * Every fit check renders the bundle with the markers of the sections not
 * yet placed counted as if they were omitted, so the final text can only
 * be smaller than the last check.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluate } from './workflow/engine.js';
import { withPrint } from './workflow/token.js';
import {
  WAIT_FLAG_KINDS,
  activityText,
  coordinatorParkText,
  renderContext,
  type ContextBundle,
  type ContextShared,
  type Status,
} from '@docket/shared';
import type { ContextService, ReadContext, ServiceDeps } from './contracts.js';
import { currentTarget, effectiveNotes } from './agent-files.js';
import { targetName } from './agent-proposals.js';
import { proposalActionText, proposalTarget } from './needs-you-routing.js';
import { decisionPrint, inScopeOf, labelsOf, ticketAnswerOf } from './decisions.js';
import { applicableGrants, rejectedGrants } from './owner-grants.js';
import { BlockIndex, activeLead, coordinatorParkOf, currentSteps, requireItem } from './model.js';
import { contextResolutions } from './problems.js';
import { knownGapsView } from './epic-readiness.js';
import { releaseHoldOf } from './release.js';
import { epicMidflight, midflightByEpic } from './midflight.js';
import { openPlanningRequestOf, planningStepsOf } from './epic-planning.js';
import { planningApprovalFacts, usesLegacyPlanningBridge } from './workflow/planning-approval.js';
import { postmortemOf } from './postmortem.js';
import { openPartialExit } from './exit-reports.js';
import { pausedForAgents, projectPause } from './project-pause.js';
import { resolveSwitches } from './workflow-switches.js';
import { callingRun } from './questions/rights.js';
import { answersIn, discussionsIn, questionsFor } from './questions/shown.js';
import { storedActivity } from './run-activity.js';
import { WaitReader } from './wait.js';
import { waitKindsOf } from './wait-kind.js';
import { ownerStepsOf } from './owner-step-requirements.js';
import { estimateView } from './estimate.js';

const WAIT_KINDS: ReadonlySet<string> = new Set(WAIT_FLAG_KINDS);

/** Approximate tokens per budget (BUILD_SPEC §5.15). */
export const CONTEXT_BUDGETS = { small: 1_000, medium: 3_000, large: 8_000 } as const;

/** The smallest piece of cut text worth showing (shorter, and it is left out). */
const MIN_CUT = 40;

type Bundle = ContextBundle;
type Decision = Bundle['decisions'][number];
type Doc = Bundle['planning_docs'][number];
type Step = NonNullable<Bundle['current_step']>;

/** `text` cut to at most `n` characters, at a word boundary when one is near, ending in `…`. */
export function cutText(text: string, n: number): string {
  if (text.length <= n) return text;
  let head = text.slice(0, Math.max(0, n - 1));
  const space = head.search(/\s\S*$/);
  if (space > n * 0.8) head = head.slice(0, space);
  return `${head.trimEnd()}…`;
}

/**
 * The longest cut of `text` (≥ MIN_CUT characters) for which `fits(cut)`
 * holds, or null when none does. Binary search: fitting is monotonic in length.
 */
function longestFit(text: string, fits: (cut: string) => boolean): string | null {
  let lo = MIN_CUT;
  let hi = text.length - 1;
  let best: string | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cut = cutText(text, mid);
    if (fits(cut)) {
      best = cut;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0) ?? '';

/** "workflow notes RCP v3", or "workflow notes Docket default 1.0" (DKT-60 FR-202). */
function notesName(wf: NonNullable<Bundle['workflow']>): string {
  return wf.source === 'default'
    ? `workflow notes ${wf.default_version ?? "Docket's default"}`
    : `workflow notes ${wf.project} v${wf.version_no}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function createContextService(deps: ServiceDeps): ContextService {
  return {
    getContext(r, input, opts) {
      const bundle = assemble(r, deps, input.id, input.budget ?? 'medium');
      if (opts?.give === false) return bundle;
      // Given once (DKT-649): only the answers that are still in it after the cuts.
      deps.services().messages.markDelivered(r, {
        item_id: bundle.item.id,
        owner_note_ids: [],
        question_ids: answersIn(bundle.item),
        discussion_ids: discussionsIn(bundle.item),
      });
      return bundle;
    },
  };
}

/** Everything the bundle could hold, before the budget is applied. */
interface Full {
  /** The questions whose answers this agent may have now. */
  ready: string[];
  workflow_state: NonNullable<Bundle['workflow_state']>;
  item: Bundle['item'];
  decisions: Decision[];
  grants: NonNullable<Bundle['grants']>;
  grant_rejections: NonNullable<Bundle['grant_rejections']>;
  epic: Bundle['epic'];
  labels: Bundle['labels'];
  blockers: Bundle['blockers'];
  dependents: Bundle['dependents'];
  step: Step | null;
  pending_proposals: NonNullable<Bundle['pending_proposals']>;
  workflow: Bundle['workflow'];
  shared: ContextShared;
  problems: NonNullable<Bundle['problems']>;
  resolutions: NonNullable<Bundle['resolutions']>;
  docs: (Doc & { full: string | null })[];
  last_review: Bundle['last_review'];
  wait?: NonNullable<Bundle['wait']>;
  wait_kind?: NonNullable<Bundle['wait_kind']>;
  /** Decision 58: known gaps to shape, each with how it was settled. */
  known_gaps?: NonNullable<Bundle['known_gaps']>;
  owner_steps?: NonNullable<Bundle['owner_steps']>;
  owner_steps_total?: number;
  /** Decision 64: on the finish line, the open bugs in its epic. */
  release_hold?: NonNullable<Bundle['release_hold']>;
  /** DKT-60 FR-405: the epic's mid-flight tickets with their reasons, or the ticket's own. */
  midflight?: NonNullable<Bundle['midflight']>;
  /** DKT-60 FR-405: on a started or closed epic, its postmortem; null while not written. */
  postmortem?: Bundle['postmortem'];
  /** DKT-153: on an Inbox or Planning epic, the owner's planning request. */
  planning_request?: NonNullable<Bundle['planning_request']>;
  planning_steps?: NonNullable<Bundle['planning_steps']>;
  finished_partly?: NonNullable<Bundle['finished_partly']>;
  waiting_runs?: NonNullable<Bundle['waiting_runs']>;
  /** Decision 53: the line an agent reads while the owner has this project paused. */
  paused?: string;
  /** DKT-60 FR-103: the switches in force and their source, after `rules: `. */
  rules: string;
}

function gather(r: ReadContext, deps: ServiceDeps, id: string): Full {
  const { db } = r;
  const sql = db.sqlite;
  const row = requireItem(db, id);
  const proposals = sql
    .prepare(
      `SELECT p.id, p.project_key, p.file_key, p.content, p.reason,
    count(*) OVER() AS total FROM agent_file_proposals p JOIN runs ru ON ru.id = p.run_id
    WHERE ru.item_id = ? AND p.state = 'pending' ORDER BY p.created_at DESC, p.id DESC LIMIT 5`,
    )
    .all(id) as {
    id: string;
    project_key: string | null;
    file_key: string;
    content: string;
    reason: string;
    total: number;
  }[];
  const pending_proposals = {
    total: proposals[0]?.total ?? 0,
    rows: proposals.map((proposal) => {
      const project = proposal.project_key ?? 'default';
      const current = currentTarget(db, proposal.file_key, proposal.project_key);
      return {
        id: proposal.id,
        summary: proposalActionText(
          project,
          targetName(proposal.file_key),
          proposal.reason,
          current?.content ?? '',
          proposal.content,
        ),
        target: proposalTarget(project, proposal.file_key, proposal.id),
      };
    }),
  };
  const pause = projectPause(db, row.project_key);
  const labels = labelsOf(db, row.id);

  const { shown, ready } = questionsFor(r, deps, row.id, { run: callingRun(r) });
  // Counted, never delivered (§5.15): `get_item` marks them read.
  const notes = sql
    .prepare('SELECT count(*) AS n FROM owner_notes WHERE item_id = ? AND read_by_agent_at IS NULL')
    .get(row.id) as { n: number };
  const acceptance = (
    sql
      .prepare('SELECT text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id')
      .all(row.id) as { text: string }[]
  ).map((a) => a.text);

  const epicRow = row.epic_id
    ? (sql.prepare('SELECT id, title, outcome_md FROM items WHERE id = ?').get(row.epic_id) as
        { id: string; title: string; outcome_md: string } | undefined)
    : undefined;

  const labelRows = sql
    .prepare(
      `SELECT name, brief_md FROM labels WHERE project_key = ? AND name IN (SELECT value FROM json_each(?)) ORDER BY name`,
    )
    .all(row.project_key, JSON.stringify(labels)) as { name: string; brief_md: string }[];

  // Blockers and dependents, judged by the one evaluator (B11's BlockIndex).
  const index = new BlockIndex(db);
  const core = (otherId: string) =>
    sql.prepare('SELECT id, title, status, outcome_md FROM items WHERE id = ?').get(otherId) as {
      id: string;
      title: string;
      status: Status;
      outcome_md: string;
    };
  const blockers = (index.blockers.get(row.id) ?? []).map((link) => {
    const b = core(link.from_id);
    const waiting = index.waitingFor(link);
    return {
      id: b.id,
      title: b.title,
      status: b.status,
      cleared: waiting === null,
      waiting_for: waiting,
      merge_detail: index.mergeDetail(link),
      outcome_first_line: firstLine(b.outcome_md),
    };
  });
  const dependents = (index.dependents.get(row.id) ?? []).map((link) => {
    const d = core(link.to_id);
    return { id: d.id, title: d.title, status: d.status };
  });

  // The step to work on (decision 33): the one in state `current`, else the first `todo`.
  const steps = currentSteps(db, row.id);
  const open = steps.find((s) => s.state === 'current') ?? steps.find((s) => s.state === 'todo');
  const step: Step | null = open
    ? {
        id: open.id,
        text: open.text,
        state: open.state,
        source: open.source,
        details_md: open.details_md,
        details_version: open.details_version,
        truncated: false,
      }
    : null;

  // A task session starts from its immutable brief and named sections. Do not read
  // the item's or epic's whole planning documents merely to assemble context.
  const taskRun =
    r.actor.run_id && r.actor.session_id
      ? sql
          .prepare(
            `SELECT 1 FROM runs WHERE id = ? AND item_id = ? AND session_id = ?
         AND json_type(external, '$.docket_task') IS NOT NULL LIMIT 1`,
          )
          .get(r.actor.run_id, row.id, r.actor.session_id)
      : null;
  const docRows = taskRun
    ? []
    : (sql
        .prepare(
          `SELECT d.item_id, d.name, v.version_no, v.mime, v.path
       FROM documents d JOIN document_versions v ON v.document_id = d.id
       WHERE d.item_id IN (SELECT value FROM json_each(?)) AND d.kind = 'planning'
         AND v.version_no = (SELECT max(version_no) FROM document_versions WHERE document_id = d.id)
       ORDER BY CASE WHEN d.item_id = ? THEN 0 ELSE 1 END, d.name`,
        )
        .all(JSON.stringify([row.id, row.epic_id].filter(Boolean)), row.id) as {
        item_id: string;
        name: string;
        version_no: number;
        mime: string;
        path: string;
      }[]);
  const docs = docRows
    .filter((d) => d.mime === 'text/markdown' || /\.(md|markdown)$/i.test(d.name))
    .map((d) => {
      let full: string | null = null;
      try {
        full = readFileSync(join(deps.config.paths.docs, d.path), 'utf8').trim();
      } catch {
        full = null; // Missing on disk: name and version only, marked.
      }
      return { name: d.name, version_no: d.version_no, content_md: null, truncated: true, full };
    });

  // The latest decided review round on the item.
  const packet = sql
    .prepare(
      `SELECT id, round FROM packets WHERE item_id = ? AND state = 'decided' ORDER BY round DESC LIMIT 1`,
    )
    .get(row.id) as { id: string; round: number } | undefined;
  const last_review = packet
    ? {
        round: packet.round,
        items: (
          sql
            .prepare(
              `SELECT h.text, rd.kind, rd.note FROM review_decisions rd JOIN hr_items h ON h.id = rd.hr_item_id
               WHERE rd.packet_id = ? ORDER BY h.position, h.id`,
            )
            .all(packet.id) as {
            text: string;
            kind: 'approve' | 'changes' | 'defer';
            note: string | null;
          }[]
        ).map((x) => ({ text: x.text, kind: x.kind, note: x.note })),
      }
    : null;

  // DKT-571: the token a read gives, with the print of the decisions this reader sees,
  // counted in the budget at its full length.
  const printed = <T extends { token: string }>(state: T): T => ({
    ...state,
    token: withPrint(state.token, decisionPrint(db, row.id, r.actor.kind !== 'owner')),
  });
  return {
    ready,
    workflow_state: printed(evaluate(db, row.id, r.now, { config: deps.config })),
    item: {
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
      priority: row.priority,
      outcome_md: row.outcome_md,
      acceptance,
      ...shown,
      version: row.version,
      ...(() => {
        const estimate = estimateView(row);
        return estimate ? { estimate } : {};
      })(),
      unread_owner_notes: notes.n,
    },
    decisions: inScopeOf(db, { ...row, labels }, { forAgent: r.actor.kind !== 'owner' }),
    grants: applicableGrants(r, id),
    grant_rejections: rejectedGrants(r, id),
    epic: epicRow ? { id: epicRow.id, title: epicRow.title, outcome_md: epicRow.outcome_md } : null,
    labels: labelRows.map((l) => ({ name: l.name, brief_md: l.brief_md })),
    blockers,
    dependents,
    step,
    pending_proposals,
    // DKT-60 FR-202: the project's own notes, else Docket's default, labelled.
    workflow: (() => {
      const wf = effectiveNotes(db, row.project_key);
      return wf
        ? {
            project: wf.project,
            version_no: wf.version_no,
            content_md: wf.content_md,
            truncated: false,
            source: wf.source,
            default_version: wf.default_version,
          }
        : null;
    })(),
    shared: deps.services().sharedChanges.contextFor(r, { item_id: id, max_chars: Infinity }),
    // Decision 37: the item's open problems, acknowledged or not, in the owner's words.
    problems: [
      ...deps
        .services()
        .views.itemProblems(r, row.id)
        // Decision 45: a wait flag is on the card below, with its next step.
        .filter((p) => p.id && p.explanation && !WAIT_KINDS.has(p.kind))
        .map((p) => ({
          id: p.id!,
          kind: p.kind,
          what: p.explanation!.what,
          fix: p.explanation!.fix,
          who: p.explanation!.who,
          who_text: p.explanation!.who_text,
        })),
      // Decision 53: their fixes say to resume, which a paused project can't do.
      ...(pause ? [] : runActivityRows(r, row.id)),
      ...(pause ? [] : coordinatorParkRows(r, row.id)),
    ],
    resolutions: contextResolutions(db, row.id),
    docs,
    last_review: last_review && last_review.items.length > 0 ? last_review : null,
    ...waitSections(r, row.id, index),
    ...waitKindSection(r, deps, row.id, index),
    ...(pause ? { paused: pausedForAgents(row.project_key, pause) } : {}),
    rules: resolveSwitches(db, row.project_key).rules,
    ...knownGapsSection(row.known_gaps),
    ...(() => {
      const steps = ownerStepsOf(db, row);
      return steps.length
        ? {
            owner_steps: steps.slice(0, 3).map((step) => ({
              ...step,
              text: step.text.length > 100 ? `${step.text.slice(0, 99)}…` : step.text,
            })),
            owner_steps_total: steps.length,
          }
        : {};
    })(),
    ...releaseHoldSection(r, row),
    ...midflightSection(r, row),
    ...postmortemSection(r, row),
    ...planningRequestSection(row),
    ...(row.type === 'Epic' && row.status === 'planning'
      ? (() => {
          const approval = planningApprovalFacts(db, row.id);
          const legacyBridge = !approval.has_rows && usesLegacyPlanningBridge(db, row.id);
          const planning_steps = planningStepsOf(
            db,
            row,
            approval,
            legacyBridge,
            !legacyBridge || deps.config.engineWrites.includes('planning'),
          );
          return { planning_steps };
        })()
      : {}),
    ...finishedPartlySection(r, row.id),
  };
}

/** DKT-153: the owner's planning request on an Inbox or Planning epic, picked up or not. */
function planningRequestSection(
  row: Parameters<typeof openPlanningRequestOf>[0],
): Pick<Full, 'planning_request'> {
  const request = openPlanningRequestOf(row);
  return request ? { planning_request: request } : {};
}

/** Decision 61: the last lead's partial exit, while nobody has acted on it. */
function finishedPartlySection(r: ReadContext, id: string): Pick<Full, 'finished_partly'> {
  const open = openPartialExit(r.db, id);
  if (!open) return {};
  return {
    finished_partly: {
      run_id: open.run.id,
      label: open.run.label,
      via: open.exit.via,
      at: open.exit.at,
      left: open.exit.left,
    },
  };
}

/** Decision 67: on its epic's Release, the other open tickets and bugs that hold it. */
function releaseHoldSection(
  r: ReadContext,
  row: { id: string; epic_id: string | null; type: Bundle['item']['type'] },
): Pick<Full, 'release_hold'> {
  const hold = releaseHoldOf(r.db, row);
  return hold ? { release_hold: hold } : {};
}

/** DKT-60 FR-405: on a started epic, every ticket added mid-flight; on such a ticket, its own. */
function midflightSection(
  r: ReadContext,
  row: { id: string; epic_id: string | null; type: Bundle['item']['type'] },
): Pick<Full, 'midflight'> {
  if (row.type === 'Epic') {
    const m = epicMidflight(r.db, row);
    return m ? { midflight: m } : {};
  }
  if (!row.epic_id) return {};
  const m = midflightByEpic(r.db, [row.epic_id]).get(row.epic_id);
  const own = m?.added.find((t) => t.id === row.id);
  return m && own ? { midflight: { ...m, added: [own] } } : {};
}

/** DKT-60 FR-405: an epic's postmortem once it started; null while it isn't written. */
function postmortemSection(
  r: ReadContext,
  row: { id: string; type: Bundle['item']['type']; status: Bundle['item']['status'] },
): Pick<Full, 'postmortem'> {
  if (row.type !== 'Epic') return {};
  const pm = postmortemOf(r.db, row.id);
  if (pm) return { postmortem: pm };
  return row.status === 'progress' || row.status === 'review' ? { postmortem: null } : {};
}

/** Decision 58: the ticket's known gaps, for the implementer to shape. */
function knownGapsSection(raw: unknown): Pick<Full, 'known_gaps'> {
  const view = knownGapsView(raw);
  return view ? { known_gaps: view } : {};
}

/** Decision 57: Queued, Blocked or Held, from the one classification. */
function waitKindSection(
  r: ReadContext,
  deps: ServiceDeps,
  id: string,
  index: BlockIndex,
): Pick<Full, 'wait_kind'> {
  const wait = waitKindsOf(r.db, r.now, index, deps.config).of(id);
  return wait ? { wait_kind: { kind: wait.kind, text: wait.text } } : {};
}

/** Decision 45: the item's parked lead's wait, and the parked runs this item would free. */
function waitSections(
  r: ReadContext,
  id: string,
  index: BlockIndex,
): Pick<Full, 'wait' | 'waiting_runs'> {
  const reader = new WaitReader(r.db, r.now, index);
  const lead = activeLead(r.db, id);
  const waiting = reader.waitersOn(id);
  return {
    ...(lead?.state === 'parked' ? { wait: reader.card(lead) } : {}),
    ...(waiting.total > 0 ? { waiting_runs: waiting } : {}),
  };
}

/**
 * Decision 42: newer activity on the item's lead run, for its coordinator. Not a
 * Problem: it never reaches Needs you, and nothing here changes the run.
 */
function runActivityRows(r: ReadContext, id: string): NonNullable<Bundle['problems']> {
  const lead = activeLead(r.db, id);
  const flag = lead ? storedActivity(lead)?.flag : null;
  if (!lead || !flag) return [];
  return [
    {
      id: `run_activity:${lead.id}`,
      kind: 'run_activity',
      what: `${id}: ${activityText(flag)}. Its status may be out of date.`,
      fix: 'Check what changed, then resume it or correct it with update_run_status.',
      who: 'agent',
      who_text: 'Its coordinator',
    },
  ];
}

/**
 * Decision 44: a coordinator's time-limited park on the item's lead, holding or
 * just run out. Like the activity row, it isn't a Problem and never reaches Needs you.
 */
function coordinatorParkRows(r: ReadContext, id: string): NonNullable<Bundle['problems']> {
  const lead = activeLead(r.db, id);
  const park = lead ? coordinatorParkOf(lead) : null;
  if (!lead || !park) return [];
  return [
    {
      id: `coordinator_park:${lead.id}`,
      kind: 'coordinator_park',
      what: `${id}: ${coordinatorParkText(park, new Date(r.now))}.`,
      fix: park.ended_at
        ? 'If you hold this run, make any write with its run_id to continue.'
        : "If you hold this run, any write with its run_id resumes it; reads don't. Its coordinator can renew or end the park with update_run_status.",
      who: 'agent',
      who_text: `Its coordinator (${park.by})`,
    },
  ];
}

/** Apply the budget: fill the sections in priority order, marking every cut. */
export function assemble(
  r: ReadContext,
  deps: ServiceDeps,
  id: string,
  budget: Bundle['budget'],
): Bundle {
  const full = gather(r, deps, id);
  const now = new Date(r.now);
  const maxChars = CONTEXT_BUDGETS[budget] * 4;
  // `blocked_by` is a safety fact (MCP_SPEC §3.1): the text says "none" when the list is
  // empty, so unresolved blockers travel with the essentials and are never cut. Only
  // cleared blockers and dependents are section 4's to cut.
  const unresolved = full.blockers.filter((x) => !x.cleared);
  const cleared = full.blockers.filter((x) => x.cleared);
  // DKT-570: an epic also shows the answers its tickets' decisions hold. They apply to those
  // tickets only, so they come last and never crowd out a section above them.
  const ticketAnswers =
    full.item.type === 'Epic' ? full.decisions.filter((d) => ticketAnswerOf(id, d)) : [];
  const decisions = full.decisions.filter((d) => !ticketAnswers.includes(d));
  const b: Bundle = {
    workflow_state: full.workflow_state,
    item: full.item,
    decisions: [],
    grants: [],
    ...(full.grant_rejections.items.length > 0 ? { grant_rejections: full.grant_rejections } : {}),
    epic: null,
    labels: [],
    blockers: [...unresolved],
    dependents: [],
    current_step: null,
    pending_proposals: undefined,
    workflow: null,
    planning_docs: [],
    last_review: null,
    budget,
    truncated_sections: [],
    // Decision 53: one line, and an agent must see it whatever the budget.
    ...(full.paused ? { paused: full.paused } : {}),
    // DKT-60 FR-103: the switches in force, whatever the budget (no notes: owner-only defaults).
    rules: full.rules,
    // Decision 45: short and bounded, and with the blockers, so it is never cut.
    ...(full.wait ? { wait: full.wait } : {}),
    ...(full.wait_kind ? { wait_kind: full.wait_kind } : {}),
    // Decision 58: what the implementer must shape, with the essentials; never cut.
    ...(full.known_gaps ? { known_gaps: full.known_gaps } : {}),
    ...(full.owner_steps
      ? { owner_steps: full.owner_steps, owner_steps_total: full.owner_steps_total }
      : {}),
    // Decision 64: what holds the release, for the finish line's implementer; never cut.
    ...(full.release_hold ? { release_hold: full.release_hold } : {}),
    // DKT-60 FR-405: why each ticket joined the started epic; bounded, never cut.
    ...(full.midflight ? { midflight: full.midflight } : {}),
    // DKT-60 FR-405: the epic's postmortem, counts and lessons with proposal states; never cut.
    ...(full.postmortem !== undefined ? { postmortem: full.postmortem } : {}),
    // DKT-153: the owner's planning request on the epic; never cut.
    ...(full.planning_request ? { planning_request: full.planning_request } : {}),
    ...(full.planning_steps ? { planning_steps: full.planning_steps } : {}),
    // Decision 61: what the last lead left, never cut.
    ...(full.finished_partly ? { finished_partly: full.finished_partly } : {}),
    ...(full.waiting_runs ? { waiting_runs: full.waiting_runs } : {}),
  };
  const larger = budget === 'large' ? ' left out' : '; ask get_context with a larger budget';

  // Markers for the sections not placed yet, as if each were left out entirely.
  const pending = new Map<string, string>();
  if (decisions.length > 0)
    pending.set(
      'decisions',
      `${plural(decisions.length, 'decision')} in scope; read them with list_decisions in_scope_of ${id}`,
    );
  const ticketAnswersLeft = (shown: number) =>
    `${shown > 0 ? `${shown} of ` : ''}${plural(ticketAnswers.length, 'decision')} from answers on its tickets${shown > 0 ? ' shown' : ''}; read them with list_decisions in_scope_of ${id}`;
  if (ticketAnswers.length > 0) pending.set('ticket_answers', ticketAnswersLeft(0));
  if (full.grants.length > 0)
    pending.set(
      'grants',
      `${plural(full.grants.length, 'typed grant')} in scope; read them with list_grants ${id}`,
    );
  if (full.epic)
    pending.set('epic', `epic ${full.epic.id} outcome; read it with get_item ${full.epic.id}`);
  if (full.labels.length > 0)
    pending.set('labels', `briefs of ${full.labels.map((l) => l.name).join(', ')}${larger}`);
  const linksLeft = (blockers: number, dependents: number) =>
    `${[
      blockers > 0 ? plural(blockers, 'cleared blocker') : null,
      dependents > 0 ? plural(dependents, 'dependent') : null,
    ]
      .filter(Boolean)
      .join(' and ')}; read them with get_item ${id}`;
  if (cleared.length + full.dependents.length > 0)
    pending.set('links', linksLeft(cleared.length, full.dependents.length));
  const stepMarker = (st: Step) =>
    `current step ${st.id}${st.details_md ? ` and its details` : ''}; read it with get_step ${id} ${st.id}`;
  if (full.step) pending.set('step', stepMarker(full.step));
  const proposalFallbackTarget = full.pending_proposals.rows[0]?.target ?? '/agent-files';
  if (full.pending_proposals.total > 0)
    pending.set(
      'proposals',
      `${full.pending_proposals.total} pending agent-file proposals; open ${proposalFallbackTarget}`,
    );
  const problemsMarker = (n: number, m: number) =>
    `${[n > 0 ? plural(n, 'problem') : null, m > 0 ? plural(m, 'proposed resolution') : null]
      .filter(Boolean)
      .join(' and ')}${larger}`;
  if (full.problems.length + full.resolutions.length > 0)
    pending.set('problems', problemsMarker(full.problems.length, full.resolutions.length));
  const sharedMarker =
    full.item.type !== 'Epic' && full.shared.declaration.state === 'not_declared'
      ? `next shaping step: declare_shared_changes ${id} (or none); read parts with list_shared_parts ${id.split('-')[0]!}`
      : `shared changes; read them with list_shared_parts ${id.split('-')[0]!}`;
  pending.set('shared', sharedMarker);
  if (full.workflow) pending.set('workflow', `${notesName(full.workflow)}${larger}`);
  if (full.docs.length > 0)
    pending.set(
      'docs',
      `${plural(full.docs.length, 'planning doc')} (${full.docs.map((d) => `${d.name} v${d.version_no}`).join(', ')}); read them with get_item`,
    );
  if (full.last_review)
    pending.set(
      'review',
      `last review round ${full.last_review.round}; read it with get_review ${id}`,
    );

  // What the questions leave out: answers stay unread, so the reply says that they are there.
  const asked = b.item.questions ?? [];
  const questionsLeft = (): string[] => {
    const given = answersIn(b.item);
    const answers = full.ready.filter((q) => !given.includes(q)).length;
    const others = asked.length - (b.item.questions?.length ?? Math.min(asked.length, 1)) - answers;
    const left = [
      answers > 0 ? plural(answers, 'ready answer') : null,
      others > 0 ? plural(others, 'more question') : null,
    ].filter(Boolean);
    return left.length > 0 ? [`${left.join(' and ')}; read them with get_item ${id}`] : [];
  };
  const placed: string[] = [];
  const markers = (extra: string[] = []) => [
    ...questionsLeft(),
    ...placed,
    ...extra,
    ...pending.values(),
  ];
  const size = (extra: string[] = []) =>
    renderContext({ ...b, truncated_sections: markers(extra) }, { now }).length;
  const fits = (extra: string[] = []) => size(extra) <= maxChars;
  // Once a section is cut, every lower one is left out (and marked): a
  // higher section is never cut while a lower one is kept.
  let room = true;
  const done = (section: string, marker?: string) => {
    pending.delete(section);
    if (marker) placed.push(marker);
    room = false;
  };

  // 1. Essentials: cut last, and only when they alone exceed the budget. The questions that
  // have no answer for this agent go first, except the most urgent one.
  /** Leave the last question out that `may` go, until the rest fits. */
  const cutQuestions = (may: (q: (typeof asked)[number]) => boolean, extra: string[] = []) => {
    const keep = b.item.open_question?.id;
    while (b.item.questions && !fits(extra)) {
      const at = b.item.questions.findLastIndex((q) => q.id !== keep && may(q));
      if (at < 0) break;
      b.item.questions = b.item.questions.filter((_, i) => i !== at);
      // One question is shown as ever.
      if (b.item.questions.length === 1) delete b.item.questions;
      room = false;
    }
  };
  cutQuestions((q) => q.answer === null);
  if (!fits()) {
    const marker = `outcome and acceptance cut; read ${id} with get_item`;
    const item = b.item;
    while (item.acceptance.length > 0 && !fits([marker])) {
      item.acceptance = item.acceptance.slice(0, -1);
    }
    if (!fits([marker])) {
      const outcome = item.outcome_md;
      item.outcome_md =
        longestFit(outcome, (cut) => {
          item.outcome_md = cut;
          return fits([marker]);
        }) ?? '';
    }
    cutQuestions(() => true, [marker]);
    placed.push(marker);
    room = false;
  }

  // 2. Decisions, owner first: whole records while they fit, then one cut, then a count.
  if (room) pending.delete('decisions');
  for (let i = 0; room && i < decisions.length; i++) {
    const d = decisions[i]!;
    b.decisions.push(d);
    const rest = decisions.length - i - 1;
    const restMarker = (shown: number, cutId?: string) =>
      `${shown} of ${plural(decisions.length, 'decision')} shown${cutId ? ` (${cutId} cut)` : ''}; read them with list_decisions in_scope_of ${id}`;
    if (fits(rest > 0 ? [restMarker(i + 1)] : [])) continue;
    b.decisions.pop();
    const marker = restMarker(i + 1, d.id);
    const slim: Decision = { ...d, rationale_md: null };
    b.decisions.push(slim);
    const cut = longestFit(d.decision_md, (text) => {
      slim.decision_md = text;
      return fits([marker]);
    });
    if (cut) {
      slim.decision_md = cut;
      done('decisions', marker);
    } else {
      b.decisions.pop();
      done('decisions', restMarker(i));
    }
    break;
  }

  // 3a. The epic's outcome.
  if (room) pending.delete('grants');
  for (let i = 0; room && i < full.grants.length; i++) {
    b.grants!.push(full.grants[i]!);
    if (fits()) continue;
    b.grants!.pop();
    done(
      'grants',
      `${i} of ${plural(full.grants.length, 'typed grant')} shown; read them with list_grants ${id}`,
    );
  }

  // 3a. The epic's outcome.
  if (room && full.epic) {
    pending.delete('epic');
    const epic = { ...full.epic };
    b.epic = epic;
    if (!fits()) {
      const marker = `epic ${epic.id} outcome cut; read it with get_item ${epic.id}`;
      const cut = longestFit(full.epic.outcome_md, (text) => {
        epic.outcome_md = text;
        return fits([marker]);
      });
      if (cut !== null) {
        epic.outcome_md = cut;
        done('epic', marker);
      } else {
        b.epic = null;
        done('epic', `epic ${full.epic.id} outcome; read it with get_item ${full.epic.id}`);
      }
    }
  }

  // 3b. Label briefs, in name order.
  if (room && full.labels.length > 0) {
    pending.delete('labels');
    const left = (from: number) =>
      `briefs of ${full.labels
        .slice(from)
        .map((l) => l.name)
        .join(', ')}${larger}`;
    for (let i = 0; i < full.labels.length; i++) {
      const label = { ...full.labels[i]! };
      b.labels.push(label);
      const after = i + 1 < full.labels.length ? [left(i + 1)] : [];
      if (fits(after)) continue;
      const marker = left(i);
      const cut = longestFit(full.labels[i]!.brief_md, (text) => {
        label.brief_md = text;
        return fits([marker]);
      });
      if (cut !== null) label.brief_md = cut;
      else b.labels.pop();
      done('labels', marker);
      break;
    }
  }

  // 4. Cleared blockers (unresolved ones are already in), then dependents.
  if (room && cleared.length + full.dependents.length > 0) {
    pending.delete('links');
    let cut = false;
    for (let i = 0; i < cleared.length; i++) {
      b.blockers.push(cleared[i]!);
      const restB = cleared.length - i - 1;
      const restD = full.dependents.length;
      if (fits(restB + restD > 0 ? [linksLeft(restB, restD)] : [])) continue;
      b.blockers.pop();
      done('links', linksLeft(cleared.length - i, full.dependents.length));
      cut = true;
      break;
    }
    if (!cut && full.dependents.length > 0) {
      b.dependents = full.dependents;
      if (!fits()) {
        b.dependents = [];
        done('links', linksLeft(0, full.dependents.length));
      }
    }
  }

  // 4b. The current step: whole while it fits, else its details cut inline (the renderer
  // marks the cut and points at get_step), else left out with a marker.
  if (room && full.step) {
    pending.delete('step');
    const source = full.step;
    const st = { ...source };
    b.current_step = st;
    if (!fits()) {
      // The details cut inline; failing that, the header line with the marker; failing that,
      // left out with a marker. Either way, every lower section is left out.
      if (source.details_md !== null) {
        st.truncated = true;
        st.details_md =
          longestFit(source.details_md, (text) => {
            st.details_md = text;
            return fits();
          }) ?? null;
      }
      if (fits()) room = false;
      else {
        b.current_step = null;
        done('step', stepMarker(source));
      }
    }
  }

  // Short proposal previews point to the full line diff; never paste replacement text.
  if (room && full.pending_proposals.total > 0) {
    pending.delete('proposals');
    b.pending_proposals = { ...full.pending_proposals, rows: [...full.pending_proposals.rows] };
    while (b.pending_proposals.rows.length > 0 && !fits()) b.pending_proposals.rows.pop();
    if (b.pending_proposals.rows.length === 0) {
      delete b.pending_proposals;
      done(
        'proposals',
        `${full.pending_proposals.total} pending agent-file proposals; open ${proposalFallbackTarget}`,
      );
    } else if (b.pending_proposals.rows.length < full.pending_proposals.total) {
      done(
        'proposals',
        `${full.pending_proposals.total - b.pending_proposals.rows.length} more pending proposals; open ${proposalFallbackTarget}`,
      );
    }
  }

  // 4c. Problems (decision 37; BUILD_SPEC §5.15): kept whole while they fit; else the
  // resolutions go first, then problems from the end, with a marker for what was left out.
  if (room && full.problems.length + full.resolutions.length > 0) {
    pending.delete('problems');
    b.problems = [...full.problems];
    b.resolutions = [...full.resolutions];
    const left = () =>
      problemsMarker(
        full.problems.length - b.problems!.length,
        full.resolutions.length - b.resolutions!.length,
      );
    if (!fits()) {
      while (b.resolutions.length > 0 && !fits([left()])) b.resolutions.pop();
      while (b.problems.length > 0 && !fits([left()])) b.problems.pop();
      const marker = left();
      if (b.problems.length === 0) delete b.problems;
      if (b.resolutions.length === 0) delete b.resolutions;
      done('problems', marker);
    }
  }

  // 4d. Shared changes (decision 36; BUILD_SPEC §5.21 Context): the declaration, the other
  // in-flight items' changes to its parts, other in-flight declarations, leases and radar
  // findings. When it doesn't fit, other in-flight declarations go first, then overlapping
  // ones (marked `truncated`); failing that, it's left out with a marker.
  if (room) {
    pending.delete('shared');
    const src = full.shared;
    const sh: ContextShared = {
      ...src,
      overlapping: [...src.overlapping],
      in_flight: [...src.in_flight],
    };
    b.shared = sh;
    if (!fits()) {
      sh.truncated = true;
      while (sh.in_flight.length > 0 && !fits()) sh.in_flight.pop();
      while (sh.overlapping.length > 0 && !fits()) sh.overlapping.pop();
      if (fits()) room = false;
      else {
        delete b.shared;
        done('shared', sharedMarker);
      }
    }
  }

  // 5. The project's Workflow notes: whole while they fit, else cut inline (the renderer
  // marks it), else left out with a marker. Cut before anything in sections 1–4.
  if (room && full.workflow) {
    pending.delete('workflow');
    const source = full.workflow;
    const wf = { ...source };
    b.workflow = wf;
    if (!fits()) {
      wf.truncated = true;
      const cut = longestFit(source.content_md, (text) => {
        wf.content_md = text;
        return fits();
      });
      if (cut !== null) {
        wf.content_md = cut;
        room = false;
      } else {
        b.workflow = null;
        done('workflow', `${notesName(source)}${larger}`);
      }
    }
  }

  // 6. Planning documents: names and versions first, then text until the budget runs out.
  if (room && full.docs.length > 0) {
    pending.delete('docs');
    const names = (from: number) =>
      `${plural(full.docs.length - from, 'more planning doc')}; read with get_item document_name`;
    const docs: Doc[] = [];
    b.planning_docs = docs;
    for (let i = 0; i < full.docs.length; i++) {
      const d = full.docs[i]!;
      docs.push({ name: d.name, version_no: d.version_no, content_md: null, truncated: true });
      if (fits(i + 1 < full.docs.length ? [names(i + 1)] : [])) continue;
      docs.pop();
      done('docs', names(i));
      break;
    }
    for (let i = 0; room && i < docs.length; i++) {
      const text = full.docs[i]!.full;
      const doc = docs[i]!;
      if (text === null) continue; // Unreadable: name and version, marked.
      doc.content_md = text;
      doc.truncated = false;
      if (fits()) continue;
      doc.truncated = true;
      const cut = longestFit(text, (t) => {
        doc.content_md = t;
        return fits();
      });
      doc.content_md = cut;
      room = false;
      break; // The budget ran out: the rest stay names and versions.
    }
  }

  // 7. The last review round.
  if (room && full.last_review) {
    pending.delete('review');
    const review = full.last_review;
    const items: NonNullable<Bundle['last_review']>['items'] = [];
    b.last_review = { round: review.round, items };
    const left = (n: number) =>
      `${plural(n, 'more review verdict')} from round ${review.round}; read them with get_review ${id}`;
    for (let i = 0; i < review.items.length; i++) {
      items.push(review.items[i]!);
      const rest = review.items.length - i - 1;
      if (fits(rest > 0 ? [left(rest)] : [])) continue;
      items.pop();
      if (items.length === 0) {
        b.last_review = null;
        done('review', `last review round ${review.round}; read it with get_review ${id}`);
      } else {
        done('review', left(review.items.length - i));
      }
      break;
    }
  }

  // 8. The decisions the owner's answers wrote on the epic's tickets (DKT-570): whole while
  // they fit, after everything else.
  if (room && ticketAnswers.length > 0) {
    pending.delete('ticket_answers');
    for (let i = 0; i < ticketAnswers.length; i++) {
      b.decisions.push(ticketAnswers[i]!);
      const rest = ticketAnswers.length - i - 1;
      if (fits(rest > 0 ? [ticketAnswersLeft(i + 1)] : [])) continue;
      b.decisions.pop();
      done('ticket_answers', ticketAnswersLeft(i));
      break;
    }
  }

  b.truncated_sections = markers();
  return b;
}
