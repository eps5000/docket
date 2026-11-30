/**
 * Onboarding (owner decision 31; BUILD_SPEC §5.20; FR-135–FR-140; MCP_SPEC
 * §5.11; tasks.md T164): `onboard_project`, `finish_onboarding`, the `onboard`
 * prompt's guide, and the owner's list and *Mark reviewed*.
 *
 * - **Start** (`onboard_project`, agents only): a free key creates the project
 *   (name required; `created_by` is the caller, `project.created`); a live
 *   key adopts it; a deleted key still being cleaned up is `conflict`, as for
 *   imports. Then a session starts (`onboarding.started`). The same client
 *   calling again while its own session is in progress gets that session back
 *   and writes nothing; another client's session in progress is `forbidden`.
 * - **Tagging:** every event the client writes on the project while its
 *   session is in progress carries `data.onboarding_session` (write.ts;
 *   onboarding-tag.ts has the rule). `changesOf` counts them.
 * - **Finish** (`finish_onboarding`): the session's own client only; ready for
 *   review, with the summary, questions and counts (`onboarding.finished`,
 *   for you).
 * - **Review** (owner): *Mark reviewed* (`onboarding.reviewed`). An
 *   agent-created project shows `created_by` until one of its sessions is
 *   reviewed (views.ts).
 * - **Safety:** while a session is in progress its client can't move items
 *   to Ready (items.ts), and agents never change project settings or delete
 *   projects (projects.ts).
 */
import {
  LIMITS,
  ONBOARDING_GUIDE_KEY,
  ToolError,
  WORKFLOW_KEY,
  onboardingKitInputSchema,
  validationError,
  type OnboardingChange,
  type OnboardingChanges,
  type OnboardingKit,
  type OnboardingKitInput,
  type OnboardingSession,
  type OnboardingSessionKit,
  type OnboardingState,
} from '@docket/shared';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { currentWorkflow, effectiveText, templateDefault } from './agent-files.js';
import type { OnboardingService, ServiceDeps } from './contracts.js';
import { newId } from './ids.js';
import { callerName } from './model.js';
import { approveKit, type KitHelpers } from './onboarding-kit.js';
import { insertProject } from './projects.js';
import {
  createReconciliationTicket,
  openReconciliation,
  transitionRoom,
  withTransition,
} from './reconciliation.js';
import type { WriteContext } from './write.js';

interface SessionRow {
  id: string;
  project_key: string;
  started_by: string;
  client: string;
  run_id: string | null;
  started_at: string;
  state: OnboardingState;
  summary: string | null;
  questions: string;
  finished_at: string | null;
  reviewed_at: string | null;
}

/** Event types that count as enriching an item that existed before the session. */
const ENRICHING = new Set([
  'item.updated',
  'item.status_changed',
  'link.added',
  'link.updated',
  'document.added',
  'human_review.declared',
  'decision.published',
  'note.added',
  'producer_note.added',
]);

export interface SessionChanges {
  counts: OnboardingChanges;
  created: Set<string>;
  enriched: Set<string>;
  workflow_proposal_id: string | null;
}

/** What a session changed, from its tagged events (the review card's counts and links). */
export function changesOf(db: Db, session: { id: string; project_key: string }): SessionChanges {
  const rows = db.sqlite
    .prepare(
      `SELECT seq, type, item_id, data FROM events
        WHERE project_key = @key AND json_extract(data, '$.onboarding_session') = @id
       UNION ALL
       SELECT e.seq, e.type, e.item_id, e.data FROM events e JOIN items i ON i.id = e.item_id
        WHERE e.project_key IS NULL AND i.project_key = @key
          AND json_extract(e.data, '$.onboarding_session') = @id
       ORDER BY seq`,
    )
    .all({ key: session.project_key, id: session.id }) as {
    type: string;
    item_id: string | null;
    data: string;
  }[];
  const created = new Set<string>();
  const touched = new Set<string>();
  const documents = new Set<string>();
  let decisions = 0;
  let proposals = 0;
  let workflow: string | null = null;
  for (const row of rows) {
    const data = JSON.parse(row.data) as Record<string, unknown>;
    if (row.type === 'item.created' && row.item_id) created.add(row.item_id);
    else if (ENRICHING.has(row.type) && row.item_id) touched.add(row.item_id);
    if (row.type === 'document.added' && typeof data.document_id === 'string') {
      documents.add(data.document_id);
    }
    if (row.type === 'decision.published') decisions += 1;
    if (row.type === 'agent_file.proposed') {
      proposals += 1;
      if (data.key === 'workflow' && typeof data.proposal_id === 'string') {
        workflow = data.proposal_id;
      }
    }
  }
  const enriched = new Set([...touched].filter((id) => !created.has(id)));
  return {
    counts: {
      created: created.size,
      enriched: enriched.size,
      documents: documents.size,
      decisions,
      proposals,
    },
    created,
    enriched,
    workflow_proposal_id: workflow,
  };
}

