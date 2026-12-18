/**
 * Retiring a request whose subject changed (DKT-658, FR-030): the owner never
 * approves something that has changed, and an answer always does what it says.
 *
 * `retireOutdated` is the one function every trigger reaches. The write path
 * calls it for each row a write updates or inserts (`onRowChange`, wired once
 * per database by the runtime), so no tool or route can change a ticket's
 * known gaps or add a planning document version without it:
 *
 * - **Known gaps:** Docket's question "Approve moving … to Ready with these
 *   gaps?" asked about other open gaps than the ticket has now
 *   (`epic-readiness.outdatedGapsRequests`).
 * - **Planning documents:** an open request to approve the planning set pins
 *   other spec, plan or prototype versions than the epic has now
 *   (`planning-approval.outdatedPlanningRequests`).
 *
 * Retiring is a withdrawal by Docket with what changed (`withdrawQuestion`,
 * DKT-650/DKT-665), in the same write as the change, so both happen or neither.
 * The form keeps `retired.changed`, from which the lead is told once on its
 * next mutating call (`discuss.tellDiscussions`, DKT-608's notice path), and
 * an answer to it is refused with what changed (`answers.retiredRefusal`).
 * Outcomes to confirm are never retired here: DKT-648 shows a changed outcome
 * and suggests Request changes, including for requests stored before DKT-663.
 */
import type { Config } from '../../config.js';
import { outdatedGapsRequests } from '../epic-readiness.js';
import { outdatedPlanningRequests } from '../workflow/planning-approval.js';
import type { RowChange, WriteContext } from '../write.js';
import type { StoredQuestion } from './state.js';
import { withdrawQuestion } from './withdraw.js';

/** A request whose subject changed, with what changed. */
export interface OutdatedRequest {
  question: StoredQuestion;
  /** What changed, for the owner and the agent: "the known gaps changed". */
  changed: string;
  /** What it is now, when that helps the owner: "They are now: 1) …". */
  now?: string;
}

/** The sentence the owner reads after what changed. */
export const ASKED_AGAIN = 'The agent is told to ask again.';

/** The withdrawal's reason: what changed, as the owner reads it. */
export function retiredReason(request: Pick<OutdatedRequest, 'changed' | 'now'>): string {
  // "Since …": what changed may start with a file name, which keeps its case.
  return [`Since you were asked, ${request.changed}.`, request.now, ASKED_AGAIN]
    .filter(Boolean)
    .join(' ');
}

/** Docket retired `q` because its subject changed (its form says so). */
export function isRetired(q: Pick<StoredQuestion, 'form' | 'withdrawn_at'>): boolean {
  if (q.withdrawn_at === null || !q.form) return false;
  try {
    const form = JSON.parse(q.form) as { retired?: { changed?: unknown } } | null;
    return typeof form?.retired?.changed === 'string';
  } catch {
    return false;
  }
}

/** The stored form with the mark the notice and the refusal read. */
function retiredForm(raw: string | null, changed: string): string | null {
  try {
    const form: unknown = raw ? JSON.parse(raw) : null;
    if (!form || typeof form !== 'object' || Array.isArray(form)) return raw;
    return JSON.stringify({ ...form, retired: { changed } });
  } catch {
    return raw;
  }
}

/** Retire each request: a withdrawal by Docket with what changed, in this write. */
export function retire(w: WriteContext, config: Config, requests: readonly OutdatedRequest[]) {
  for (const request of requests) {
    const q = request.question;
    const reason = retiredReason(request);
    withdrawQuestion(w, { config }, q, {
      by: 'Docket',
      reason,
      form: retiredForm(q.form, request.changed),
      summary: `Docket withdrew an out-of-date question: “${q.text.length > 200 ? `${q.text.slice(0, 199)}…` : q.text}” ${reason}`,
      data: { retired: true },
    });
  }
}

/**
 * The write path's hook: after a ticket's known gaps change, or a planning
 * document gets a version, retire what that made out of date.
 */
export function retireOutdated(w: WriteContext, config: Config, change: RowChange): void {
  if (change.table === 'items' && !change.inserted && change.keys.includes('known_gaps')) {
    retire(w, config, outdatedGapsRequests(w, change.id));
    return;
  }
  if (change.table !== 'document_versions' || !change.inserted) return;
  const doc = w.db.sqlite
    .prepare(
      `SELECT d.item_id, d.kind FROM document_versions v JOIN documents d ON d.id = v.document_id
       WHERE v.id = ?`,
    )
    .get(change.id) as { item_id: string | null; kind: string } | undefined;
  if (doc?.kind === 'planning' && doc.item_id)
    retire(w, config, outdatedPlanningRequests(w, doc.item_id));
}
