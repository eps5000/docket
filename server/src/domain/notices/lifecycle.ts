import { isDeepStrictEqual } from 'node:util';
import { OWNER_ZONE, rule, type Sample } from './rule.js';

export type Notice = {
  opened: number;
  last: number;
  closed: number | null;
  asks: number[];
  lastTold: number | null;
  sessions: string[];
  limits: string[];
  unexpected: boolean;
  foundLater: boolean;
  normalSince: number | null;
};
export type State = { latest?: Notice; history?: Notice[]; through?: number };
const localDay = new Intl.DateTimeFormat('en-US', { timeZone: OWNER_ZONE });
type Step = { at: number; sample: Sample };

// One finalized observation per UTC boundary. Repeated delivery is
// idempotent. Conflicting observations have no authoritative ordering.
function chronological(steps: readonly Step[], through: number, asOf: number): Step[] {
  const eligible = new Map<number, Sample>();
  for (const { at, sample } of steps) {
    if (at > asOf || at % rule.quarter !== 0 || at <= through) continue;
    const prior = eligible.get(at);
    eligible.set(
      at,
      prior && !isDeepStrictEqual(prior, sample) ? { status: 'unavailable' } : sample,
    );
  }
  return Array.from(eligible, ([at, sample]) => ({ at, sample })).sort((a, b) => a.at - b.at);
}

// Reduce a completed pass, keeping earlier closed notices for history. Only
// the latest can re-open. Replayed and unfinished quarters cannot ask.
export function advance(state: State, steps: readonly Step[], asOf: number): State {
  const next = structuredClone(state);
  const history = (next.history ??= []);
  let current = next.latest;
  // Hold asks until we know whether catch-up discovered a finished spell.
  const pending: { at: number; tokens: number; high: boolean; changed: boolean }[] = [];
  function settle(notice: Notice) {
    if (!pending.length) return;
    if (notice.closed !== null && asOf - notice.closed > rule.span) {
      if (!notice.asks.length) notice.foundLater = true;
    } else {
      for (const { at, tokens, high, changed } of pending) {
        const grew =
          high &&
          notice.lastTold !== null &&
          notice.lastTold > 0 &&
          tokens >= rule.high * notice.lastTold;
        if (!changed && !grew) continue;
        const today = localDay.format(at);
        const count = [...history, notice]
          .flatMap((n) => n.asks)
          .filter((t) => localDay.format(t) === today).length;
        if (count < rule.daily) {
          notice.asks.push(at);
          notice.lastTold = tokens;
        }
      }
    }
    pending.length = 0;
  }
  for (const { at, sample } of chronological(steps, state.through ?? -Infinity, asOf)) {
    if (current && at !== (next.through ?? at) + rule.quarter) current.normalSince = null;
    next.through = at;
    if (sample.status !== 'ready') {
      if (current) current.normalSince = null;
      continue;
    }
    const { tokens, busy, sessions, limits } = sample;
    const fast = Array.from(limits)
      .filter(([, v]) => v && v.rise > rule.high * v.busy)
      .map(([key]) => key);
    const high = tokens > rule.high * busy;
    const active = high || sessions.length > 0 || fast.length > 0;
    if (!active) {
      if (!current || current.closed !== null) continue;
      const elevated =
        tokens >= rule.normal * busy ||
        Array.from(limits.values()).some((v) => v && v.rise > 0 && v.rise >= rule.normal * v.busy);
      const unknown = current.limits.some((key) => limits.get(key) == null);
      if (elevated) current.last = at;
      if (elevated || unknown) current.normalSince = null;
      else {
        current.normalSince ??= at - rule.quarter;
        if (at - current.normalSince >= rule.span) current.closed = at;
      }
      continue;
    }
    // Settle the ended spell while its close time is still known, even
    // when the same notice will be re-used for the next spell.
    if (current && current.closed !== null) settle(current);
    if (!current || (current.closed !== null && at - current.last > rule.join)) {
      if (current) {
        history.push(current);
      }
      current = {
        opened: at,
        last: at,
        closed: null,
        asks: [],
        lastTold: null,
        sessions: [],
        limits: [],
        unexpected: false,
        foundLater: false,
        normalSince: null,
      };
      next.latest = current;
    }
    const notice = current;
    const newSession = sessions.some((id) => !notice.sessions.includes(id));
    const unexpected = !!sample.unexpected || sessions.length > 0;
    pending.push({
      at,
      tokens,
      high,
      changed:
        notice.opened === at ||
        newSession ||
        (unexpected && !notice.unexpected) ||
        notice.foundLater,
    });
    notice.last = at;
    notice.normalSince = null;
    notice.closed = null;
    notice.foundLater = false;
    notice.unexpected ||= unexpected;
    notice.sessions = [...new Set([...notice.sessions, ...sessions])];
    // Equivalent Maps can iterate differently. Canonicalize the entire union for storage.
    notice.limits = [...new Set([...notice.limits, ...fast])].sort();
  }
  if (current) settle(current);
  return next;
}
