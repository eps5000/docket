/**
 * Notes, artifacts and commits (BUILD_SPEC §5.6; A08): the `evidence` service.
 *
 * US1 (T074). None of this is approval (FR-018): a note is an activity row,
 * an artifact is a link to external evidence, a commit is agent-reported.
 *
 * - `report_commit` with a SHA already recorded for the item is a no-op
 *   (it may still mark the commit pushed). It stores `pushed` and the
 *   reporting run, and moves that run's workspace (US11, T099; BUILD_SPEC
 *   §5.16): a new commit becomes `head_sha`, and `pushed: true` sets
 *   `pushed_sha`. Without a `run_id` it moves the item's active lead.
 * - Packet staleness belongs to `packets.markStale` (US3, T09x). It is
 *   called when the item, or its epic, has an open packet; until US3
 *   implements it, no packet is reported stale.
 */
import { ToolError } from '@docket/shared';
import { isNotImplemented, type EvidenceService, type ServiceDeps } from './contracts.js';
import { sessionFingerprint } from './epic-producer.js';
import { newId } from './ids.js';
import {
  EVENT_COLUMNS,
  EVENT_FROM,
  activeLead,
  assertCallerRun,
  callerName,
  eventRow,
  ms,
  requireItem,
  type RunRow,
  type StoredEvent,
} from './model.js';
import { reportedBranches, warnBranchName } from './radar.js';
import { readinessTargets, recordReadiness } from './readiness.js';
import { storedWorkspace, type StoredWorkspace } from './recovery-model.js';
import type { WriteContext } from './write.js';

/**
 * Move the reporting run's workspace (BUILD_SPEC §5.16): `head_sha` from the
 * latest reported commit, `pushed_sha` once it is on the remote.
 */
function moveWorkspace(
  w: WriteContext,
  run: RunRow | undefined,
  patch: Pick<
    StoredWorkspace,
    'head_sha' | 'pushed_sha' | 'dirty' | 'branch' | 'clean_verified_at'
  >,
): void {
  if (!run) return;
  const ws: StoredWorkspace = { ...(storedWorkspace(run) ?? {}), ...patch, updated_at: w.now };
  w.update('runs', run.id, { workspace: ws });
}

/**
 * DKT-158: `report_commit { clean: true }` needs the caller's own run, `pushed`
 * and the branch, and an active lead on the item whose branch (its workspace
 * record, else its claim's) is that branch. Returns the lead run whose
 * workspace it records.
 */
function cleanTarget(
  w: WriteContext,
  item: { id: string },
  run: RunRow | undefined,
  input: { pushed?: boolean | undefined; branch?: string | undefined },
): RunRow {
  const fail = (field: string, why: string, message: string): never => {
    throw new ToolError('validation', message, { details: { fields: { [field]: why } } });
  };
  if (!run) fail('run_id', 'required with clean', 'clean: true needs your own run_id.');
  if (!input.pushed) fail('pushed', 'required with clean', 'clean: true needs pushed: true.');
  if (!input.branch) fail('branch', 'required with clean', 'clean: true needs the branch.');
  const lead = activeLead(w.db, item.id);
  if (!lead) {
    return fail(
      'id',
      'no lead claim',
      `${item.id} has no lead claim to record a clean worktree on.`,
    );
  }
  // The lead's branch: its workspace record, else the branch its claim named.
  const claimed = w.db.sqlite
    .prepare(
      `SELECT json_extract(data, '$.branch') AS branch FROM events
       WHERE type = 'claim.granted' AND json_extract(data, '$.run_id') = ? LIMIT 1`,
    )
    .get(lead.id) as { branch: string | null } | undefined;
  const branch = storedWorkspace(lead)?.branch ?? claimed?.branch ?? null;
  if (!branch) {
    fail(
      'branch',
      'the lead has no recorded branch',
      `${item.id}'s lead recorded no branch, so ${input.branch} can't be checked. Ask the owner, with your triage report.`,
    );
  } else if (branch !== input.branch) {
    fail(
      'branch',
      `the lead's branch is ${branch}`,
      `${input.branch} isn't ${item.id}'s branch (${branch}). Ask the owner, with your triage report.`,
    );
  }
  return lead;
}

