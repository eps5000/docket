/** Read-only Docket-composed briefs for the runner holding a dispatch lease. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { Hono } from 'hono';
import { ToolError } from '@docket/shared';
import { composeWorkerBrief, type WorkerRole } from '../domain/worker-briefs.js';
import {
  isRequested,
  checkoutOf,
  claimedRunSql,
  requestedBrief,
} from '../domain/requested-workers.js';
import type { Runtime } from '../runtime.js';
import { errorResponse } from './app.js';
import { errorBody } from './guards.js';
import { hostPromoteAuthorized } from './agent-promote.js';

const query = z.strictObject({
  workspace_path: z.string().min(1).max(1000),
  branch: z.string().min(1).max(200).optional(),
});
const dispatchId = /^dp_[A-Za-z0-9_]+$/;
const leaseToken = /^[a-f0-9]{64}$/;
const roleSet = new Set<WorkerRole>([
  'implementer',
  'takeover',
  'verifier',
  'reviewer',
  'planner',
  'investigator',
]);

type DispatchRow = {
  id: string;
  item_id: string;
  project_key: string;
  role: string;
  run_id: string | null;
  requested_by: string;
  claimed_run_id: string | null;
  runner_id: string | null;
  lease_token_hash: string | null;
  lease_until: string | null;
  state: string;
  brief_document_version_id: string | null;
};
type RunRow = {
  workspace: string | null;
  external: string | null;
  brief_document_version_id: string | null;
};

function object(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function agentWorkerBriefRoutes(app: Hono, runtime: Runtime): void {
  app.get('/agent/dispatches/:id/brief', (c) => {
    if (!hostPromoteAuthorized(runtime, c))
      return c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
    try {
      const id = c.req.param('id');
      if (!dispatchId.test(id)) throw new ToolError('validation', 'Supply a dispatch ID.');
      const parsed = query.safeParse(c.req.query());
      if (!parsed.success) throw new ToolError('validation', 'Supply the worker workspace path.');
      const token = c.req.header('x-docket-dispatch-lease');
      if (!token || !leaseToken.test(token))
        throw new ToolError('forbidden', 'A current dispatch lease is required.');
      const row = runtime.db.sqlite
        .prepare(
          `SELECT d.*, ${claimedRunSql('d')} AS claimed_run_id FROM dispatches d WHERE d.id = ?`,
        )
        .get(id) as DispatchRow | undefined;
      if (!row) throw new ToolError('not_found', 'No dispatch has that ID.');
      const digest = createHash('sha256').update(token).digest();
      if (
        !row.lease_token_hash ||
        !row.runner_id ||
        !timingSafeEqual(Buffer.from(row.lease_token_hash, 'hex'), digest)
      )
        throw new ToolError('forbidden', 'This runner does not hold the dispatch lease.');
      if (
        !row.lease_until ||
        row.lease_until <= runtime.clock().toISOString() ||
        ['queued', 'ended', 'lost'].includes(row.state)
      )
        throw new ToolError('conflict', 'This dispatch has no current claim.');
      if (!roleSet.has(row.role as WorkerRole))
        throw new ToolError('validation', 'This worker role has no brief template.');

      const run = row.run_id
        ? (runtime.db.sqlite
            .prepare('SELECT workspace, external, brief_document_version_id FROM runs WHERE id = ?')
            .get(row.run_id) as RunRow | undefined)
        : undefined;
      // Until the bind the stored brief is the request's placeholder, without a folder.
      if (isRequested(row) && !row.claimed_run_id)
        return c.json({
          brief: requestedBrief(runtime.db, row, {
            path: parsed.data.workspace_path,
            ...checkoutOf(run?.workspace ?? null),
          }),
        });
      const briefVersion = row.brief_document_version_id || run?.brief_document_version_id;
      if (briefVersion) {
        const version = runtime.db.sqlite
          .prepare(
            `SELECT v.path, v.size, v.sha256 FROM document_versions v
            JOIN documents d ON d.id = v.document_id
            WHERE v.id = ? AND d.item_id = ? AND d.project_key = ? AND d.kind = 'brief'`,
          )
          .get(briefVersion, row.item_id, row.project_key) as
          { path: string; size: number; sha256: string } | undefined;
        if (!version) throw new ToolError('conflict', 'The recorded worker brief is unavailable.');
        const root = resolve(runtime.config.paths.docs);
        const full = resolve(root, version.path);
        const inside = relative(root, full);
        if (!inside || inside.startsWith('..') || isAbsolute(inside))
          throw new ToolError('conflict', 'The recorded worker brief is unavailable.');
        let bytes: Buffer;
        try {
          bytes = readFileSync(full);
        } catch {
          throw new ToolError('conflict', 'The recorded worker brief is unavailable.');
        }
        if (
          bytes.length !== version.size ||
          createHash('sha256').update(bytes).digest('hex') !== version.sha256
        )
          throw new ToolError('conflict', 'The recorded worker brief is unavailable.');
        return c.json({ brief: bytes.toString('utf8') });
      }

      const item = runtime.db.sqlite
        .prepare('SELECT id, title, type FROM items WHERE id = ?')
        .get(row.item_id) as
        | {
            id: string;
            title: string;
            type: Parameters<typeof composeWorkerBrief>[0]['item']['type'];
          }
        | undefined;
      const project = runtime.db.sqlite
        .prepare('SELECT main_branch FROM projects WHERE key = ?')
        .get(row.project_key) as { main_branch: string } | undefined;
      if (!item || !project)
        throw new ToolError('not_found', 'The dispatch item or project is gone.');
      const savedWorkspace = object(run?.workspace ?? null);
      const external = object(run?.external ?? null);
      const branch =
        parsed.data.branch ??
        (typeof savedWorkspace.branch === 'string' ? savedWorkspace.branch : null);
      if (!branch) throw new ToolError('validation', 'Supply the worker branch.');
      const workspace = {
        path: parsed.data.workspace_path,
        branch,
        base_ref: `origin/${project.main_branch}`,
      };
      const common = { item, workspace, agent_label: `${item.id.toLowerCase()}-${row.role}` };
      let input: Parameters<typeof composeWorkerBrief>[0];
      if (row.role === 'reviewer') {
        const head_sha = savedWorkspace.head_sha;
        const pr = external.pr;
        const implementer_dispatch_id = external.implementer_dispatch_id;
        if (
          typeof head_sha !== 'string' ||
          typeof pr !== 'string' ||
          typeof implementer_dispatch_id !== 'string'
        )
          throw new ToolError(
            'conflict',
            'Reviewer dispatch needs its recorded head, PR and implementer dispatch.',
          );
        input = { ...common, role: 'reviewer', head_sha, pr, implementer_dispatch_id };
      } else if (row.role === 'takeover') {
        if (typeof external.released_lead !== 'string')
          throw new ToolError('conflict', 'Takeover dispatch needs its recorded released lead.');
        input = { ...common, role: 'takeover', released_lead: external.released_lead };
      } else {
        input = { ...common, role: row.role as Exclude<WorkerRole, 'reviewer' | 'takeover'> };
      }
      return c.json({ brief: composeWorkerBrief(input) });
    } catch (error) {
      return errorResponse(c, error, runtime.log);
    }
  });
}
