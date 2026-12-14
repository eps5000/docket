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

/** A dispatch's run, or NULL for a requested worker whose session was never opened. */
export const claimedRunSql = (dispatch: string) =>
  `(CASE WHEN ${dispatch}.requested_by = 'producer' AND NOT EXISTS (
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
  worker: Omit<Requested, 'project_key'>,
  workspace: Checkout & { path: string },
): string {
  const { role, item_id, run_id } = worker;
  const item = db.sqlite
    .prepare('SELECT id,title,type,epic_id FROM items WHERE id = ?')
    .get(item_id) as WorkerBriefInput['item'] & { epic_id: string | null };
  const one = (sql: string) => db.sqlite.prepare(sql).pluck().get(item.id) as string | undefined;
  const all = (sql: string, id: string) => db.sqlite.prepare(sql).pluck().all(id) as string[];
  return composeWorkerBrief({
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

  const checkout = checkoutOf(run.workspace as string | null);
  const workspace = { path: input.workspace.path, ...checkout };
  const version = storeBoundBrief(w, config, worker, requestedBrief(w.db, worker, workspace));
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

/** The brief as the worker gets it, as the next version of the request's placeholder. */
function storeBoundBrief(w: WriteContext, config: Config, worker: Requested, brief: string) {
  const name = `brief-${worker.run_id}.md`;
  const document = w.db.sqlite
    .prepare(
      `SELECT d.id, max(v.version_no) + 1 AS next FROM documents d
       JOIN document_versions v ON v.document_id = d.id WHERE d.item_id = ? AND d.name = ?`,
    )
    .get(worker.item_id, name) as { id: string; next: number };
  const id = newId('dv');
  const bytes = Buffer.from(brief, 'utf8');
  const path = `${worker.project_key}/${document.id}/v${document.next}/${name}`;
  const full = join(config.paths.docs, path);
  mkdirSync(dirname(full), { recursive: true });
  // No row names this version yet, so a file here is left from a bind that was rolled back.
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

/** Its worker is gone for good: the child run ends once, with the evidence. The lead stays as it is. */
export function endRequestedRun(w: WriteContext, worker: Requested, evidence: string): void {
  const run = w.db.sqlite
    .prepare("SELECT * FROM runs WHERE id = ? AND state IN ('open','needs_input','parked')")
    .get(worker.run_id) as RunRow | undefined;
  if (!run) return;
  w.update('runs', run.id, {
    state: 'interrupted',
    end_reason: 'released',
    summary: `Ended: ${evidence}`,
  });
  w.event({
    type: 'run.ended',
    summary: `Requested ${worker.role} on ${worker.item_id} interrupted: ${evidence}`,
    item_id: worker.item_id,
    project_key: worker.project_key,
    data: {
      run_id: run.id,
      parent_run_id: run.parent_run_id,
      end_reason: 'released',
      is_lead: false,
      from: run.state,
      evidence,
    },
    objects: [{ kind: 'run', id: run.id }],
  });
}
