import {
  ToolError,
  USAGE_HELPER_STALE_MS as stale,
  NOTICE_ACTION_WORDS,
  noticeReasonSchema,
  noticeRoleSchema,
  noticeSubject,
  NOTICE_ROLES,
  type NoticeRecord,
  type NoticeHealth,
  type NoticeNumbers,
  type RouteQuery,
} from '@docket/shared';
import type { ReadContext, Services, WriteContext } from '../contracts.js';
import type { notices } from '../../db/schema.js';
import {
  currentSessions,
  findingProvider,
  placedRole,
  sessionCode,
} from '../usage-ingest/session.js';
import { latestUsageLimits } from '../usage-limits.js';
import { usageSetting } from '../usage.js';
import { readUsageSlots } from '../usage-slots.js';
import { noticeEvidence } from './detail.js';
import { checks, type Notice, type Quarter, type State } from './index.js';
import { rule, measure, compare, type Window, type Sample } from './rule.js';
import { numericCounts, type SessionCheck } from './patterns.js';
import { withInvestigation } from './agent-answer.js';
import { investigatorSessions } from './investigate.js';
import { noticeCause, scheduleBugs } from './bugs.js';
import { verdictFor, type Verdict } from './reason.js';

type Row = typeof notices.$inferSelect;
// History pages never load the potentially large per-quarter evidence.
const columns = `id, version, kind, reason_code, subject, started_at, last_seen_at,
 ended_at, investigation_state, bug_item_id, acknowledged_by, acknowledged_at, useful`;
const iso = (at: number) => new Date(at).toISOString();
const boundary = (at: number) => Math.floor(at / rule.quarter) * rule.quarter;

type Pass = {
  inventory_attempt?: number | null;
  source_gap?: string;
  state: string;
  at: string;
  coverage_start_at: string | null;
  backlog_files: number | null;
  provider_scan:
    { client?: string; logs_grew: number; usage_lines: number; malformed?: boolean }[] | null;
};
// Existing closed gaps cannot be attributed retrospectively.
type Gap = { start: string; end: string | null; cause?: 'unreadable' | 'stale' | 'source_gap' };
type Progress = { through?: number; seen?: string; gaps: Gap[] };
const key = 'usage_notice_progress';
function setting<T>(r: ReadContext, name: string): T | undefined {
  const value = r.db.sqlite.prepare('SELECT value FROM settings WHERE key=?').pluck().get(name) as
    string | undefined;
  return value ? JSON.parse(value) : undefined;
}
function unreadable(pass?: Pass) {
  return pass?.provider_scan?.some((scan) => {
    // A forward read can consume only context, or stop at its byte limit.
    // Keep the growth heuristic for helpers without an explicit parse result.
    if (scan.client === 'codex' && scan.malformed !== undefined) return scan.malformed;
    return scan.logs_grew > 0 && scan.usage_lines === 0;
  });
}
function progress(r: ReadContext): Progress {
  return setting<Progress>(r, key) ?? { gaps: [] };
}
export function usageGaps(
  p: Progress,
  seen: string | undefined,
  pass: Pass | undefined,
  source: string,
  now: string,
): Gap[] {
  const start = seen ?? source;
  if (p.gaps.at(-1)?.end !== null) {
    if (pass?.source_gap) return [...p.gaps, { start: pass.source_gap, end: null }];
    if (unreadable(pass) || !seen || Date.parse(now) - Date.parse(start) >= stale)
      return [...p.gaps, { start, end: null }];
  }
  return p.gaps;
}
function missing(r: ReadContext): NoticeRecord[] {
  const p = progress(r);
  const seen = setting<string>(r, 'usage_helper_seen_at');
  const pass = setting<Pass>(r, 'usage_helper_pass');
  const source = r.db.sqlite
    .prepare("SELECT updated_at FROM settings WHERE key='usage_source'")
    .pluck()
    .get() as string;
  return usageGaps(p, seen, pass, source, r.now).map(({ start, end }) => ({
    id: 'gap-' + Date.parse(start),
    check: 'usage',
    kind: 'missing',
    state: 'miss',
    reason: 'not_clear',
    subject: noticeSubject('usage', null),
    role: null,
    started_at: start,
    last_seen_at: end ?? start,
    observed_at: start,
    ended_at: end,
    version: 1,
    bug_id: null,
    acknowledged_by: null,
    acknowledged_at: null,
    useful: null,
  }));
}