/** The items Work shows for the card's links: created, enriched, or both. */
export function onboardingItemIds(
  db: Db,
  sessionId: string,
  change: OnboardingChange | undefined,
): Set<string> {
  const row = db.sqlite
    .prepare('SELECT id, project_key FROM onboarding_sessions WHERE id = ?')
    .get(sessionId) as { id: string; project_key: string } | undefined;
  if (!row) {
    throw new ToolError('not_found', `No onboarding session ${sessionId}.`);
  }
  const c = changesOf(db, row);
  if (change === 'created') return c.created;
  if (change === 'enriched') return c.enriched;
  return new Set([...c.created, ...c.enriched]);
}

function sessionRow(db: Db, id: string): SessionRow | undefined {
  return db.sqlite.prepare('SELECT * FROM onboarding_sessions WHERE id = ?').get(id) as
    SessionRow | undefined;
}

/** The kit's proposal documents (DKT-56 §2.1 step 6), by name. */
export const KIT_DOCUMENTS = {
  constitution: 'kit-constitution.md',
  paragraph: 'kit-agents-paragraph.md',
} as const;

/** What `finish_onboarding` stored about the kit, on its `onboarding.finished` event. */
interface StoredKit extends OnboardingKitInput {
  reconciliation_item_id: string | null;
}

/**
 * DKT-60 FR-203, FR-207: the session's kit, from its `onboarding.finished`
 * event (the stored `kit`), the proposal documents the session put, and the
 * owner's approval (`onboarding.kit_approved`, DKT-78). Absent when the agent
 * reported none.
 */
export function sessionKit(db: Db, sessionId: string): OnboardingSessionKit | undefined {
  const stored = storedKit(db, sessionId);
  if (!stored) return undefined;
  const docs = db.sqlite
    .prepare(
      `SELECT d.id, d.name FROM events e JOIN documents d ON d.id = json_extract(e.data, '$.document_id')
        WHERE e.type = 'document.added' AND json_extract(e.data, '$.onboarding_session') = @id
          AND d.name IN (@constitution, @paragraph)
        ORDER BY e.seq DESC`,
    )
    .all({ id: sessionId, ...KIT_DOCUMENTS }) as { id: string; name: string }[];
  const doc = (name: string) => docs.find((d) => d.name === name)?.id ?? null;
  // DKT-78: the approval records the mode it was approved in, and the ticket after any switch.
  const approved = db.sqlite
    .prepare(
      `SELECT at, json_extract(data, '$.mode') AS mode,
              json_extract(data, '$.reconciliation_item_id') AS ticket
         FROM events WHERE type = 'onboarding.kit_approved'
        AND json_extract(data, '$.onboarding_session') = ? ORDER BY seq DESC LIMIT 1`,
    )
    .get(sessionId) as
    { at: string; mode: OnboardingKitInput['mode'] | null; ticket: string | null } | undefined;
  return {
    mode: approved?.mode ?? stored.mode,
    signals: stored.signals,
    constitution_path: stored.constitution_path,
    ...(stored.inputs ? { inputs: stored.inputs } : {}),
    constitution_document_id: doc(KIT_DOCUMENTS.constitution),
    paragraph_document_id: doc(KIT_DOCUMENTS.paragraph),
    reconciliation_item_id: approved ? approved.ticket : stored.reconciliation_item_id,
    approved_at: approved?.at ?? null,
  };
}

