/**
 * DKT-531: a requested worker runs on the child run that its producer's request
 * created. The run exists before the worker does, so it counts as claimed only
 * once the worker's session was opened.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ToolError } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { newId } from './ids.js';
import type { RunRow } from './model.js';
import { composeWorkerBrief, type WorkerBriefInput } from './worker-briefs.js';
import type { WriteContext } from './write.js';

export function isRequested(d: { requested_by: string; role: string }) {
  return (
    d.requested_by === 'producer' || (d.requested_by === 'docket' && d.role === 'investigator')
  );
}
// Runner-supplied end text alone must never authorize a stop.
export const INVESTIGATOR_LIMIT = 'investigator_limit';
export function stoppedAtLimit(
  db: Db,
  d: {
    id: string;
    item_id: string;
    run_id: string | null;
    requested_by: string;
    role: string;
    end_reason: string | null;
  },
) {
  return (
    d.requested_by === 'docket' &&
    d.role === 'investigator' &&
    d.end_reason === INVESTIGATOR_LIMIT &&
    !!db.sqlite
      .prepare(
        `SELECT 1 FROM events WHERE item_id=? AND actor_kind='system' AND type='worker.updated'
 AND json_extract(data,'$.investigator_stop')=? AND json_extract(data,'$.run_id')=?`,
      )
      .get(d.item_id, d.id, d.run_id)
  );
}
export const requestedSql = (d: string) =>
  `(${d}.requested_by='producer' OR (${d}.requested_by='docket' AND ${d}.role='investigator'))`;

/** A dispatch's run, or NULL for a requested worker whose session was never opened. */
export const claimedRunSql = (dispatch: string) =>
  `(CASE WHEN ${requestedSql(dispatch)} AND NOT EXISTS (
     SELECT 1 FROM worker_sessions opened
     WHERE opened.dispatch_id = ${dispatch}.id AND opened.acp_session_id IS NOT NULL)
   THEN NULL ELSE ${dispatch}.run_id END)`;

type Requested = { item_id: string; project_key: string; role: string; run_id: string | null };
type Checkout = { base_ref: string; head_sha?: string };

export function checkoutOf(workspace: string | null): Checkout {
  const { base_ref, head_sha } = JSON.parse(workspace ?? '{}') as Partial<Checkout>;
  return { base_ref: base_ref ?? 'origin/main', ...(head_sha ? { head_sha } : {}) };
}

/** The one brief of a requested worker: at its request, for its runner and at the bind. */
export function requestedBrief(
  db: Db,
  worker: Omit<Requested, 'project_key'> & { requested_by?: string },
  workspace: Checkout & { path: string },
): string {
  const { role, item_id, run_id } = worker;
  const item = db.sqlite
    .prepare('SELECT id,title,type,epic_id FROM items WHERE id = ?')
    .get(item_id) as WorkerBriefInput['item'] & { epic_id: string | null };
  const one = (sql: string) => db.sqlite.prepare(sql).pluck().get(item.id) as string | undefined;
  const all = (sql: string, id: string) => db.sqlite.prepare(sql).pluck().all(id) as string[];
  return composeWorkerBrief({
    requested_by: worker.requested_by,
    role,
    item,
    workspace,
    run_id,
    ...(role === 'reviewer'
      ? {
          head_sha: workspace.head_sha,
          pr: one(
            "SELECT url FROM artifacts WHERE item_id = ? AND kind = 'pr' AND state = 'open' ORDER BY created_at DESC, id DESC LIMIT 1",
          ),
          implementer_dispatch_id: one(
            "SELECT id FROM dispatches WHERE item_id = ? AND role = 'implementer' AND state NOT IN ('ended','lost') ORDER BY created_at DESC, id DESC LIMIT 1",
          ),
        }
      : {}),
    ...(role === 'planner'
      ? {
          tickets_to_shape:
            item.type === 'Epic'
              ? all(
                  "SELECT id FROM items WHERE epic_id = ? AND status IN ('inbox','planning') AND archived_at IS NULL ORDER BY created_at,id",
                  item.id,
                )
              : [item.id],
          planning_documents: all(
            "SELECT name FROM documents WHERE item_id = ? AND kind = 'planning' ORDER BY name",
            item.epic_id ?? item.id,
          ),
        }
      : {}),
  } as WorkerBriefInput);
}

