import { noticeRoleSchema } from '@docket/shared';
import type { ReadContext, Services, WriteContext } from '../contracts.js';
import { placedRole } from '../usage-ingest/session.js';
import { SYSTEM_ACTOR, WritePath } from '../write.js';
import { scheduleInvestigation } from './investigate.js';
import { numericCounts, patternFor } from './patterns.js';
import type { Verdict } from './reason.js';
import { OWNER_ZONE } from './rule.js';
import type { Evidence } from './service.js';

type Finding = Evidence & { verdict: Verdict; received_at?: string; bug_cause?: string };
type Slot = Evidence['quarters'][number]['slots'][number];
const day = new Intl.DateTimeFormat('en-CA', { timeZone: OWNER_ZONE });
const aggregate = {
  more_steps: 'More steps',
  longer_conversations: 'Longer conversations',
  limit_faster_than_work: 'Limit faster than the work',
};

function unique(values: (string | null)[]) {
  return new Set(values).size === 1 ? values[0] : undefined;
}

function projectFor(slots: Slot[], primary: string | undefined) {
  const totals = new Map<string, number>();
  for (const s of slots) {
    if (!s.project) continue;
    totals.set(s.project, (totals.get(s.project) ?? 0) + s.confident_tokens);
  }
  // DKT-602 takes the lexical first project for a shared standout. For
  // aggregate rises use that same order only to break equal token shares.
  const projects = [...totals.keys()].sort();
  if (!primary) projects.sort((a, b) => totals.get(b)! - totals.get(a)!);
  return projects[0];
}

function scopeFor(f: Finding) {
  const primary = f.sample.sessions[0];
  // A standout can resolve to a role alone. Keep aggregate scope ticket-based.
  const slots = f.quarters
    .flatMap((q) => q.slots)
    .filter((s) =>
      primary ? s.session_code === primary && placedRole(s.role) : s.item && s.role !== 'outside',
    );
  const project = projectFor(slots, primary);
  if (!project) return null;
  const placed = slots.filter((s) => s.project === project);
  const ticket = unique(placed.map((s) => s.item));
  const role = noticeRoleSchema.safeParse(unique(placed.map((s) => s.role))).data;
  const wide = !primary && f.verdict.reason === 'not_clear';
  if (!wide && !ticket && !role) return null;
  if (placed.some((s) => s.ambiguous_tokens > 0 || (s.ambiguous_responses ?? 0) > 0)) return null;
  const key = JSON.stringify([
    project,
    f.verdict.reason,
    wide ? 'project' : ticket ? 'ticket' : 'role',
    wide ? 'project-wide' : (ticket ?? role),
  ]);
  return { project, primary, placed, key };
}

// The usage comparison remains intact. Only the owner-facing reason
// depends on whether its evidence resolves to one filing scope.
export function noticeCause(f: Finding) {
  const { reason, unexpected } = f.verdict;
  if (!unexpected || reason === 'not_clear' || reason === 'outside_your_tickets') return reason;
  return scopeFor(f) ? reason : 'not_clear';
}

function candidate(f: Finding) {
  const { reason } = f.verdict;
  if (reason === 'outside_your_tickets' || reason === 'more_work') return;
  const scope = scopeFor(f);
  if (!scope) return null;
  const { project, primary, placed, key } = scope;
  const roles = new Map<string, (string | null)[]>();
  for (const s of placed) {
    const values = roles.get(s.session_code) ?? [];
    values.push(s.role);
    roles.set(s.session_code, values);
  }
  const codes = [...roles.keys()].sort();
  if (codes.some((c) => !/^[a-f0-9]{64}$/.test(c))) return;
  const tokens = placed.reduce((n, s) => n + s.confident_tokens, 0);
  let steps = placed.reduce((n, s) => n + s.responses, 0);
  let label: string;
  const details: string[] = [];
  if (reason === 'not_clear' && !primary) label = 'Not clear';
  else if (
    reason === 'more_steps' ||
    reason === 'longer_conversations' ||
    reason === 'limit_faster_than_work'
  ) {
    if (primary) return;
    label = aggregate[reason];
  } else {
    if (!primary) return;
    const check = f.session_checks?.find((c) => c.session_code === primary);
    const counts = numericCounts(check);
    if (!check?.done_at || !counts || patternFor(check) !== reason) return;
    label = {
      not_clear: 'Not clear',
      very_long_conversation: 'Very long conversation',
      same_call_repeated: 'Same call repeated',
      very_large_outputs: 'Very large outputs',
      many_failures_in_a_row: 'Failures in a row',
      many_helpers_started: 'Helpers started',
    }[reason];
    steps = counts.steps;
    details.push(
      'Peak context tokens: ' + counts.largest_context_tokens,
      'Most repeated call: ' + counts.most_repeated_call_count,
      'Largest output bytes: ' + counts.largest_output_bytes,
      'Consecutive failures: ' + counts.errors,
      'Helpers started: ' + counts.helpers_started,
    );
  }
  if (!Number.isSafeInteger(tokens) || tokens < 0 || !Number.isSafeInteger(steps) || steps < 0)
    return;
  // An unclear project-wide rise has no individual session to name.
  const sessions =
    reason === 'not_clear' && !primary
      ? []
      : codes.map((code) => {
          const word = noticeRoleSchema.safeParse(unique(roles.get(code)!)).data;
          return word ? 'Session (' + word + '): ' + code : 'Session: ' + code;
        });
  const text = ['Tokens: ' + tokens, 'Steps: ' + steps, ...sessions, ...details].join('\n');
  return { project, key, title: 'Unexpected usage - ' + label, text };
}

