import type { NoticeReason } from '@docket/shared';

const metrics = [
  'steps',
  'largest_context_tokens',
  'most_repeated_call_count',
  'largest_output_bytes',
  'errors',
  'helpers_started',
] as const;
type Counts = Record<(typeof metrics)[number], number>;
type NoCounts = { [K in keyof Counts]?: never };
export type SessionCheck = {
  session_code: string;
  asked_at: string;
} & (({ done_at: null } & NoCounts) | ({ done_at: string } & (Counts | NoCounts)));

// Project the host result onto an explicit numeric allowlist, in fixed key
// order. A pending, unavailable or incomplete result supplies no metrics.
export function numericCounts(value: unknown): Counts | undefined {
  if (!value || typeof value !== 'object' || 'unavailable' in value) return;
  const result = {} as Counts;
  for (const key of metrics) {
    const count = (value as Record<string, unknown>)[key];
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return;
    result[key] = count;
  }
  return result;
}

export function patternFor(check: SessionCheck | undefined): NoticeReason {
  const counts = check?.done_at ? numericCounts(check) : undefined;
  if (!counts) return 'not_clear';
  // No cause until the measured limits are applied.
  return 'not_clear';
}