export function createEvidenceService(deps: ServiceDeps): EvidenceService {
  return {
    addNote(w, input) {
      assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      // DKT-60 FR-305: a readiness result, one row per ticket checked (readiness.ts).
      const readiness = readinessTargets(w, item, input);
      const seq = w.event({
        type: input.to === 'producer' ? 'producer_note.added' : 'note.added',
        summary: input.text,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          text: input.text,
          ...(input.to === 'producer' ? { to: 'producer' } : {}),
          ...(input.to === 'producer' && w.actor.session_id
            ? { author_session: sessionFingerprint(w.actor.session_id) }
            : {}),
          ...(readiness
            ? {
                readiness: readiness.result,
                tickets: readiness.tickets.map((t) => t.id),
                ...(w.actor.session_id
                  ? { readiness_session: sessionFingerprint(w.actor.session_id) }
                  : {}),
              }
            : {}),
        },
      });
      if (readiness) recordReadiness(w, { item, seq }, readiness);
      const row = w.db.sqlite
        .prepare(`SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM} WHERE e.seq = ?`)
        .get(seq) as StoredEvent;
      return eventRow(row);
    },

    linkArtifact(w, input) {
      assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      w.insert('artifacts', {
        id: newId('art', ms(w.now)),
        item_id: item.id,
        kind: input.kind,
        label: input.label,
        url: input.url ?? null,
        state: input.state ?? null,
        provenance: 'agent',
      });
      w.event({
        type: 'artifact.linked',
        summary: `${callerName(w.db, w.actor)} linked ${input.kind} ${input.label}${input.state ? ` (${input.state})` : ''}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          kind: input.kind,
          label: input.label,
          url: input.url ?? null,
          state: input.state ?? null,
        },
      });
      return {
        kind: input.kind,
        label: input.label,
        url: input.url ?? null,
        state: input.state ?? null,
      };
    },

    reportCommit(w, input) {
      const run = assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      const sha = input.sha.toLowerCase();
      const pushed = input.pushed ?? false;
      const existing = w.db.sqlite
        .prepare('SELECT id, pushed FROM commits WHERE item_id = ? AND lower(sha) = ?')
        .get(item.id, sha) as { id: string; pushed: number } | undefined;
      const who = callerName(w.db, w.actor);
      // DKT-158: a triage agent's verified clean worktree goes on the ticket's lead run.
      const lead = input.clean ? cleanTarget(w, item, run, input) : null;
      // The run whose workspace this commit moves: the caller's, else the item's lead.
      const target = lead ?? (run && run.item_id === item.id ? run : activeLead(w.db, item.id));
      const verify = () => {
        if (!lead) return;
        moveWorkspace(w, lead, {
          head_sha: sha,
          pushed_sha: sha,
          dirty: false,
          branch: input.branch!,
          clean_verified_at: w.now,
        });
        w.event({
          type: 'commit.reported',
          summary: `${who} verified ${item.id}'s worktree clean, with ${sha.slice(0, 7)} pushed on ${input.branch}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { sha, branch: input.branch, pushed: true, clean: true, lead_run_id: lead.id },
        });
      };
      if (existing) {
        // The same SHA again is a no-op, except that it may now be on the remote.
        if (pushed && !existing.pushed) {
          w.update('commits', existing.id, { pushed: true });
          moveWorkspace(w, target, { pushed_sha: sha });
          w.event({
            type: 'commit.reported',
            summary: `${who} reported commit ${sha.slice(0, 7)} pushed`,
            item_id: item.id,
            project_key: item.project_key,
            data: { sha, pushed: true },
          });
        }
        verify();
        return { recorded: true as const, stale_packets: [] };
      }
      // Decision 49: once per branch on this ticket, so a run of commits costs one warning.
      if (input.branch) {
        const seen = w.db.sqlite
          .prepare('SELECT 1 FROM commits WHERE item_id = ? AND branch = ? LIMIT 1')
          .get(item.id, input.branch);
        const reported = reportedBranches(w.db, item.id).some((b) => b.name === input.branch);
        if (!seen && !reported) warnBranchName(w, item.id, input.branch);
      }
      w.insert('commits', {
        id: newId('cmt', ms(w.now)),
        item_id: item.id,
        run_id: run && run.item_id === item.id ? run.id : null,
        sha,
        branch: input.branch ?? null,
        message: input.message ?? null,
        pr_url: input.pr_url ?? null,
        pushed,
        reported_by: who,
        reported_at: w.now,
      });
      moveWorkspace(w, target, pushed ? { head_sha: sha, pushed_sha: sha } : { head_sha: sha });
      w.event({
        type: 'commit.reported',
        summary: `${who} reported commit ${sha.slice(0, 7)}${input.message ? ` “${input.message}”` : ''}${pushed ? ' (pushed)' : ''}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { sha, branch: input.branch ?? null, pushed, pr_url: input.pr_url ?? null },
      });
      verify();
      const openPacket = w.db.sqlite
        .prepare("SELECT 1 FROM packets WHERE state = 'open' AND item_id IN (?, ?) LIMIT 1")
        .get(item.id, item.epic_id ?? '');
      let stale: { item_id: string; packet_id: string; round: number }[] = [];
      if (openPacket) {
        try {
          stale = deps.services().packets.markStale(w, { item_id: item.id, sha });
        } catch (err) {
          // US3 implements staleness; until then nothing is marked.
          if (!isNotImplemented(err)) throw err;
        }
      }
      return { recorded: true as const, stale_packets: stale };
    },
  };
}