function record(row: Row): NoticeRecord {
  const reason = noticeReasonSchema.parse(row.reason_code);
  const outside = reason === 'outside_your_tickets';
  // Reconstruct from the vocabulary even when reading legacy or invalid subjects.
  const role = outside
    ? 'outside'
    : (NOTICE_ROLES.find((role) => noticeSubject('usage', role) === row.subject) ?? null);
  return {
    id: row.id,
    version: row.version,
    check: 'usage',
    kind: row.kind,
    reason,
    role,
    subject: noticeSubject('usage', role),
    state: outside
      ? 'outside'
      : reason === 'limit_faster_than_work'
        ? 'limit'
        : row.kind === 'expected'
          ? 'busy'
          : 'look',
    started_at: row.started_at,
    last_seen_at: row.last_seen_at,
    observed_at: row.last_seen_at,
    ended_at: row.ended_at,
    bug_id: row.bug_item_id,
    investigation_state: row.investigation_state as NoticeRecord['investigation_state'],
    acknowledged_by: row.acknowledged_by,
    acknowledged_at: row.acknowledged_at,
    useful: row.useful === null ? null : Boolean(row.useful),
  };
}
function absent(): never {
  throw new ToolError('not_found', 'Notice not found.');
}
// Only measured scalars cross this boundary. Never spread findings or slots.
function projected(r: ReadContext, notice: NoticeRecord): NoticeRecord {
  if (notice.kind === 'missing') return notice;
  const row = r.db.sqlite
    .prepare('SELECT findings_json,asks_json FROM notices WHERE id=?')
    .get(notice.id) as Row;
  const all = JSON.parse(row.findings_json) as Finding[];
  // Filing-only snapshots can identify a bug without carrying runner evidence.
  // Never reconstruct their missing measurements from today's usage rows.
  if (
    !Array.isArray(all) ||
    !all.length ||
    all.some(
      (entry) =>
        !entry?.verdict ||
        !Array.isArray(entry.sample?.sessions) ||
        !Array.isArray(entry.quarters) ||
        entry.quarters.some((q) => !Array.isArray(q?.slots)),
    )
  )
    return notice;
  const { at, sample, quarters, history, session_checks } = displayedFinding(
    all,
    notice.kind === 'unexpected',
  );
  if (
    !Number.isFinite(at) ||
    sample.status !== 'ready' ||
    ![sample.tokens, sample.typical, sample.busy, sample.p99, sample.workingHours].every(
      Number.isFinite,
    ) ||
    !Array.isArray(sample.limits) ||
    sample.limits.some(
      (pair) =>
        !Array.isArray(pair) ||
        typeof pair[0] !== 'string' ||
        (pair[1] !== null && ![pair[1]?.rise, pair[1]?.busy].every(Number.isFinite)),
    ) ||
    !Array.isArray(history) ||
    history.some(
      (h) => !h || ![h.at, h.tokens, h.responses, h.sessions, h.tickets].every(Number.isFinite),
    ) ||
    quarters.some((q) =>
      q.slots.some(
        (slot) =>
          !slot || !Number.isFinite(slot.responses) || !Number.isFinite(slot.confident_tokens),
      ),
    ) ||
    (session_checks !== undefined && !Array.isArray(session_checks))
  )
    return notice;

  // Select the exact contract the runner captured, independent of any
  // additional fields stored alongside it by the filing workflow.
  const captured: Evidence = { at, sample, quarters, history };
  if (session_checks !== undefined) captured.session_checks = session_checks;
  const verdict = verdictFor(captured) as ReturnType<typeof verdictFor> &
    Partial<{
      current: { tickets: number };
      usual: { tickets: number };
      parts: NonNullable<NoticeNumbers['parts']>;
    }>;
  if ('status' in verdict) return notice;
  const numbers: NoticeNumbers = {};
  if (sample.typical > 0) numbers.amount = sample.tokens / sample.typical;
  if (verdict.current && verdict.usual && verdict.parts) {
    numbers.tickets = verdict.current.tickets;
    numbers.usual_tickets = verdict.usual.tickets;
    numbers.parts = {
      sessions: verdict.parts.sessions,
      steps: verdict.parts.steps,
      context: verdict.parts.context,
    };
  }
  const standout = sample.sessions[0];
  const check = session_checks?.find((c) => c.session_code === standout);
  if (standout && sample.tokens > 0) {
    const tokens = quarters
      .flatMap((q) => q.slots)
      .reduce((sum, s) => sum + (s.session_code === standout ? s.confident_tokens : 0), 0);
    numbers.share = Math.round((100 * tokens) / sample.tokens);
    numbers.context_tokens = numericCounts(check)?.largest_context_tokens;
  }
  const limit = sample.limits.find(([, l]) => l && l.rise > rule.high * l.busy);
  if (limit && limit[1]) {
    const [client, , minutes] = limit[0].split(':');
    if (client === 'codex' || client === 'claude-code') {
      numbers.provider = client;
      numbers.window_minutes = Number(minutes);
      numbers.rise = limit[1].rise;
      numbers.usual = limit[1].busy;
      numbers.percent = limit[1].percent;
      if (limit[1].reset) numbers.reset_at = iso(limit[1].reset);
    }
  }
  let state = notice.state;
  if (state === 'look')
    numbers.pending = check?.done_at === null && notice.ended_at === null ? 1 : 0;
  if (notice.bug_id && notice.reason === 'very_long_conversation' && numbers.context_tokens) {
    state =
      sample.tokens > rule.high * sample.busy &&
      numbers.tickets !== undefined &&
      numbers.tickets > (numbers.usual_tickets ?? Infinity)
        ? 'both'
        : 'bug';
  }
  const asks = JSON.parse(row.asks_json) as number[];
  if (state === 'busy' && asks.length > 1 && !notice.acknowledged_at) {
    const answer = r.db.sqlite
      .prepare(
        "SELECT at,json_extract(data,'$.action') AS action FROM events WHERE type='project.updated' AND at>=? AND json_extract(data,'$.notice_id')=? AND json_extract(data,'$.action') IN ('acknowledge','undo') ORDER BY seq DESC LIMIT 1",
      )
      .get(notice.started_at, notice.id) as { at: string; action: string } | undefined;
    if (answer?.action === 'acknowledge' && Date.parse(answer.at) < asks.at(-1)!) {
      const prior = all.findLast((entry) => entry.at <= Date.parse(answer.at))?.sample;
      if (prior && prior.typical > 0) {
        state = 'grew';
        numbers.prior_at = answer.at;
        numbers.prior_amount = prior.tokens / prior.typical;
      }
    }
  }
  return { ...notice, state, numbers };
}
function noticeHealth(r: ReadContext, all: NoticeRecord[]): NoticeHealth {
  const p = progress(r);
  const pass = setting<Pass>(r, 'usage_helper_pass');
  const base = {
    checked_at: p.through ? iso(p.through) : null,
    attempted_at: pass?.at ?? p.seen ?? null,
  };
  const gap = all.find((n) => n.kind === 'missing' && !n.ended_at);
  if (gap) return { ...base, state: 'miss', attempted_at: gap.started_at };
  if (
    !p.through ||
    !pass ||
    pass.state !== 'complete' ||
    pass.backlog_files !== 0 ||
    p.through < boundary(Date.parse(pass.at))
  )
    return { ...base, state: 'unknown' };
  const start = Math.max(
    p.through - rule.lookback - rule.span,
    Date.parse(pass.coverage_start_at ?? ''),
  );
  if (!Number.isFinite(start)) return { ...base, state: 'unknown' };
  const data = buckets(r, start, p.through);
  const sample = compare((t) => measure(data, t), p.through);
  if (sample.status === 'unavailable') return { ...base, state: 'unknown' };
  if (sample.status === 'learning') return { ...base, state: 'learn', seen: sample.workingHours };
  if (all.some((n) => !n.ended_at && n.acknowledged_at)) return { ...base, state: 'run' };
  const missingLimit = latestUsageLimits(r, true).limits.find((l) => l.percent_used === null);
  return missingLimit
    ? { ...base, state: 'part', provider: missingLimit.client }
    : { ...base, state: 'ok' };
}
export function readNotice(r: ReadContext, id: string, history = false) {
  const notice = withInvestigation(r, projected(r, storedNotice(r, id)));
  if (!history || notice.kind === 'missing' || !notice.numbers) return notice;
  const row = r.db.sqlite
    .prepare('SELECT findings_json,asks_json FROM notices WHERE id=?')
    .get(id) as Row;
  const all = JSON.parse(row.findings_json) as Finding[];
  return {
    ...notice,
    detail: noticeEvidence(
      all,
      displayedFinding(all, notice.kind === 'unexpected'),
      JSON.parse(row.asks_json),
    ),
  };
}
function storedNotice(r: ReadContext, id: string) {
  if (!usageSetting(r.db).enabled) return absent();
  if (id.startsWith('gap-')) return missing(r).find((n) => n.id === id) ?? absent();
  const row = r.db.sqlite
    .prepare(`SELECT ${columns} FROM notices WHERE check_name='usage' AND id=?`)
    .get(id) as Row | undefined;
  return row ? record(row) : absent();
}
export function listNotices(r: ReadContext, q: RouteQuery<'notices.list'>) {
  if (!usageSetting(r.db).enabled)
    return {
      notices: [],
      next_cursor: null,
      health: { state: 'off', checked_at: null, attempted_at: null } as const,
    };
  const rows = r.db.sqlite
    .prepare(
      `SELECT ${columns} FROM notices WHERE check_name='usage' AND (?='all' OR project_key IS NULL OR project_key=?)`,
    )
    .all(q.scope, q.scope) as Row[];
  const all = [...missing(r), ...rows.map(record)].sort(
    (a, b) => b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id),
  );
  const matching = q.bug_id ? all.filter((n) => n.bug_id === q.bug_id) : all;
  const start = q.cursor ? matching.findIndex((n) => n.id === q.cursor) + 1 : 0;
  if (q.cursor && !start) return absent();
  const notices = matching.slice(start, start + q.limit);
  return {
    notices: notices.map((n) => withInvestigation(r, projected(r, n))),
    health: noticeHealth(r, all),
    next_cursor: start + q.limit < matching.length ? notices.at(-1)!.id : null,
  };
}
export function answer(
  w: WriteContext,
  id: string,
  version: number | undefined,
  action: 'acknowledge' | 'undo' | 'useful',
  useful?: boolean,
) {
  const notice = storedNotice(w, id);
  if (notice.kind === 'missing') return absent();
  // The generic checkVersion conflict includes the full internal evidence row.
  try {
    w.checkVersion('notices', id, version);
  } catch (error) {
    if (error instanceof ToolError && error.code === 'conflict')
      throw new ToolError('conflict', error.message, { current: notice });
    throw error;
  }
  const ack = action === 'acknowledge';
  const inverse = w.update(
    'notices',
    id,
    action === 'useful'
      ? { useful: useful ? 1 : 0 }
      : { acknowledged_by: ack ? 'owner' : null, acknowledged_at: ack ? w.now : null },
  );
  w.event({
    type: 'project.updated',
    summary: ack
      ? NOTICE_ACTION_WORDS.acknowledged
      : action === 'undo'
        ? NOTICE_ACTION_WORDS.undo
        : useful
          ? NOTICE_ACTION_WORDS.useful
          : NOTICE_ACTION_WORDS.notUseful,
    data: { notice_id: id, action, useful },
    inverse: ack ? [inverse] : null,
  });
  return { notice: storedNotice(w, id) };
}

