import {
  ToolError,
  NOTICE_ACTION_WORDS,
  noticeReasonSchema,
  type NoticeRecord,
  type RouteQuery,
} from '@docket/shared';
import type { ReadContext, WriteContext } from '../contracts.js';
import type { notices } from '../../db/schema.js';
import { usageSetting } from '../usage.js';
import { readUsageSlots } from '../usage-slots.js';
import { checks, type Notice, type Quarter, type State } from './index.js';
import { rule, measure, type Sample } from './rule.js';
import { verdictFor, type Verdict } from './reason.js';

type Row = typeof notices.$inferSelect;
const iso = (at: number) => new Date(at).toISOString();
const boundary = (at: number) => Math.floor(at / rule.quarter) * rule.quarter;
const stale = 20 * 60_000;
type Pass = {
  state: string;
  at: string;
  coverage_start_at: string | null;
  backlog_files: number | null;
  provider_scan: { logs_grew: number; usage_lines: number }[] | null;
};
type Gap = { start: string; end: string | null };
type Progress = { through?: number; seen?: string; gaps: Gap[] };
const key = 'usage_notice_progress';
function setting<T>(r: ReadContext, name: string): T | undefined {
  const value = r.db.sqlite.prepare('SELECT value FROM settings WHERE key=?').pluck().get(name) as
    string | undefined;
  return value ? JSON.parse(value) : undefined;
}
function unreadable(pass?: Pass) {
  return pass?.provider_scan?.some((p) => p.logs_grew > 0 && p.usage_lines === 0);
}
function progress(r: ReadContext): Progress {
  return setting<Progress>(r, key) ?? { gaps: [] };
}
function missing(r: ReadContext): NoticeRecord[] {
  const p = progress(r);
  const seen = setting<string>(r, 'usage_helper_seen_at');
  const pass = setting<Pass>(r, 'usage_helper_pass');
  const source = r.db.sqlite
    .prepare("SELECT updated_at FROM settings WHERE key='usage_source'")
    .pluck()
    .get() as string;
  const start = seen ?? source;
  if (!p.gaps.at(-1)?.start || p.gaps.at(-1)?.end) {
    if (unreadable(pass) || !seen || Date.parse(r.now) - Date.parse(start) >= stale)
      p.gaps.push({ start, end: null });
  }
  return p.gaps.map(({ start, end }) => ({
    id: 'gap-' + Date.parse(start),
    check: 'usage',
    kind: 'missing',
    state: 'miss',
    reason: 'not_clear',
    subject: 'usage',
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
  return {
    id: row.id,
    version: row.version,
    check: 'usage',
    kind: row.kind,
    reason,
    role: outside ? 'outside' : null,
    subject: row.subject,
    state: outside
      ? 'outside'
      : reason === 'limit_faster_than_work'
        ? 'limit'
        : row.kind === 'expected'
          ? 'busy'
          : 'look',
    started_at: row.started_at,
    last_seen_at: row.last_seen_at,
    observed_at: row.updated_at,
    ended_at: row.ended_at,
    bug_id: row.bug_item_id,
    acknowledged_by: row.acknowledged_by,
    acknowledged_at: row.acknowledged_at,
    useful: row.useful === null ? null : Boolean(row.useful),
  };
}
function absent(): never {
  throw new ToolError('not_found', 'Notice not found.');
}
export function readNotice(r: ReadContext, id: string) {
  if (!usageSetting(r.db).enabled) return absent();
  if (id.startsWith('gap-')) return missing(r).find((n) => n.id === id) ?? absent();
  const row = r.db.sqlite
    .prepare("SELECT * FROM notices WHERE check_name='usage' AND id=?")
    .get(id) as Row | undefined;
  return row ? record(row) : absent();
}
export function listNotices(r: ReadContext, q: RouteQuery<'notices.list'>) {
  if (!usageSetting(r.db).enabled) return { notices: [], next_cursor: null };
  const rows = r.db.sqlite
    .prepare(
      "SELECT * FROM notices WHERE check_name='usage' AND (?='all' OR project_key IS NULL OR project_key=?)",
    )
    .all(q.scope, q.scope) as Row[];
  const all = [...missing(r), ...rows.map(record)].sort(
    (a, b) => b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id),
  );
  const start = q.cursor ? all.findIndex((n) => n.id === q.cursor) + 1 : 0;
  if (q.cursor && !start) return absent();
  const notices = all.slice(start, start + q.limit);
  return { notices, next_cursor: start + q.limit < all.length ? notices.at(-1)!.id : null };
}
export function answer(
  w: WriteContext,
  id: string,
  version: number | undefined,
  action: 'acknowledge' | 'undo' | 'useful',
  useful?: boolean,
) {
  const notice = readNotice(w, id);
  if (notice.kind === 'missing') return absent();
  w.checkVersion('notices', id, version);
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
  return { notice: readNotice(w, id) };
}

type Slot = Quarter['slots'][number] & {
  project: string | null;
  item: string | null;
  role: string | null;
  provider: string;
};
type Bucket = { slots: Slot[]; limits: Map<string, { percent: number; reset: number }> };
function buckets(r: ReadContext, start: number, end: number) {
  const data = new Map<number, Bucket>();
  for (let t = start; t < end; t += rule.quarter) data.set(t, { slots: [], limits: new Map() });
  const range = [iso(start), iso(end)];
  for (const s of readUsageSlots(r.db, range[0]!, range[1]!)) {
    data
      .get(Date.parse(s.quarter_start))
      ?.slots.push({
        session_id: s.session_id,
        project: s.project_key,
        item: s.item_id,
        role: s.role,
        provider: s.provider,
        responses: s.responses,
        confident_tokens: s.confident_tokens,
        ambiguous_tokens: s.ambiguous_tokens,
        ambiguous_responses: s.ambiguous_responses,
      });
  }
  const sql = r.db.sqlite;
  const outside = sql
    .prepare(
      `SELECT quarter_start,session_code,provider,responses,fresh_input+cached_input+cache_write+output AS tokens FROM usage_outside WHERE quarter_start>=? AND quarter_start<? ORDER BY quarter_start,session_code`,
    )
    .all(...range) as {
    quarter_start: string;
    session_code: string;
    provider: string;
    responses: number;
    tokens: number;
  }[];
  for (const s of outside)
    data
      .get(Date.parse(s.quarter_start))
      ?.slots.push({
        session_id: 'outside:' + s.session_code,
        project: null,
        item: null,
        role: 'outside',
        provider: s.provider,
        responses: s.responses,
        confident_tokens: s.tokens,
        ambiguous_tokens: 0,
        ambiguous_responses: 0,
      });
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
  at: number;
  sample: Omit<Ready, 'limits'> & { limits: [string, { rise: number; busy: number } | null][] };
  quarters: { at: number; slots: Slot[] }[];
  history: { tokens: number; responses: number; sessions: number }[];
};
function evidence(data: Map<number, Bucket>, at: number, sample: Ready): Evidence {
  const history: Evidence['history'] = [];
  for (let t = at - rule.span; t > at - rule.lookback; t -= 4 * rule.quarter) {
    const w = measure(data, t);
    if (w && w.responses >= rule.minTurns)
      history.push({ tokens: w.tokens, responses: w.responses, sessions: w.totals.size });
  }
  const quarters: Evidence['quarters'] = [];
  for (let t = at - rule.span; t < at; t += rule.quarter)
    quarters.push({ at: t, slots: data.get(t)!.slots });
  return { at, sample: { ...sample, limits: Array.from(sample.limits) }, quarters, history };
}
type Finding = Evidence & { verdict: Verdict };
function walk(r: ReadContext, p: Progress, pass: Pass, decide: typeof verdictFor) {
  const sql = r.db.sqlite;
  const end = boundary(Date.parse(pass.at));
  const coverage = Math.ceil(Date.parse(pass.coverage_start_at!) / rule.quarter) * rule.quarter;
  const first = Math.max(coverage + rule.span, (p.through ?? coverage) + rule.quarter);
  if (first > end || !Number.isFinite(first)) return;
  const data = buckets(r, Math.max(coverage, first - rule.lookback - rule.span), end);
  const steps: { at: number; sample: Sample }[] = [];
  const findings: Finding[] = [];
  for (let at = first; at <= end; at += rule.quarter) {
    const sample = checks.usage.evaluate(data, at);
    if (
      sample.status === 'ready' &&
      (sample.tokens > rule.high * sample.busy ||
        sample.sessions.length ||
        Array.from(sample.limits.values()).some((l) => l && l.rise > rule.high * l.busy))
    ) {
      const input = evidence(data, at, sample);
      const verdict = decide(input);
      if ('status' in verdict) break;
      sample.unexpected = verdict.unexpected;
      input.sample.unexpected = sample.unexpected;
      findings.push({ ...input, verdict });
    }
    steps.push({ at, sample });
  }
  if (!steps.length) return;
  const rows = sql
    .prepare("SELECT * FROM notices WHERE check_name='usage' ORDER BY started_at")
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
    const prior: Finding[] = old ? JSON.parse(old.findings_json) : [];
    const all = prior.concat(findings.filter((f) => f.at >= n.opened && f.at <= n.last));
    const latest = all.findLast((f) => f.verdict.unexpected === n.unexpected) ?? all.at(-1)!;
    const again = old && n.asks.length > (JSON.parse(old.asks_json) as number[]).length;
    sql
      .prepare(
        `INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,ended_at,last_told_level,numbers_json,findings_json,reason_code,asks_json,created_at,updated_at)
 VALUES(@id,'usage',@kind,@subject,@start,@last,@end,@level,@numbers,@findings,@reason,@asks,@start,@now)
 ON CONFLICT(id) DO UPDATE SET kind=@kind,subject=@subject,last_seen_at=@last,ended_at=@end,last_told_level=@level,numbers_json=@numbers,findings_json=@findings,reason_code=@reason,asks_json=@asks,updated_at=@now,version=version+1,
 acknowledged_at=CASE WHEN @again THEN NULL ELSE acknowledged_at END,acknowledged_by=CASE WHEN @again THEN NULL ELSE acknowledged_by END`,
      )
      .run({
        id: old?.id ?? 'usage-' + n.opened,
        kind: n.unexpected ? 'unexpected' : 'expected',
        subject: n.sessions[0] ?? n.limits[0] ?? 'usage',
        start: iso(n.opened),
        last: iso(n.last),
        end: n.closed === null ? null : iso(n.closed),
        level: n.lastTold ?? 0,
        numbers: JSON.stringify(n),
        findings: JSON.stringify(all),
        reason: latest.verdict.reason,
        asks: JSON.stringify(n.asks),
        now: pass.at,
        again: again ? 1 : 0,
      });
  }
}

export function runNotices(r: ReadContext, decide = verdictFor) {
  if (!usageSetting(r.db).enabled) return;
  const pass = setting<Pass>(r, 'usage_helper_pass');
  if (!pass || pass.at !== setting<string>(r, 'usage_helper_seen_at')) return;
  const sql = r.db.sqlite;
  sql
    .transaction(() => {
      const p = progress(r);
      const last = p.gaps.at(-1);
      if (last?.end === null) {
        if (!unreadable(pass)) last.end = pass.at;
      } else if (unreadable(pass)) p.gaps.push({ start: pass.at, end: null });
      else if (p.seen && Date.parse(pass.at) - Date.parse(p.seen) >= stale)
        p.gaps.push({ start: p.seen, end: pass.at });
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