export type LiveSession = (id: string) => { client: string; stream_open: boolean } | undefined;

/**
 * DKT-686: a request that waits for a runner has nobody who could signal, so a Docket restart
 * gives it no end. Bookkeeping like the deadline itself: no version and no event.
 */
export function clearWaitingDeadlines(db: Db): void {
  db.sqlite
    .prepare(
      `UPDATE runs SET restart_deadline_at = NULL WHERE restart_deadline_at IS NOT NULL AND id IN
         (SELECT run_id FROM dispatches d WHERE ${requestedSql('d')} AND state = 'queued')`,
    )
    .run();
}
/** Any accepted call of its runner shows that a request without a session goes on. */
export function runnerCalled(
  w: WriteContext,
  worker: Requested & { id: string; requested_by: string; claimed_run_id: string | null },
): void {
  if (!isRequested(worker) || worker.claimed_run_id) return;
  const { changes } = w.db.sqlite
    .prepare(
      `UPDATE runs SET restart_deadline_at = NULL WHERE id = ? AND restart_deadline_at IS NOT NULL
       AND state IN ('open','needs_input')`,
    )
    .run(worker.run_id);
  if (!changes) return;
  w.event({
    type: 'worker.updated',
    summary: `The runner of the requested ${worker.role} called after the Docket restart, so its run goes on`,
    item_id: worker.item_id,
    project_key: worker.project_key,
    objects: [{ kind: 'dispatch', id: worker.id }],
    data: { dispatch: { id: worker.id } },
  });
}

/** Until its worker's session is opened, nobody reports for a requested run: not even its producer. */
export function assertRequestBound(db: Db, runId: string): void {
  const waiting = db.sqlite
    .prepare(
      `SELECT 1 FROM dispatches d WHERE d.run_id = ? AND ${requestedSql('d')}
       AND d.state NOT IN ('ended','lost') AND ${claimedRunSql('d')} IS NULL`,
    )
    .get(runId);
  if (waiting)
    throw new ToolError(
      'conflict',
      `Run ${runId} waits for its requested worker; only that worker reports for it, once its session is open.`,
    );
}

/** Binds the precreated run to its worker, once. A credential's digest is all that is kept of it. */
export function bindRequestedRun(
  w: WriteContext,
  config: Config,
  live: LiveSession,
  worker: Requested & { id: string; claimed_run_id: string | null },
  input: {
    run_id?: string | null;
    mcp_session_id?: string | null;
    agent_label?: string;
    workspace?: { path: string };
    resume_token_digest?: string;
  },
): void {
  const run = w.db.sqlite.prepare('SELECT * FROM runs WHERE id = ?').get(worker.run_id) as RunRow;
  const refuse = (why: string): never => {
    throw new ToolError('conflict', why);
  };
  const session = live(input.mcp_session_id ?? '');
  if (input.run_id !== run.id || !input.mcp_session_id || !session?.stream_open)
    return refuse('A requested worker needs its run ID and its own open Docket session.');
  if (!['open', 'needs_input', 'parked'].includes(run.state))
    return refuse(`Run ${run.id} has ended, so its worker can't start.`);
  if (worker.claimed_run_id) {
    // A wake: the worker's credential already moved the run to its new session.
    if (run.session_id !== input.mcp_session_id)
      return refuse('This run is already bound to another worker session.');
    return;
  }
  if (!input.agent_label || !input.workspace || !input.resume_token_digest)
    return refuse('A requested worker needs its label, folder and resume credential.');
  const parent = w.db.sqlite
    .prepare('SELECT session_id FROM runs WHERE id = ?')
    .pluck()
    .get(run.parent_run_id);
  // Until the bind the run carries the session of the producer that asked for it.
  if (
    run.session_id &&
    ![parent, input.mcp_session_id].includes(run.session_id) &&
    live(run.session_id)?.stream_open
  )
    return refuse('Another live session holds this run.');

  const checkout = requestedCheckout(w.db, run.id);
  const workspace = { path: input.workspace.path, ...checkout };
  const version = storeRequestedBrief(w, config, worker, requestedBrief(w.db, worker, workspace));
  w.update('runs', run.id, {
    session_id: input.mcp_session_id,
    client: session.client,
    label: input.agent_label,
    resume_token_digest: input.resume_token_digest,
    restart_deadline_at: null,
    last_signal_at: w.now,
    last_signal_kind: 'report',
    // The commit was fetched from the remote, so it is no unpushed work of this worker.
    workspace: JSON.stringify({
      ...workspace,
      ...(checkout.head_sha ? { pushed_sha: checkout.head_sha } : {}),
    }),
    // The heartbeat finds a run that can resume by its dispatch.
    orchestrator: JSON.stringify({
      name: 'docket',
      dispatch_id: worker.id,
      session_id: input.mcp_session_id,
      session_client: session.client,
    }),
    brief_document_version_id: version,
  });
  w.update('dispatches', worker.id, { brief_document_version_id: version });
}

