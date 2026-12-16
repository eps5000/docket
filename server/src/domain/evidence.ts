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
import { readinessTargets, recordReadiness, scopeTarget } from './readiness.js';
import { applyTransitions, engineWrites, reconcileEpicReady } from './workflow/transitions.js';
import { openScopeQuestion, withdrawScopeQuestionAfterPass } from './workflow/scope.js';
import { storedWorkspace, type StoredWorkspace } from './recovery-model.js';
import { dispatchesService, workerName } from './dispatches.js';
import type { WriteContext } from './write.js';

type ReceiptKind = 'check' | 'run' | 'commit' | 'artifact' | 'github-pr' | 'github-action';
type Receipt = { kind: ReceiptKind; identity: string; label: string };

/** Only this single-line form is a receipt. Explanations remain narrative. */
function receiptLine(text: string): Receipt | null {
  const match =
    /^Receipt: (check|run|commit|artifact|github-pr|github-action) (\S+?)(?: — ([^\r\n]{1,80}))?$/.exec(
      text.trim(),
    );
  if (!match) return null;
  const kind = match[1] as ReceiptKind;
  const raw = match[2]!;
  let identity: string;
  if (kind === 'check') {
    if (!/^chk_[A-Za-z0-9]+@[A-Za-z0-9_.:-]+$/.test(raw)) return null;
    identity = raw;
  } else if (kind === 'run') {
    if (!/^run_[A-Za-z0-9]+:[a-z][a-z0-9_.:-]*$/.test(raw)) return null;
    identity = raw;
  } else if (kind === 'commit') {
    if (!/^[a-fA-F0-9]{40}$/.test(raw)) return null;
    identity = raw.toLowerCase();
  } else if (kind === 'artifact') {
    const split = raw.indexOf(':');
    if (split < 1) return null;
    const artifactKind = raw.slice(0, split);
    const value = raw.slice(split + 1);
    if (!['pr', 'ci', 'deploy', 'test', 'url'].includes(artifactKind)) return null;
    if (/^art_[A-Za-z0-9]+$/.test(value)) {
      identity = `${artifactKind}:${value}`;
    } else {
      const normalized = receiptUrl(value);
      if (!normalized) return null;
      identity = `${artifactKind}:${normalized}`;
    }
  } else {
    const canonical = githubIdentity(kind, raw);
    if (!canonical) return null;
    identity = canonical;
  }
  const label = (
    match[3] ?? (identity.length > 76 ? `${identity.slice(0, 75)}…` : identity)
  ).trim();
  if (!label || label.length > 80) return null;
  return { kind, identity, label };
}

function receiptUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash)
      return null;
    return url.href;
  } catch {
    return null;
  }
}

/** GitHub URL forms are accepted only when host, path and decimal IDs are exact. */
function githubIdentity(kind: 'github-pr' | 'github-action', raw: string): string | null {
  let value = raw;
  if (raw.startsWith('https://')) {
    const at = raw.lastIndexOf('@');
    const suffix = kind === 'github-pr' && at > 0 ? raw.slice(at + 1) : null;
    const url = receiptUrl(suffix ? raw.slice(0, at) : raw);
    if (!url) return null;
    const parsed = new URL(url);
    if (parsed.hostname !== 'github.com' || parsed.search || parsed.hash || parsed.port)
      return null;
    const path = parsed.pathname.replace(/\/$/, '');
    if (kind === 'github-pr') {
      const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)$/.exec(path);
      if (!match || !suffix || !['open', 'closed', 'merged'].includes(suffix)) return null;
      value = `${match[1]}/${match[2]}#${match[3]}:${suffix}`;
    } else {
      const match = /^\/([^/]+)\/([^/]+)\/actions\/runs\/([1-9]\d*)\/attempts\/([1-9]\d*)$/.exec(
        path,
      );
      if (!match) return null;
      value = `${match[1]}/${match[2]}#${match[3]}:${match[4]}`;
    }
  }
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#([1-9]\d*):([A-Za-z0-9]+)$/.exec(value);
  if (!match) return null;
  if (kind === 'github-pr' && !['open', 'closed', 'merged'].includes(match[4]!)) return null;
  if (kind === 'github-action' && !/^[1-9]\d*$/.test(match[4]!)) return null;
  return `${match[1]!.toLowerCase()}/${match[2]!.toLowerCase()}#${match[3]}:${match[4]}`;
}

