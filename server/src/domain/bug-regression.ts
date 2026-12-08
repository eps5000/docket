/** DKT-328: Bug regression evidence reuses agent checks and approved known gaps. */
import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { storedGaps, type StoredGaps } from './epic-readiness.js';

const TEST = /^Regression test: (\S.+|\S)$/i;
const EVIDENCE = /^RED ([0-9a-f]{7,40}); GREEN ([0-9a-f]{7,40})$/i;
const GAP = /^no automated test: (\S.+|\S); process fix: (\S.+|\S)$/i;

export interface RegressionCheck {
  text: string;
  state: 'todo' | 'pass' | 'fail' | 'skipped';
  evidence: string | null;
  declared: number;
}

export function acceptedNoTestGap(gaps: StoredGaps | null): boolean {
  return !!gaps?.approved && gaps.gaps.some((g) => GAP.test(g.gap.trim()) && !g.settled);
}

export function regressionTest(checks: readonly RegressionCheck[]) {
  return checks.find((c) => TEST.test(c.text.trim()) && !!c.declared);
}

export function regressionComplete(
  checks: readonly RegressionCheck[],
  gaps: StoredGaps | null,
): boolean {
  if (acceptedNoTestGap(gaps)) return true;
  return checks.some((check) => {
    if (!TEST.test(check.text.trim()) || !check.declared || check.state !== 'pass') return false;
    const commits = EVIDENCE.exec(check.evidence?.trim() ?? '');
    return !!commits && commits[1]!.toLowerCase() !== commits[2]!.toLowerCase();
  });
}

export function bugRegressionOf(db: Db, id: string) {
  const item = db.sqlite
    .prepare('SELECT type, regression_gate, known_gaps FROM items WHERE id = ?')
    .get(id) as { type: string; regression_gate: number; known_gaps: string | null } | undefined;
  const required = item?.type === 'Bug' && !!item.regression_gate;
  const gaps = storedGaps(item?.known_gaps ?? null);
  const checks = required
    ? (db.sqlite
        .prepare(
          `SELECT c.text, c.state, c.evidence,
        EXISTS (SELECT 1 FROM acceptance_criteria a WHERE a.item_id = c.item_id
          AND trim(a.text) = trim(c.text)) AS declared
        FROM agent_checks c WHERE c.item_id = ? ORDER BY c.position, c.id`,
        )
        .all(id) as RegressionCheck[])
    : [];
  return {
    required,
    ready: !required || !!regressionTest(checks) || acceptedNoTestGap(gaps),
    done: !required || regressionComplete(checks, gaps),
  };
}

export function assertBugRegressionReady(db: Db, id: string): void {
  const result = bugRegressionOf(db, id);
  if (result.ready) return;
  throw new ToolError(
    'validation',
    `${id} is a Bug: name its test in an acceptance line and agent check, both "Regression test: <test path or name>", or record an owner-approved known gap "no automated test: <reason>; process fix: <fix>" before Ready.`,
  );
}

export function assertBugRegressionDone(db: Db, id: string): void {
  if (bugRegressionOf(db, id).done) return;
  throw new ToolError(
    'validation',
    `${id} is a Bug: pass its Regression test check with evidence "RED <failing commit>; GREEN <passing commit>" using distinct commit SHAs, or obtain owner approval of a typed no automated test known gap before Done.`,
  );
}