/** The brief as the worker gets it: the next version of its run's document, or the first one. */
function storeRequestedBrief(w: WriteContext, config: Config, worker: Requested, brief: string) {
  const name = `brief-${worker.run_id}.md`;
  const stored = w.db.sqlite
    .prepare(
      `SELECT d.id, max(v.version_no) + 1 AS next FROM documents d
       JOIN document_versions v ON v.document_id = d.id WHERE d.item_id = ? AND d.name = ?`,
    )
    .get(worker.item_id, name) as { id: string | null; next: number };
  const document = stored.id ? { id: stored.id, next: stored.next } : { id: newId('doc'), next: 1 };
  if (!stored.id)
    w.insert('documents', {
      id: document.id,
      project_key: worker.project_key,
      item_id: worker.item_id,
      name,
      kind: 'brief',
    });
  const id = newId('dv');
  const bytes = Buffer.from(brief, 'utf8');
  const path = `${worker.project_key}/${document.id}/v${document.next}/${name}`;
  const full = join(config.paths.docs, path);
  mkdirSync(dirname(full), { recursive: true });
  // No row names this version yet, so a file here is left from a write that was rolled back.
  writeFileSync(full, bytes);
  w.insert('document_versions', {
    id,
    document_id: document.id,
    version_no: document.next,
    mime: 'text/markdown',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    path,
    created_by: 'Docket dispatcher',
  });
  w.event({
    type: 'document.added',
    summary: `Brief for run ${worker.run_id} stored (${name}, ${bytes.length} bytes)`,
    item_id: worker.item_id,
    project_key: worker.project_key,
    data: {
      document_id: document.id,
      document_version_id: id,
      kind: 'brief',
      run_id: worker.run_id,
    },
    objects: [{ kind: 'document', id: document.id }],
  });
  return id;
}

/** What the producer asked for. A worker can change its run's workspace, so the request keeps it. */
export function requestedCheckout(db: Db, runId: string): Checkout {
  const run = db.sqlite.prepare('SELECT item_id, workspace FROM runs WHERE id = ?').get(runId) as
    { item_id: string; workspace: string | null } | undefined;
  return checkoutOf(
    (db.sqlite
      .prepare(
        `SELECT json_extract(data,'$.request') FROM events WHERE type = 'run.started'
         AND item_id = ? AND json_extract(data,'$.run_id') = ?`,
      )
      .pluck()
      .get(run?.item_id, runId) as string | null) ??
      run?.workspace ??
      null,
  );
}

const MAX_RESTARTS = 2;

/**
 * DKT-686: a lost worker's request is queued again, on a new child run with its own brief, in the
 * write that records the loss. Returns the new run, or null when the producer has to act.
 */