type Bug = { id: string; status: string; created_at: string; cause: string };
function closed(bug: Bug) {
  return bug.status === 'done' || bug.status === 'canceled';
}
// Receipt belongs to the evidence, never to the mutable notice. Before
// receipt stamps, the last observed boundary is the available fallback.
function observationDay(f: Finding, lastSeen: string) {
  const primary = f.sample.sessions[0];
  const done = primary && f.session_checks?.find((c) => c.session_code === primary)?.done_at;
  const received = f.received_at ? Date.parse(f.received_at) : (f.at ?? Date.parse(lastSeen));
  return day.format(done ? Math.max(received, Date.parse(done)) : received);
}

function file(w: WriteContext, services: Services) {
  const sql = w.db.sqlite;
  const pending = sql
    .prepare(
      `SELECT id,reason_code,last_seen_at,findings_json FROM notices
 WHERE check_name='usage' AND kind='unexpected' AND bug_item_id IS NULL
 ORDER BY started_at,id`,
    )
    .all() as { id: string; reason_code: string; last_seen_at: string; findings_json: string }[];
  if (!pending.length) return;
  // The originating finding retains the key even if the notice grows or
  // the owner edits the bug. Repeat notices never consume another slot.
  const bugs = sql
    .prepare(
      `SELECT i.id,i.status,i.created_at,json_extract(f.value,'$.bug_cause') AS cause
 FROM notices n JOIN items i ON i.id=n.bug_item_id JOIN json_each(n.findings_json) f
 WHERE json_extract(f.value,'$.bug_cause') IS NOT NULL ORDER BY i.created_at,i.rowid`,
    )
    .all() as Bug[];
  const today = day.format(new Date(w.now));
  const created = new Map<string, number>();
  const latest = new Map<string, Bug>();
  for (const bug of bugs) {
    const date = day.format(new Date(bug.created_at));
    created.set(date, (created.get(date) ?? 0) + 1);
    const prior = latest.get(bug.cause);
    // A reopened predecessor takes precedence over a closed successor.
    if (!prior || closed(prior) || !closed(bug)) latest.set(bug.cause, bug);
  }
  let remaining = 2 - (created.get(today) ?? 0);
  const attach = sql.prepare(
    'UPDATE notices SET bug_item_id=?,findings_json=?,version=version+1,updated_at=? WHERE id=?',
  );
  const deferred: { key: string; text: string; id: string; findings_json: string }[] = [];
  for (const row of pending) {
    const findings = JSON.parse(row.findings_json) as Finding[];
    const f = findings.findLast((entry) => entry?.verdict?.unexpected);
    if (!f?.sample?.sessions || !Array.isArray(f.quarters) || f.verdict.reason !== row.reason_code)
      continue;
    const c = candidate(f);
    if (c === null) {
      if (row.reason_code === 'not_clear') continue;
      // The verdict describes the rise. A mixed scope cannot identify its
      // cause for the owner. Keep the underlying evidence for later readings.
      w.update('notices', row.id, { reason_code: 'not_clear' });
      w.event({
        type: 'project.updated',
        summary: 'Usage cause not clear',
        data: { notice_id: row.id },
      });
      continue;
    }
    if (!c) continue;
    const old = latest.get(c.key);
    let id: string;
    if (old && !closed(old)) {
      id = old.id;
      services.evidence.addNote(w, { id, text: c.text });
    } else {
      if (remaining <= 0) continue;
      const observed = observationDay(f, row.last_seen_at);
      if (observed !== today && (created.get(observed) ?? 0) >= 2) {
        deferred.push({ key: c.key, text: c.text, id: row.id, findings_json: row.findings_json });
        continue;
      }
      const bug = services.items.create(w, {
        project: c.project,
        type: 'Bug',
        status: 'inbox',
        title: c.title,
        description_md: c.text,
      });
      id = bug.id;
      if (old)
        services.links.link(w, {
          from: id,
          to: old.id,
          type: 'relates',
          reason: 'Same usage cause',
        });
      f.bug_cause = c.key;
      latest.set(c.key, { id, cause: c.key, status: bug.status, created_at: w.now });
      remaining--;
    }
    attach.run(id, JSON.stringify(findings), w.now, row.id);
  }
  // An earlier capped observation can precede the fresh observation
  // that opens its bug in this same batch. No extra upload is needed.
  for (const row of deferred) {
    const bug = latest.get(row.key);
    if (!bug || closed(bug)) continue;
    services.evidence.addNote(w, { id: bug.id, text: row.text });
    attach.run(bug.id, row.findings_json, w.now, row.id);
  }
}

// The pass has already committed. WritePath takes BEGIN IMMEDIATE before
// reading either the daily allowance or the open bug for a cause.
export function scheduleBugs(r: ReadContext, services: Services) {
  setImmediate(() => {
    try {
      new WritePath({ db: r.db, clock: () => new Date(r.now) }).run(
        { actor: SYSTEM_ACTOR, operation: 'notice.bugs', args: {} },
        (w) => file(w, services),
      );
      // Only this callback knows the filing transaction committed. A sibling
      // immediate in the notice binding would also run after a rollback.
      scheduleInvestigation(r, services);
    } catch {
      // Leave the notice intact for the next pass. Never log evidence.
    }
  });
}
