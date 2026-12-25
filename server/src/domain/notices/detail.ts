import { NOTICE_ROLES, type NoticeEvidence } from '@docket/shared';
import type { Evidence } from './service.js';
import type { Verdict } from './reason.js';
import { numericCounts } from './patterns.js';

type Comparison = {
  tickets: number;
  sessions: number;
  stepsPerSession: number | null;
  contextPerStep: number | null;
};
type Finding = Evidence & {
  verdict: Verdict & { current?: Comparison; usual?: Comparison; projections?: (number | null)[] };
};
type Series = NoticeEvidence['usage'];
function comparison(c?: Comparison): NoticeEvidence['current'] {
  return c ? [c.tickets, c.sessions, c.stepsPerSession, c.contextPerStep] : undefined;
}
function totals(f: Finding, code: string) {
  const slots = f.quarters.flatMap((q) => q.slots).filter((s) => s.session_code === code);
  if (!slots.length) return;
  const steps = slots.reduce((n, s) => n + s.responses, 0);
  const tokens = slots.reduce((n, s) => n + s.confident_tokens, 0);
  return { steps, tokens, context: steps ? tokens / steps : null };
}
function leaders(f: Finding): NoticeEvidence['leaders'] {
  const groups = new Map<string, number>();
  for (const q of f.quarters)
    for (const s of q.slots) {
      // Outside and unplaced sessions never contribute a caller-controlled label.
      const label =
        s.project === null
          ? 'outside'
          : s.item && s.item.startsWith(s.project + '-') && /^[A-Z0-9]+-\d+$/.test(s.item)
            ? s.item
            : (NOTICE_ROLES.find((role) => role === s.role) ?? 'other');
      groups.set(label, (groups.get(label) ?? 0) + s.confident_tokens);
    }
  const ranked = [...groups].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return ranked.map(([label, tokens]) => [
    label,
    tokens,
    f.sample.tokens ? (100 * tokens) / f.sample.tokens : null,
  ]);
}
function limits(all: Finding[], f: Finding): NoticeEvidence['limits'] {
  const result: NonNullable<NoticeEvidence['limits']> = [];
  for (const [i, [key, reading]] of f.sample.limits.entries()) {
    const [provider, account, minutes] = key.split(':');
    if (
      (provider !== 'codex' && provider !== 'claude-code') ||
      !account ||
      !minutes ||
      !/^\d+:\d+$/.test(account + ':' + minutes)
    )
      continue;
    const series: Series = all.map((row) => [
      row.at,
      row.sample.limits?.find(([id]) => key === id)?.[1]?.percent ?? null,
      null,
    ]);
    result.push({
      provider,
      account: Number(account),
      minutes: Number(minutes),
      series,
      rise: reading?.rise ?? null,
      busy: reading?.busy ?? null,
      reset: reading?.reset ?? null,
      full: f.verdict.projections?.[i] ?? null,
    });
  }
  return result.sort(
    (a, b) =>
      a.provider.localeCompare(b.provider) || a.account - b.account || a.minutes - b.minutes,
  );
}
// Only the selected notice's measured snapshots. No lookup against mutable usage data.
export function noticeEvidence(findings: Finding[], f: Finding, marks: number[]): NoticeEvidence {
  const all = findings
    .filter((row) => Number.isFinite(row.at) && row.sample.status === 'ready')
    .sort((a, b) => a.at - b.at);
  const usage: Series = all.map((row) => [
    row.at,
    row.sample.tokens ?? null,
    row.sample.busy ?? null,
  ]);
  const detail: NoticeEvidence = {
    usage,
    marks: marks.slice().sort((a, b) => a - b),
    current: comparison(f.verdict.current),
    typical: comparison(f.verdict.usual),
    leaders: leaders(f),
    limits: limits(all, f),
  };
  const code = f.sample.sessions[0];
  if (!code) return detail;
  const selected = totals(f, code);
  const check = f.session_checks?.find((c) => c.session_code === code);
  const c = check?.done_at ? numericCounts(check) : undefined;
  detail.session = {
    series: all.map((row) => [
      row.at,
      totals(row, code)?.context ?? null,
      row.verdict.usual?.contextPerStep ?? null,
    ]),
    tokens: selected?.tokens ?? null,
    steps: selected?.steps ?? null,
    p99: f.sample.p99 ?? null,
    // Same strict maxima as patterns.ts, showing each check independently of priority.
    checks: c
      ? [
          [c.largest_context_tokens, c.largest_context_tokens > 858094],
          [c.most_repeated_call_count, c.most_repeated_call_count > 39],
          [c.largest_output_bytes, c.largest_output_bytes > 397124],
          [c.errors, c.errors > 13],
          [c.helpers_started, c.helpers_started > 14],
        ]
      : undefined,
  };
  detail.earlier = usage.filter(([at], i) => at < f.at && !all[i]!.verdict.unexpected);
  return detail;
}
