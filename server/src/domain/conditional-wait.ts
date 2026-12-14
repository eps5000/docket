/** Bounded waits for a running build change or the decision on one pinned item request. */
import { ToolError } from '@docket/shared';
import type { Runtime } from '../runtime.js';

export interface ConditionalInput {
  until_production?: string;
  since_commit?: string;
  until_decision?: string;
  decision_ref?: string;
}

export interface ConditionalResult {
  condition_status: 'changed' | 'timeout' | 'closed' | 'aborted';
  server_commit?: string;
  linear_main?: 'yes' | 'no' | 'unknown';
  decision_ref?: string;
}

/** DKT-373's documented linear-main merge-order fallback, never presented as graph ancestry. */
function linearMain(runtime: Runtime, target: string, running: string): 'yes' | 'no' | 'unknown' {
  if (target === running) return 'yes';
  const rows = runtime.db.sqlite
    .prepare(
      `SELECT repo, merged_sha, merged_at, default_branch FROM github_prs
       WHERE lower(merged_sha) IN (?, ?) AND state = 'merged' AND merged_at IS NOT NULL
         AND base_branch IS NOT NULL AND base_branch = default_branch LIMIT 21`,
    )
    .all(target, running) as {
    repo: string;
    merged_sha: string;
    merged_at: string;
    default_branch: string;
  }[];
  if (rows.length > 20) return 'unknown';
  const positions = new Set<'yes' | 'no'>();
  for (const t of rows.filter((r) => r.merged_sha.toLowerCase() === target)) {
    for (const r of rows.filter(
      (x) =>
        x.merged_sha.toLowerCase() === running &&
        x.repo.toLowerCase() === t.repo.toLowerCase() &&
        x.default_branch === t.default_branch,
    )) {
      const a = Date.parse(t.merged_at);
      const b = Date.parse(r.merged_at);
      if (Number.isFinite(a) && Number.isFinite(b) && a !== b) positions.add(a < b ? 'yes' : 'no');
    }
  }
  return positions.size === 1 ? [...positions][0]! : 'unknown';
}

function decision(runtime: Runtime, item: string, ref?: string): { ref: string; done: boolean } {
  const sql = runtime.db.sqlite;
  if (ref) {
    const question = sql
      .prepare('SELECT id, answered_at, withdrawn_at FROM questions WHERE id = ? AND item_id = ?')
      .get(ref, item) as
      { id: string; answered_at: string | null; withdrawn_at: string | null } | undefined;
    if (question) {
      if (question.withdrawn_at)
        throw new ToolError('conflict', 'That question was withdrawn. Read the item again.');
      return { ref, done: question.answered_at !== null };
    }
    const packet = sql
      .prepare('SELECT id, state FROM packets WHERE id = ? AND item_id = ?')
      .get(ref, item) as { id: string; state: string } | undefined;
    if (packet) {
      if (packet.state === 'withdrawn')
        throw new ToolError('conflict', 'That packet was withdrawn. Read the item again.');
      return { ref, done: packet.state === 'decided' };
    }
    throw new ToolError('not_found', 'That decision is not on this item. Read the item again.');
  }
  // An unpinned item wait must surface an answer that has not been delivered
  // before it starts waiting for a later open question.
  const ready = sql
    .prepare(
      `SELECT id FROM questions WHERE item_id = ? AND answered_at IS NOT NULL
       AND read_by_agent_at IS NULL AND withdrawn_at IS NULL
       ORDER BY created_at, id LIMIT 1`,
    )
    .get(item) as { id: string } | undefined;
  if (ready) return { ref: ready.id, done: true };
  const question = sql
    .prepare(
      'SELECT id FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1',
    )
    .get(item) as { id: string } | undefined;
  if (question) return { ref: question.id, done: false };
  const packet = sql
    .prepare(
      "SELECT id FROM packets WHERE item_id = ? AND state = 'open' ORDER BY round DESC LIMIT 1",
    )
    .get(item) as { id: string } | undefined;
  if (packet) return { ref: packet.id, done: false };
  const latest = sql
    .prepare(
      `SELECT id, done FROM (
         SELECT id, answered_at IS NOT NULL AS done, created_at FROM questions
           WHERE item_id = ? AND withdrawn_at IS NULL
         UNION ALL
         SELECT id, state = 'decided' AS done, created_at FROM packets
           WHERE item_id = ? AND state != 'withdrawn'
       ) ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(item, item) as { id: string; done: number } | undefined;
  if (!latest) throw new ToolError('not_found', 'This item has no packet or question to wait for.');
  return { ref: latest.id, done: latest.done === 1 };
}

export async function waitForCondition(
  runtime: Runtime,
  input: ConditionalInput,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ConditionalResult> {
  if (!!input.until_production === !!input.until_decision)
    throw new ToolError('validation', 'Choose exactly one wait condition.');
  if (input.until_production) {
    if (input.decision_ref)
      throw new ToolError('validation', 'decision_ref requires until_decision.');
    const current = runtime.appCommit;
    if (!current) throw new ToolError('unavailable', 'The running build has no commit. Try later.');
    if (current === input.until_production || !input.since_commit || current !== input.since_commit)
      return {
        condition_status: 'changed',
        server_commit: current,
        linear_main: linearMain(runtime, input.until_production, current),
      };
    const latest = runtime.db.sqlite
      .prepare('SELECT coalesce(max(seq), 0) AS seq FROM events')
      .get() as {
      seq: number;
    };
    // The running image changes by restart; close releases this wait and the helper reconnects.
    const waited = await runtime.changes.wait({
      cursor: latest.seq,
      types: ['__build_changed__'],
      timeoutMs,
      signal,
    });
    if (waited.status === 'closed' || waited.status === 'aborted')
      return { condition_status: waited.status };
    return {
      condition_status:
        runtime.appCommit === input.until_production || runtime.appCommit !== input.since_commit
          ? 'changed'
          : 'timeout',
      server_commit: runtime.appCommit ?? current,
      linear_main: linearMain(runtime, input.until_production, runtime.appCommit ?? current),
    };
  }
  if (input.since_commit)
    throw new ToolError('validation', 'since_commit requires until_production.');
  const item = input.until_decision!;
  const latest = runtime.db.sqlite
    .prepare('SELECT coalesce(max(seq), 0) AS seq FROM events')
    .get() as {
    seq: number;
  };
  const first = decision(runtime, item, input.decision_ref);
  if (first.done) return { condition_status: 'changed', decision_ref: first.ref };
  const waited = await runtime.changes.wait({
    cursor: latest.seq,
    item_id: item,
    types: ['review.decided', 'question.answered', 'packet.withdrawn', 'question.withdrawn'],
    timeoutMs,
    signal,
  });
  if (waited.status === 'closed' || waited.status === 'aborted')
    return { condition_status: waited.status };
  const after = decision(runtime, item, first.ref);
  return { condition_status: after.done ? 'changed' : 'timeout', decision_ref: first.ref };
}