/** The kit as `finish_onboarding` stored it, before any switch; undefined without one. */
function storedKit(db: Db, sessionId: string): StoredKit | undefined {
  const finished = db.sqlite
    .prepare(
      `SELECT json_extract(data, '$.kit') AS kit FROM events
        WHERE type = 'onboarding.finished' AND json_extract(data, '$.onboarding_session') = ?
        ORDER BY seq DESC LIMIT 1`,
    )
    .get(sessionId) as { kit: string | null } | undefined;
  return finished?.kit ? (JSON.parse(finished.kit) as StoredKit) : undefined;
}

function toSession(db: Db, row: SessionRow): OnboardingSession {
  const project = db.sqlite
    .prepare('SELECT name FROM projects WHERE key = ?')
    .get(row.project_key) as { name: string } | undefined;
  const changes = changesOf(db, row);
  const kit = sessionKit(db, row.id);
  return {
    id: row.id,
    project: row.project_key,
    project_name: project?.name ?? row.project_key,
    started_by: row.started_by,
    run_id: row.run_id,
    state: row.state,
    summary: row.summary,
    questions: JSON.parse(row.questions) as string[],
    changes: changes.counts,
    workflow_proposal_id: changes.workflow_proposal_id,
    ...(kit ? { kit } : {}),
    started_at: row.started_at,
    finished_at: row.finished_at,
    reviewed_at: row.reviewed_at,
  };
}

/** Ready-for-review sessions in scope, newest first (Needs you; the badge counts them). */
export function readySessions(db: Db, scope: string): OnboardingSession[] {
  const rows = db.sqlite
    .prepare(
      `SELECT s.* FROM onboarding_sessions s JOIN projects p ON p.key = s.project_key
        WHERE p.deleted_at IS NULL AND s.state = 'ready_for_review' AND (@scope = 'all' OR s.project_key = @scope)
        ORDER BY s.finished_at DESC, s.id DESC`,
    )
    .all({ scope }) as SessionRow[];
  return rows.map((r) => toSession(db, r));
}