function receiptTarget(
  w: WriteContext,
  itemId: string,
  receipt: Receipt,
): { target: string; resolved: boolean } {
  const item = `/items/${encodeURIComponent(itemId)}`;
  if (receipt.kind === 'check') {
    const id = receipt.identity.split('@')[0]!;
    const found = w.db.sqlite
      .prepare('SELECT id FROM agent_checks WHERE item_id = ? AND id = ?')
      .get(itemId, id);
    // Keep the route stable if the check is recorded after this pointer.
    return { target: `${item}?tab=checklist`, resolved: !!found };
  }
  if (receipt.kind === 'run') {
    const id = receipt.identity.split(':')[0]!;
    const found = w.db.sqlite
      .prepare('SELECT id FROM runs WHERE item_id = ? AND id = ?')
      .get(itemId, id);
    return { target: `${item}?tab=activity`, resolved: !!found };
  }
  if (receipt.kind === 'commit') {
    const found = w.db.sqlite
      .prepare('SELECT id FROM commits WHERE item_id = ? AND lower(sha) = ?')
      .get(itemId, receipt.identity);
    return { target: `${item}?tab=activity`, resolved: !!found };
  }
  if (receipt.kind === 'artifact') {
    const split = receipt.identity.indexOf(':');
    const value = receipt.identity.slice(split + 1);
    const found = /^art_/.test(value)
      ? (w.db.sqlite
          .prepare('SELECT url FROM artifacts WHERE item_id = ? AND id = ?')
          .get(itemId, value) as { url: string | null } | undefined)
      : (w.db.sqlite
          .prepare('SELECT url FROM artifacts WHERE item_id = ? AND kind = ? AND url = ? LIMIT 1')
          .get(itemId, receipt.identity.slice(0, split), value) as
          { url: string | null } | undefined);
    return {
      target:
        (found?.url && receiptUrl(found.url)) || (receiptUrl(value) ?? `${item}?tab=activity`),
      resolved: !!found,
    };
  }
  const match = /^([^#]+)#(\d+):(.+)$/.exec(receipt.identity)!;
  if (receipt.kind === 'github-pr') {
    const found = w.db.sqlite
      .prepare(
        'SELECT p.id FROM github_prs p JOIN github_pr_links l ON l.pr_id = p.id WHERE l.item_id = ? AND lower(p.repo) = ? AND p.number = ? AND p.state = ? LIMIT 1',
      )
      .get(itemId, match[1], Number(match[2]), match[3]);
    return { target: `https://github.com/${match[1]}/pull/${match[2]}`, resolved: !!found };
  }
  const target = `https://github.com/${match[1]}/actions/runs/${match[2]}/attempts/${match[3]}`;
  const found = w.db.sqlite
    .prepare("SELECT id FROM artifacts WHERE item_id = ? AND kind = 'ci' AND url = ? LIMIT 1")
    .get(itemId, target);
  return { target, resolved: !!found };
}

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
      if (input.to === 'worker') {
        if (input.readiness || input.tickets || input.scope || input.scope_reasons)
          throw new ToolError('validation', 'Send a worker message as a plain note.');
        dispatchesService.assertProducerMessage(w, item.id);
      }
      const receipt =
        input.readiness || input.tickets !== undefined || input.scope
          ? null
          : receiptLine(input.text);
      const key = receipt ? `${item.id}:${receipt.kind}:${receipt.identity}` : null;
      if (key) {
        const existing = w.db.sqlite
          .prepare(
            `SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM}
            WHERE e.item_id = ? AND e.type IN ('note.added', 'producer_note.added')
              AND json_extract(e.data, '$.receipt.key') = ? ORDER BY e.seq LIMIT 1`,
          )
          .get(item.id, key) as StoredEvent | undefined;
        if (existing) return eventRow(existing);
      }
      const sent =
        input.to === 'worker' &&
        dispatchesService.queueMessage(w, item.id, input.text, 'producer').dispatch_id;
      // DKT-60 FR-305: a readiness result, one row per ticket checked (readiness.ts).
      const readiness = readinessTargets(w, item, input);
      const scope = scopeTarget(w, item, input);
      const scopeInverse = scope
        ? w.insert('scope_results', {
            id: newId('rdy', ms(w.now)),
            item_id: item.id,
            result: scope.result,
            reasons_json: scope.reasons,
            label: scope.label,
            checker_session: scope.checkerSession,
            item_version: item.version,
            note_event_seq: null,
          })
        : null;
      const display = receipt ? `Receipt · ${receipt.kind}: ${receipt.label}` : input.text;
      const seq = w.event({
        type: input.to === 'producer' ? 'producer_note.added' : 'note.added',
        summary: display,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          text: display,
          ...(receipt && key
            ? {
                receipt: {
                  key,
                  kind: receipt.kind,
                  identity: receipt.identity,
                  ...receiptTarget(w, item.id, receipt),
                },
              }
            : {}),
          ...(input.to ? { to: input.to } : {}),
          ...(input.to === 'producer' && w.actor.session_id
            ? { author_session: sessionFingerprint(w.actor.session_id) }
            : {}),
          ...(readiness
            ? {
                readiness: readiness.result,
                tickets: readiness.tickets.map((t) => t.id),
                // DKT-661: the rule or reason the pass gave for each rule change, and
                // the rule parts it saw, which the next pass compares with.
                ...(readiness.rules.rule_changes.length
                  ? { rule_changes: readiness.rules.rule_changes }
                  : {}),
                ...(readiness.rules.rule_parts.length
                  ? { rule_parts: readiness.rules.rule_parts }
                  : {}),
                ...(w.actor.session_id
                  ? { readiness_session: sessionFingerprint(w.actor.session_id) }
                  : {}),
              }
            : {}),
          ...(scope ? { scope: scope.result, scope_reasons: scope.reasons } : {}),
        },
        ...(scopeInverse ? { inverse: [scopeInverse] } : {}),
      });
      if (scope && scopeInverse?.op === 'delete')
        w.update('scope_results', scopeInverse.id, { note_event_seq: seq });
      if (scope) applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
      if (scope?.result === 'pass' && engineWrites(deps.config, 'build'))
        withdrawScopeQuestionAfterPass(w, deps.config, item.id);
      if (scope?.result === 'fail' && engineWrites(deps.config, 'build'))
        openScopeQuestion(w, item.id, scope.reasons, deps.config);
      if (readiness) {
        recordReadiness(w, { item, seq }, readiness);
        if (
          readiness.result === 'pass' &&
          item.type !== 'Epic' &&
          engineWrites(deps.config, 'build')
        )
          applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
        if (
          readiness.result === 'pass' &&
          item.type === 'Epic' &&
          engineWrites(deps.config, 'planning')
        ) {
          reconcileEpicReady(w, item.id, { event_seq: seq }, w.now, deps.config);
        }
      }
      const row = w.db.sqlite
        .prepare(`SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM} WHERE e.seq = ?`)
        .get(seq) as StoredEvent;
      // The producer wrote to "the worker"; the answer says which one that was.
      if (sent) row.summary = `sent to ${workerName(w, sent)}`;
      return eventRow(row);
    },

    linkArtifact(w, input) {
      const run = assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      w.insert('artifacts', {
        id: newId('art', ms(w.now)),
        item_id: item.id,
        kind: input.kind,
        label: input.label,
        url: input.url ?? null,
        state: input.state ?? null,
        provenance: 'agent',
        run_id: run?.item_id === item.id ? run.id : null,
      });
      const seq = w.event({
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
      if (input.kind === 'pr' && run?.item_id === item.id)
        applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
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