export function restartRequestedRun(
  w: WriteContext,
  config: Config,
  lost: Requested & {
    id: string;
    agent: string | null;
    machine_id: string | null;
    restarts: number;
  },
): string | null {
  const run = w.db.sqlite
    .prepare(
      `SELECT r.* FROM runs r JOIN runs parent ON parent.id = r.parent_run_id
       JOIN items i ON i.id = r.item_id JOIN worker_settings s ON s.project_key = i.project_key
       WHERE r.id = ? AND r.state IN ('open','needs_input')
         AND parent.state IN ('open','needs_input','parked')
         AND i.status NOT IN ('done','canceled') AND i.archived_at IS NULL
         AND s.started_by = 'docket'`,
    )
    .get(lost.run_id) as RunRow | undefined;
  if (!run || lost.restarts >= MAX_RESTARTS) return null;
  const { item_id, project_key, role } = lost;
  const request = requestedCheckout(w.db, run.id);
  const unassigned = 'assigned by runner';
  const workspace = { path: unassigned, branch: unassigned, ...request };
  const runId = newId('run');
  const worker = { item_id, project_key, role, run_id: runId };
  const brief = storeRequestedBrief(w, config, worker, requestedBrief(w.db, worker, workspace));
  // Until the bind it belongs to its producer's session, like the first request.
  const parent = w.get('runs', run.parent_run_id!)!;
  w.insert('runs', {
    id: runId,
    item_id,
    parent_run_id: run.parent_run_id,
    client: parent.client,
    label: run.label,
    session_id: parent.session_id,
    is_lead: false,
    state: 'open',
    last_signal_at: w.now,
    last_signal_kind: 'report',
    workspace: JSON.stringify(workspace),
    brief_document_version_id: brief,
  });
  w.event({
    type: 'run.started',
    summary: `Child run ${runId} started in place of ${run.id}`,
    item_id,
    project_key,
    data: { run_id: runId, parent_run_id: run.parent_run_id, request },
    objects: [{ kind: 'run', id: runId }],
  });
  const restarts = lost.restarts + 1;
  const id = newId('dp');
  w.insert('dispatches', {
    id,
    project_key,
    item_id,
    role,
    run_id: runId,
    // The planner keeps it there while that machine can take work.
    machine_id: lost.machine_id,
    agent: lost.agent,
    state: 'queued',
    reason: `Restart ${restarts} of ${MAX_RESTARTS} after a lost worker`,
    brief_document_version_id: brief,
    requested_by: 'producer',
    restarts,
    created_at: w.now,
  });
  // What its producer sent the lost worker goes to the new one.
  const moved = w.db.sqlite
    .prepare(
      "UPDATE worker_messages SET dispatch_id = ? WHERE dispatch_id = ? AND state = 'queued'",
    )
    .run(id, lost.id).changes;
  w.event({
    type: 'worker.updated',
    summary: `Requested ${role} worker queued again after a loss (${restarts} of ${MAX_RESTARTS})`,
    item_id,
    project_key,
    objects: [{ kind: 'dispatch', id }],
    data: { dispatch: { id, item_id, role, state: 'queued', restarts }, messages_moved: moved },
  });
  return runId;
}

/**
 * Its worker is gone for good: the child run ends once, with the evidence. The lead stays as it is.
 * Only an end without a new run needs the producer, so only that one wakes it (chat-wakes.ts).
 */
export function endRequestedRun(
  w: WriteContext,
  worker: Requested,
  evidence: string,
  { restartedRunId = null as string | null, endReason = 'released' } = {},
): void {
  const run = w.db.sqlite
    .prepare("SELECT * FROM runs WHERE id = ? AND state IN ('open','needs_input','parked')")
    .get(worker.run_id) as RunRow | undefined;
  if (!run) return;
  w.update('runs', run.id, {
    state: 'interrupted',
    end_reason: endReason,
    restart_deadline_at: null,
    summary: `Ended: ${evidence}`,
  });
  w.event({
    type: 'run.ended',
    summary:
      `Requested ${worker.role} on ${worker.item_id} interrupted: ${evidence.replace(/[.\s]+$/, '')}. ` +
      (restartedRunId
        ? `It starts again on run ${restartedRunId}.`
        : 'Nothing starts again by itself. Request it again if you still need it.'),
    item_id: worker.item_id,
    project_key: worker.project_key,
    data: {
      run_id: run.id,
      parent_run_id: run.parent_run_id,
      end_reason: endReason,
      is_lead: false,
      from: run.state,
      evidence,
      ...(restartedRunId ? { restarted_run_id: restartedRunId } : {}),
    },
    objects: [{ kind: 'run', id: run.id }],
    // An owner's Undo brings back the ticket's status, never a run.
    ...(w.actor.kind === 'owner'
      ? { inverse: [{ op: 'update' as const, table: 'items' as const, id: run.item_id, set: {} }] }
      : {}),
  });
}

/** The role of the producer's request that this child run serves, if it serves one. */
export function requestedRole(db: Db, runId: string): string | undefined {
  return db.sqlite
    .prepare(
      `SELECT role FROM dispatches d WHERE run_id = ? AND ${requestedSql('d')} ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .pluck()
    .get(runId) as string | undefined;
}