type Counts = { fresh_input: number; cached_input: number; cache_write: number; output: number };
type Slot = Quarter['slots'][number] &
  Counts & {
    project: string | null;
    item: string | null;
    role: string | null;
    provider: string;
  };
type Bucket = { slots: Slot[]; limits: Map<string, { percent: number; reset: number }> };
function buckets(r: ReadContext, start: number, end: number) {
  const data = new Map<number, Bucket>();
  // A completed scan alone does not prove idle time. Only an actual
  // usage observation establishes a quarter, even for a zero count.
  function observe(at: string) {
    const t = Date.parse(at);
    let bucket = data.get(t);
    if (!bucket) {
      bucket = { slots: [], limits: new Map() };
      data.set(t, bucket);
    }
    return bucket.slots;
  }
  const range = [iso(start), iso(end)];
  const excluded = investigatorSessions(r.db);
  for (const s of readUsageSlots(r.db, range[0]!, range[1]!)) {
    if (excluded.has(s.session_id)) continue;
    observe(s.quarter_start).push({
      session_id: sessionCode(s.session_id),
      project: s.project_key,
      item: s.item_id,
      role: s.role,
      provider: s.provider,
      responses: s.responses,
      fresh_input: s.fresh_input,
      cached_input: s.cached_input,
      cache_write: s.cache_write,
      output: s.output,
      confident_tokens: s.confident_tokens,
      ambiguous_tokens: s.ambiguous_tokens,
      ambiguous_responses: s.ambiguous_responses,
    });
  }
  const sql = r.db.sqlite;
  const outside = sql
    .prepare(
      `SELECT quarter_start,session_code,provider,responses,fresh_input,cached_input,cache_write,output,fresh_input+cached_input+cache_write+output AS tokens FROM usage_outside WHERE quarter_start>=? AND quarter_start<? ORDER BY quarter_start,session_code`,
    )
    .all(...range) as (Counts & {
    quarter_start: string;
    session_code: string;
    provider: string;
    responses: number;
    tokens: number;
  })[];
  const excludedCodes = new Set([...excluded].map(sessionCode));
  for (const s of outside) {
    if (excludedCodes.has(s.session_code)) continue;
    observe(s.quarter_start).push({
      session_id: s.session_code,
      project: null,
      item: null,
      role: 'outside',
      provider: s.provider,
      responses: s.responses,
      fresh_input: s.fresh_input,
      cached_input: s.cached_input,
      cache_write: s.cache_write,
      output: s.output,
      confident_tokens: s.tokens,
      ambiguous_tokens: 0,
      ambiguous_responses: 0,
    });
  }
  const limits = sql
    .prepare(
      `SELECT quarter_start,provider,account_number,window_minutes,percentage_used,reset_at FROM usage_limit_readings WHERE quarter_start>=? AND quarter_start<? ORDER BY quarter_start,provider,account_number,window_minutes`,
    )
    .all(...range) as {
    quarter_start: string;
    provider: string;
    account_number: number;
    window_minutes: number;
    percentage_used: number;
    reset_at: string;
  }[];
  for (const l of limits)
    data
      .get(Date.parse(l.quarter_start))
      ?.limits.set([l.provider, l.account_number, l.window_minutes].join(':'), {
        percent: l.percentage_used,
        reset: Date.parse(l.reset_at),
      });
  return data;
}
type Ready = Extract<Sample, { status: 'ready' }>;
export type Evidence = {
  session_checks?: SessionCheck[];
  at: number;
  sample: Omit<Ready, 'limits'> & {
    limits: [string, { rise: number; busy: number; percent?: number; reset?: number } | null][];
  };
  quarters: { at: number; slots: (Omit<Slot, 'session_id'> & { session_code: string })[] }[];
  history: { at: number; tokens: number; responses: number; sessions: number; tickets: number }[];
};
function order(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function evidence(
  data: Map<number, Bucket>,
  at: number,
  sample: Ready,
  read: (t: number) => Window | null,
): Evidence {
  const history: Evidence['history'] = [];
  for (let t = at - rule.span; t > at - rule.lookback; t -= 4 * rule.quarter) {
    const w = read(t);
    if (!w || w.responses < rule.minTurns) continue;
    const tickets = new Set<string>();
    for (let q = t - rule.span; q < t; q += rule.quarter) {
      for (const slot of data.get(q)!.slots) if (slot.item) tickets.add(slot.item);
    }
    history.push({
      at: t,
      tokens: w.tokens,
      responses: w.responses,
      sessions: w.totals.size,
      tickets: tickets.size,
    });
  }
  const quarters: Evidence['quarters'] = [];
  for (let t = at - rule.span; t < at; t += rule.quarter)
    quarters.push({
      at: t,
      slots: data
        .get(t)!
        .slots.map(({ session_id, ...slot }) => ({ session_code: session_id, ...slot })),
    });
  // Canonicalize once at capture. Buckets are chronological, history newest
  // first. The complete fixed-shape slot breaks ties across project rows.
  for (const { slots } of quarters)
    slots.sort(
      (a, b) =>
        order(a.session_code, b.session_code) || order(JSON.stringify(a), JSON.stringify(b)),
    );
  const latest = data.get(at - rule.quarter)?.limits;
  const limits: Evidence['sample']['limits'] = [];
  for (const [key, rise] of sample.limits) {
    const point = latest?.get(key);
    limits.push([
      key,
      rise && point ? { ...rise, percent: point.percent, reset: point.reset } : null,
    ]);
  }
  limits.sort(([a], [b]) => order(a, b));
  return { at, sample: { ...sample, limits }, quarters, history, session_checks: [] };
}
type Finding = Evidence & { verdict: Verdict; received_at?: string };
type StoredCheck = Pick<SessionCheck, 'session_code' | 'asked_at' | 'done_at'> & {
  notice_id: string;
  project_key: string | null;
  counts_json: string;
};

function checksFor(r: ReadContext, id: string) {
  const rows = r.db.sqlite
    .prepare(
      'SELECT notice_id,project_key,session_code,asked_at,done_at,counts_json FROM notice_sessions WHERE notice_id=? ORDER BY session_code',
    )
    .all(id) as StoredCheck[];
  const resolve = currentSessions(
    r.db,
    rows.filter((row) => row.done_at !== null),
  );
  const bindings = new Map<string, { project: string | null; provider: string }>();
  const checks = rows.map((row): SessionCheck => {
    const { session_code, asked_at, done_at } = row;
    const request = resolve(row);
    if (done_at === null || !request) return { session_code, asked_at, done_at: null };
    bindings.set(session_code, { project: row.project_key, provider: request.client });
    const counts = numericCounts(JSON.parse(row.counts_json));
    return counts
      ? { session_code, asked_at, done_at, ...counts }
      : { session_code, asked_at, done_at };
  });
  // A later finding can reuse a code without sharing the original identity.
  function matches(f: Finding, code: string) {
    const binding = bindings.get(code);
    return binding !== undefined && findingProvider(f, code, binding.project) === binding.provider;
  }
  return { checks, matches };
}

// Only a completed check can change an existing explanation. Pending
// requests do not warrant a second verdict at the opening boundary.
function applyResults(f: Finding, checks: SessionCheck[], decide: typeof verdictFor) {
  f.session_checks = checks;
  const verdict = decide(f);
  if (!('status' in verdict)) f.verdict = verdict;
}

// Preserve an existing outside attribution while the same anonymous
// standout continues. A different subject or new evidence takes precedence.
function displayedFinding(all: Finding[], unexpected: boolean) {
  const latest = all.findLast((f) => f.verdict.unexpected === unexpected) ?? all.at(-1)!;
  const code = latest.sample.sessions[0];
  if (!code || latest.verdict.reason !== 'not_clear') return latest;
  for (let i = all.lastIndexOf(latest); i >= 0; i--) {
    const f = all[i]!;
    if (f.sample.sessions[0] !== code) break;
    const slots = f.quarters.flatMap((q) => q.slots).filter((s) => s.session_code === code);
    if (!slots.length || slots.some((s) => s.role !== 'outside')) break;
    if (f.session_checks === undefined && f.verdict.reason === 'outside_your_tickets') return f;
  }
  return latest;
}

function placedProject(f: Finding, code: string) {
  return f.quarters
    .flatMap((q) => q.slots)
    .flatMap((s) =>
      s.session_code === code && s.project !== null && placedRole(s.role) ? [s.project] : [],
    )
    .sort()[0];
}

// DKT-585 can finish a request between closed quarters, even on the pass
// that closes the notice. Refresh before advancing, without replaying asks.
function refreshSessions(r: ReadContext, at: string, decide: typeof verdictFor) {
  const sql = r.db.sqlite;
  const open = sql
    .prepare(
      "SELECT id,findings_json FROM notices WHERE check_name='usage' AND kind='unexpected' AND ended_at IS NULL",
    )
    .all() as Pick<Row, 'id' | 'findings_json'>[];
  for (const row of open) {
    const { checks: stored, matches } = checksFor(r, row.id);
    const completed = new Map(
      stored.filter((c) => c.done_at !== null).map((c) => [c.session_code, c]),
    );
    if (!completed.size) continue;
    const all = JSON.parse(row.findings_json) as Finding[];
    let changed = false;
    for (const f of all) {
      // Bind replies only to requests captured on this finding. Absent
      // (legacy) and empty lists have nothing to resolve.
      if (!f.session_checks?.some((c) => c.done_at === null && matches(f, c.session_code)))
        continue;
      const checks = f.session_checks.map((c) =>
        c.done_at === null && matches(f, c.session_code) ? (completed.get(c.session_code) ?? c) : c,
      );
      applyResults(f, checks, decide);
      changed = true;
    }
    if (!changed) continue;
    const latest = displayedFinding(all, true);
    sql
      .prepare(
        'UPDATE notices SET findings_json=?,reason_code=?,updated_at=?,version=version+1 WHERE id=?',
      )
      .run(JSON.stringify(all), noticeCause(latest), at, row.id);
  }
}

function prepareSessions(
  r: ReadContext,
  id: string,
  added: Finding[],
  at: string,
  decide: typeof verdictFor,
) {
  const { checks: rows, matches } = checksFor(r, id);
  const pending = new Map<string, string>();
  for (const f of added) {
    if (!f.verdict.unexpected) continue;
    for (const code of f.sample.sessions) {
      if (rows.some((row) => row.session_code === code)) continue;
      const project = placedProject(f, code);
      if (project && (!pending.has(code) || project < pending.get(code)!))
        pending.set(code, project);
    }
  }
  for (const session_code of pending.keys())
    rows.push({ session_code, asked_at: at, done_at: null });
  rows.sort((a, b) => order(a.session_code, b.session_code));
  for (const f of added) {
    if (!f.sample.sessions.length) continue;
    const checks = rows.filter(
      (row) =>
        f.sample.sessions.includes(row.session_code) &&
        placedProject(f, row.session_code) !== undefined &&
        (row.done_at === null || matches(f, row.session_code)),
    );
    if (checks.some((c) => c.done_at !== null)) applyResults(f, checks, decide);
    else f.session_checks = checks;
  }
  // The parent must exist before its requests. Both writes share the runner transaction.
  return () => {
    const insert = r.db.sqlite
      .prepare(`INSERT INTO notice_sessions(id,notice_id,project_key,session_code,asked_at,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?)`);
    for (const [code, project] of [...pending].sort(([a], [b]) => order(a, b)))
      insert.run(id + '-' + code, id, project, code, at, at, at);
  };
}

function walk(r: ReadContext, p: Progress, pass: Pass, decide: typeof verdictFor) {
  const sql = r.db.sqlite;
  const end = boundary(Date.parse(pass.at));
  const coverage = Math.ceil(Date.parse(pass.coverage_start_at!) / rule.quarter) * rule.quarter;
  const first = Math.max(coverage + rule.span, (p.through ?? coverage) + rule.quarter);
  if (first > end || !Number.isFinite(first)) return;
  const data = buckets(r, Math.max(coverage, first - rule.lookback - rule.span), end);
  // Historical windows overlap across evaluations. Measure each once per pass.
  const cache = new Map<number, Window | null>();
  function read(t: number) {
    if (!cache.has(t)) cache.set(t, measure(data, t));
    return cache.get(t) ?? null;
  }
  const steps: { at: number; sample: Sample }[] = [];
  const findings: Finding[] = [];
  for (let at = first; at <= end; at += rule.quarter) {
    const sample = compare(read, at);
    if (
      sample.status === 'ready' &&
      (sample.tokens > rule.high * sample.busy ||
        sample.sessions.length ||
        Array.from(sample.limits.values()).some((l) => l && l.rise > rule.high * l.busy))
    ) {
      const input = evidence(data, at, sample, read);
      const verdict = decide(input);
      // Stop before this boundary. A later pass must retry it first.
      if ('status' in verdict) break;
      sample.unexpected = verdict.unexpected;
      input.sample.unexpected = sample.unexpected;
      findings.push({ ...input, verdict, received_at: pass.at });
    }
    steps.push({ at, sample });
  }
  if (!steps.length) return;
  // DKT-584 uses older asks to enforce the daily cap. Only the latest
  // stored spell can change or reopen during a chronological walk.
  const rows = sql
    .prepare(
      "SELECT id,started_at,numbers_json,asks_json FROM notices WHERE check_name='usage' ORDER BY started_at",
    )
    .all() as Row[];
  const history = rows.map((row) => JSON.parse(row.numbers_json) as Notice);
  const state: State = { through: p.through, latest: history.pop(), history };
  const next = checks.usage.advance(state, steps, end);
  p.through = next.through;
  const changed = [
    ...(next.history ?? []).slice(history.length),
    ...(next.latest ? [next.latest] : []),
  ];
  for (const n of changed) {
    const old = rows.find((row) => row.started_at === iso(n.opened));
    if (old?.numbers_json === JSON.stringify(n)) continue;
    const prior: Finding[] = old
      ? JSON.parse(
          sql.prepare('SELECT findings_json FROM notices WHERE id=?').pluck().get(old.id) as string,
        )
      : [];
    const added = findings.filter((f) => f.at >= n.opened && f.at <= n.last);
    const all = prior.concat(added);
    const id = old?.id ?? 'usage-' + n.opened;
    const saveRequests =
      n.unexpected && n.closed === null
        ? prepareSessions(r, id, added, pass.at, decide)
        : undefined;
    // A subsequent busy reading cannot erase an unexpected finding.
    const latest = displayedFinding(all, n.unexpected);
    const standout = latest.sample.sessions[0];
    const slot = latest.quarters
      .flatMap((q) => q.slots)
      .findLast((s) => s.session_code === standout && s.role !== null);
    const role =
      latest.verdict.reason === 'outside_your_tickets'
        ? 'outside'
        : (noticeRoleSchema.safeParse(slot?.role).data ?? null);
    const again = old && n.asks.length > (JSON.parse(old.asks_json) as number[]).length;
    sql
      .prepare(
        `INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,ended_at,last_told_level,numbers_json,findings_json,reason_code,asks_json,created_at,updated_at)
 VALUES(@id,'usage',@kind,@subject,@start,@last,@end,@level,@numbers,@findings,@reason,@asks,@start,@now)
 ON CONFLICT(id) DO UPDATE SET kind=@kind,subject=@subject,last_seen_at=@last,ended_at=@end,last_told_level=@level,numbers_json=@numbers,findings_json=@findings,reason_code=@reason,asks_json=@asks,updated_at=@now,version=version+1,
 acknowledged_at=CASE WHEN @again THEN NULL ELSE acknowledged_at END,acknowledged_by=CASE WHEN @again THEN NULL ELSE acknowledged_by END`,
      )
      .run({
        id,
        kind: n.unexpected ? 'unexpected' : 'expected',
        subject: noticeSubject('usage', role),
        start: iso(n.opened),
        last: iso(n.last),
        end: n.closed === null ? null : iso(n.closed),
        level: n.lastTold ?? 0,
        numbers: JSON.stringify(n),
        findings: JSON.stringify(all),
        reason: noticeCause(latest),
        asks: JSON.stringify(n.asks),
        now: pass.at,
        again: again ? 1 : 0,
      });
    saveRequests?.();
  }
}

// Capture the exact committed coverage before a later upload can replace it.
// Only this small settings row crosses the event-loop boundary.
function completedPass(r: ReadContext) {
  const pass = setting<Pass>(r, 'usage_helper_pass');
  if (pass && pass.at === setting<string>(r, 'usage_helper_seen_at')) return pass;
  return undefined;
}
// Keep diagnostics independent of the transaction and omit raw errors and provider data.
function noticeWarning(reason: string, pass?: Pass) {
  console.warn('usage_notice', { reason, at: pass?.at, attempt: pass?.inventory_attempt });
}

export function scheduleNotices(r: ReadContext, services?: Services) {
  try {
    const pass = completedPass(r);
    if (!pass) return noticeWarning('completion_missing');
    if (!pass.inventory_attempt && pass.at !== r.now) return noticeWarning('legacy_mismatch', pass);
    setImmediate(() => {
      try {
        // A matching failure can invalidate a queued modern completion.
        if (pass.inventory_attempt && JSON.stringify(completedPass(r)) !== JSON.stringify(pass))
          return noticeWarning('superseded', pass);
        runNotices(r, verdictFor, pass);
      } catch {
        return noticeWarning('evaluation_failed', pass);
      }
      try {
        if (services && usageSetting(r.db).enabled) scheduleBugs(r, services);
      } catch {
        noticeWarning('bug_scheduling_failed', pass);
      }
    });
  } catch {
    noticeWarning('scheduling_failed');
  }
}
export function runNotices(r: ReadContext, decide = verdictFor, pass = completedPass(r)) {
  if (!pass) return;
  if (!usageSetting(r.db).enabled) return noticeWarning('disabled', pass);
  const sql = r.db.sqlite;
  sql
    .transaction(() => {
      const p = progress(r);
      refreshSessions(r, pass.at, decide);
      const last = p.gaps.at(-1);
      if (last?.end === null) {
        if (!unreadable(pass) && !pass.source_gap) last.end = pass.at;
      } else if (pass.source_gap)
        p.gaps.push({ start: pass.source_gap, end: null, cause: 'source_gap' });
      else if (unreadable(pass)) p.gaps.push({ start: pass.at, end: null, cause: 'unreadable' });
      else if (p.seen && Date.parse(pass.at) - Date.parse(p.seen) >= stale)
        p.gaps.push({ start: p.seen, end: pass.at, cause: 'stale' });
      p.seen = pass.at;
      if (
        !unreadable(pass) &&
        pass.state === 'complete' &&
        pass.coverage_start_at &&
        pass.backlog_files === 0
      )
        walk(r, p, pass, decide);
      sql
        .prepare(
          'INSERT INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE value<>excluded.value',
        )
        .run(key, JSON.stringify(p), r.now, r.now);
    })
    .immediate();
}