/** How many sessions are ready for review in scope (the for-you count). */
export function readySessionCount(db: Db, scope: string): number {
  return (
    db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM onboarding_sessions s JOIN projects p ON p.key = s.project_key
          WHERE p.deleted_at IS NULL AND s.state = 'ready_for_review' AND (@scope = 'all' OR s.project_key = @scope)`,
      )
      .get({ scope }) as { n: number }
  ).n;
}

/** `created_by` as the UI shows it: the agent, until an onboarding of the project is reviewed. */
export const CREATED_BY_SQL = (p: string) =>
  `CASE WHEN EXISTS (SELECT 1 FROM onboarding_sessions s WHERE s.project_key = ${p}.key AND s.state = 'reviewed') THEN NULL ELSE ${p}.created_by END`;

/** The effective guide for `key` (the project's copy if it exists, else the default), filled in. */
function guideFor(db: Db, key: string, name: string | null): string {
  const live = db.sqlite
    .prepare('SELECT name FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(key) as { name: string } | undefined;
  const text = effectiveText(db, ONBOARDING_GUIDE_KEY, live ? key : null);
  if (text === null) {
    throw new ToolError(
      'unavailable',
      'The onboarding guide is not loaded yet; it loads when Docket starts. Ask the owner to restart Docket.',
    );
  }
  return withDefaultTexts(db, text)
    .replaceAll('{{KEY}}', key)
    .replaceAll('{{NAME}}', live?.name ?? name ?? key);
}

/**
 * DKT-60 FR-203: the guide's `{{DEFAULT_NOTES}}`, `{{DEFAULT_CONSTITUTION}}`
 * and `{{DEFAULT_PARAGRAPH}}` are the kit's current templates (the owner's
 * edits, else Docket's), without their leading notes to the owner, so the
 * agent fills in exactly the text the owner tuned. A guide without the
 * placeholders is served as written.
 */
function withDefaultTexts(db: Db, guide: string): string {
  const PLACEHOLDERS = [
    ['{{DEFAULT_NOTES}}', 'template:workflow'],
    ['{{DEFAULT_CONSTITUTION}}', 'template:constitution'],
    ['{{DEFAULT_PARAGRAPH}}', 'template:agents-paragraph'],
  ] as const;
  let out = guide;
  for (const [placeholder, key] of PLACEHOLDERS) {
    if (!out.includes(placeholder)) continue;
    const text = (
      templateDefault(db, key)?.content ?? '(not loaded; ask the owner to restart Docket)'
    )
      .replace(/^\s*<!--[\s\S]*?-->\s*/, '')
      .trim();
    out = out.replaceAll(placeholder, text);
  }
  return out;
}

/** DKT-60 FR-203: the kit `onboard_project` reports: default versions, notes version, own copies. */
function kitOf(db: Db, key: string): OnboardingKit {
  const label = (k: 'template:workflow' | 'template:constitution' | 'template:agents-paragraph') =>
    templateDefault(db, k)?.label ?? 'not loaded';
  const copies = db.sqlite
    .prepare(
      `SELECT key FROM agent_files WHERE project_key = ? AND layer = 'project'
       AND current_version_id IS NOT NULL ORDER BY key`,
    )
    .all(key) as { key: string }[];
  return {
    defaults: {
      workflow: label('template:workflow'),
      constitution: label('template:constitution'),
      agents_paragraph: label('template:agents-paragraph'),
    },
    notes_version: currentWorkflow(db, key)?.version_no ?? 0,
    project_copies: copies.map((c) => c.key),
  };
}

/** `finish_onboarding.kit`, lean in the tool list, checked here in full (MCP_SPEC §5.11). */
const finishKitSchema = z.object({ kit: onboardingKitInputSchema });
function parseKit(kit: unknown): OnboardingKitInput {
  const parsed = finishKitSchema.safeParse({ kit });
  if (!parsed.success) throw validationError('finish_onboarding', finishKitSchema, parsed.error);
  return parsed.data.kit;
}

/** The paths the Transition section lists: the inventory, else the signals. */
const kitPaths = (kit: OnboardingKitInput): string[] =>
  (kit.inputs && kit.inputs.length > 0 ? kit.inputs : kit.signals).map((i) => i.path);

function counts(db: Db, key: string) {
  const n = (sql: string) => (db.sqlite.prepare(sql).get({ key }) as { n: number }).n;
  return {
    items: n('SELECT count(*) AS n FROM items WHERE project_key = @key'),
    jira_items: n(
      'SELECT count(*) AS n FROM items WHERE project_key = @key AND jira_key IS NOT NULL',
    ),
    documents: n('SELECT count(*) AS n FROM documents WHERE project_key = @key'),
  };
}

/**
 * DKT-60 FR-206: put the Transition section naming `ticket` into the session's
 * pending Workflow notes proposal (replacing any the agent wrote). Returns the
 * proposal's ID, or null when there's none to change (a project with notes of
 * its own proposes none). Notes that leave no room for even the compact
 * section are `validation`, undoing the finish.
 */
function addTransition(
  w: WriteContext,
  proposalId: string | null,
  ticket: string,
  paths: string[],
): string | null {
  if (!proposalId) return null;
  const p = w.db.sqlite
    .prepare(
      "SELECT id, content FROM agent_file_proposals WHERE id = ? AND file_key = ? AND state = 'pending'",
    )
    .get(proposalId, WORKFLOW_KEY) as { id: string; content: string } | undefined;
  if (!p) return null;
  const next = withTransition(p.content, ticket, paths);
  if (next === null) {
    // The whole finish is undone (the ticket too), so the agent can make room and finish again.
    const need = transitionRoom(ticket);
    throw new ToolError(
      'validation',
      `Your proposed Workflow notes (${p.id}) are ${p.content.length.toLocaleString('en-US')} characters, and in existing mode Docket adds a Transition section of about ${need} more; notes hold ${LIMITS.workflow_md.toLocaleString('en-US')}. Shorten the notes, propose them again with propose_agent_file_change, then finish again.`,
      {
        details: {
          fields: {
            kit: 'existing mode needs room in the proposed notes for the Transition section',
          },
          proposal_id: p.id,
          length: p.content.length,
          needed: need,
        },
      },
    );
  }
  if (next !== p.content) w.update('agent_file_proposals', p.id, { content: next });
  return p.id;
}

/** What the kit approval (onboarding-kit.ts) reads and writes through. */
const kitHelpers: KitHelpers = {
  session: (db, id) => sessionRow(db, id),
  kit: sessionKit,
  stored: storedKit,
  workflowProposal: (db, session) => changesOf(db, session).workflow_proposal_id,
  addTransition: (w, proposalId, ticket, paths) => {
    addTransition(w, proposalId, ticket, paths);
  },
  toSession: (db, id) => toSession(db, sessionRow(db, id)!),
};

function requireAgent(w: WriteContext, what: string): string {
  if (w.actor.kind !== 'agent' || !w.actor.client) {
    throw new ToolError('forbidden', `Only agents ${what}, through MCP.`);
  }
  return w.actor.client;
}

export function createOnboardingService(deps: ServiceDeps): OnboardingService {
  return {
    start(w, input) {
      const client = requireAgent(w, 'start onboarding');
      const sql = w.db.sqlite;
      const by = callerName(w.db, w.actor);
      const live = sql
        .prepare('SELECT key, name FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(input.key) as { key: string; name: string } | undefined;

      let project: { key: string; name: string; created: boolean };
      if (live) {
        project = { key: live.key, name: live.name, created: false };
      } else {
        const name = input.name?.trim();
        if (!name) {
          throw new ToolError(
            'validation',
            `No project ${input.key} yet: pass name to create it, or check the key with list_projects.`,
            { details: { fields: { name: 'is required to create a project' } } },
          );
        }
        const created = insertProject(w, deps.config.paths.docs, {
          key: input.key,
          name,
          color: input.color,
          created_by: by,
        });
        project = { key: created.key, name: created.name, created: true };
      }

      const open = sql
        .prepare(
          "SELECT * FROM onboarding_sessions WHERE project_key = ? AND state = 'in_progress'",
        )
        .get(project.key) as SessionRow | undefined;
      let sessionId: string;
      if (open) {
        if (open.client !== client) {
          throw new ToolError(
            'forbidden',
            `${open.started_by} is onboarding ${project.key} (since ${open.started_at}). Wait for it to finish, or ask the owner.`,
            {
              current: {
                session_id: open.id,
                started_by: open.started_by,
                started_at: open.started_at,
              },
            },
          );
        }
        // The same client again: its own session, unchanged (MCP_SPEC §5.11).
        sessionId = open.id;
      } else {
        sessionId = newId('onb', Date.parse(w.now));
        const runId =
          w.actor.run_id && sql.prepare('SELECT 1 FROM runs WHERE id = ?').get(w.actor.run_id)
            ? w.actor.run_id
            : null;
        w.insert('onboarding_sessions', {
          id: sessionId,
          project_key: project.key,
          started_by: by,
          client,
          run_id: runId,
          started_at: w.now,
          state: 'in_progress',
          questions: '[]',
        });
        w.event({
          type: 'onboarding.started',
          summary: `${by} started onboarding ${project.name} (${project.key})`,
          project_key: project.key,
          data: { onboarding_session: sessionId, created: project.created },
          objects: [
            { kind: 'onboarding', id: sessionId },
            { kind: 'project', id: project.key },
          ],
        });
      }
      return {
        project,
        session_id: sessionId,
        guide: guideFor(w.db, project.key, project.name),
        existing: counts(w.db, project.key),
        kit: kitOf(w.db, project.key),
      };
    },

    finish(w, input) {
      const client = requireAgent(w, 'finish onboarding');
      // DKT-60 FR-203: the lean `kit` is checked here against its full shape.
      const kit = input.kit === undefined ? undefined : parseKit(input.kit);
      const row = sessionRow(w.db, input.session_id);
      if (!row) {
        throw new ToolError(
          'not_found',
          `No onboarding session ${input.session_id}. Pass the session_id onboard_project returned.`,
        );
      }
      if (row.client !== client) {
        throw new ToolError(
          'forbidden',
          `${row.started_by} started session ${row.id}; only that agent can finish it.`,
        );
      }
      if (row.state !== 'in_progress') {
        throw new ToolError(
          'conflict',
          `Session ${row.id} is already ${row.state === 'reviewed' ? 'reviewed' : 'ready for review'}. Stop here; the owner reviews it from Needs you.`,
          { current: toSession(w.db, row) },
        );
      }
      const sessionChanges = changesOf(w.db, row);
      const changes = sessionChanges.counts;
      const summary = input.summary.trim();
      const questions = (input.questions ?? []).map((q) => q.trim());
      w.update('onboarding_sessions', row.id, {
        state: 'ready_for_review',
        summary,
        questions,
        finished_at: w.now,
      });
      const name =
        (
          w.db.sqlite.prepare('SELECT name FROM projects WHERE key = ?').get(row.project_key) as
            { name: string } | undefined
        )?.name ?? row.project_key;
      // DKT-60 FR-204, FR-206: in existing mode Docket makes the reconciliation ticket (or
      // keeps an open one) and puts the Transition section naming it into the proposed notes.
      let reconciliation: string | null = null;
      let transition: string | null = null;
      if (kit?.mode === 'existing') {
        reconciliation = openReconciliation(w.db, row.project_key);
        if (reconciliation) {
          w.warn(
            `${row.project_key} already has an open reconciliation ticket, ${reconciliation}; Docket kept it rather than make a second.`,
          );
        } else {
          reconciliation = createReconciliationTicket(w, deps.services(), {
            project: row.project_key,
            name,
            inputs: kit.inputs?.length ? kit.inputs : kit.signals,
            source: 'onboarding',
            source_line: `onboarding ${row.id}`,
          });
          if (reconciliation) {
            w.warn(
              `Docket created ${reconciliation}, the reconciliation ticket, in Planning; the owner readies it when approving the kit.`,
            );
          }
        }
        transition = reconciliation
          ? addTransition(w, sessionChanges.workflow_proposal_id, reconciliation, kitPaths(kit))
          : null;
      }
      w.event({
        type: 'onboarding.finished',
        summary: `${callerName(w.db, w.actor)} finished onboarding ${name}: ${changes.created} created, ${changes.enriched} enriched, ready for your review`,
        project_key: row.project_key,
        data: {
          onboarding_session: row.id,
          changes,
          questions: questions.length,
          ...(kit
            ? {
                kit: { ...kit, reconciliation_item_id: reconciliation } satisfies StoredKit,
                ...(transition ? { transition_proposal_id: transition } : {}),
              }
            : {}),
        },
        objects: [
          { kind: 'onboarding', id: row.id },
          { kind: 'project', id: row.project_key },
        ],
      });
      return { session_id: row.id, state: 'ready_for_review', changes };
    },

    guide(r, input) {
      return guideFor(r.db, input.project_key, input.project_name ?? null);
    },

    list(r, input) {
      const rows = r.db.sqlite
        .prepare(
          `SELECT s.* FROM onboarding_sessions s JOIN projects p ON p.key = s.project_key
            WHERE p.deleted_at IS NULL AND (@project IS NULL OR s.project_key = @project)
              AND (@state IS NULL OR s.state = @state)
            ORDER BY s.started_at DESC, s.id DESC`,
        )
        .all({ project: input.project ?? null, state: input.state ?? null }) as SessionRow[];
      return { sessions: rows.map((row) => toSession(r.db, row)) };
    },

    // DKT-60 FR-207: Approve and install (onboarding-kit.ts).
    approveKit(w, input) {
      return approveKit(w, deps, kitHelpers, input);
    },

    markReviewed(w, input) {
      if (w.actor.kind !== 'owner') {
        throw new ToolError('forbidden', 'Only the owner marks an onboarding reviewed.');
      }
      const row = sessionRow(w.db, input.id);
      const live =
        row &&
        w.db.sqlite
          .prepare('SELECT name FROM projects WHERE key = ? AND deleted_at IS NULL')
          .get(row.project_key);
      if (!row || !live) {
        throw new ToolError('not_found', `No onboarding session ${input.id}.`);
      }
      if (row.state === 'reviewed') return toSession(w.db, row);
      if (row.state === 'in_progress') {
        throw new ToolError(
          'conflict',
          `The onboarding of ${row.project_key} is still in progress; review it once ${row.started_by} finishes.`,
          { current: toSession(w.db, row) },
        );
      }
      w.update('onboarding_sessions', row.id, { state: 'reviewed', reviewed_at: w.now });
      const { name } = live as { name: string };
      w.event({
        type: 'onboarding.reviewed',
        summary: `You reviewed ${row.started_by}'s onboarding of ${name}`,
        project_key: row.project_key,
        data: { onboarding_session: row.id },
        objects: [
          { kind: 'onboarding', id: row.id },
          { kind: 'project', id: row.project_key },
        ],
      });
      return toSession(w.db, sessionRow(w.db, row.id)!);
    },
  };
}
