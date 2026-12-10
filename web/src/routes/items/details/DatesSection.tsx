import {
  ACTUAL_PHASES,
  estimateParts,
  type ActualCount,
  type ItemDetailResponse,
  type PhaseActual,
  type TicketActuals,
} from '@docket/shared';
import { Section } from '../../../components/kit';
import { formatDay } from '../../../lib/format';
import { HelpLink } from '../../../help/HelpLink';

/** Dates and effort (summary "Nov 4 → Nov 11" or "not set"). Agent-edited in V1; US8 fills it. */
export function DatesSection({ data }: { data: ItemDetailResponse }) {
  const { item } = data;
  const planned =
    item.planned_start && item.planned_end
      ? `${formatDay(item.planned_start)} → ${formatDay(item.planned_end)}`
      : null;
  const estimate = item.estimate ? estimateParts(item.estimate) : null;
  const estimateSource = item.estimate
    ? [
        item.estimate.set_by ? `by ${item.estimate.set_by}` : null,
        item.estimate.set_at ? formatDay(item.estimate.set_at) : null,
      ]
        .filter(Boolean)
        .join(', ')
    : '';
  const actual = data.actuals ? actualLines(data.actuals) : null;
  return (
    <Section
      sectionKey="dates"
      title="Dates and effort"
      summary={planned ?? 'not set'}
      extraHead={<HelpLink anchor="item.dates" />}
    >
      <dl className="kv">
        <dt>Planned</dt>
        <dd className={planned ? undefined : 'muted'}>
          {planned ?? 'Not set'}
          {planned && item.dates_set_by && <div className="src">set by {item.dates_set_by}</div>}
        </dd>
        <dt>Effort</dt>
        <dd className={item.effort === null ? 'muted' : undefined}>
          {item.effort === null ? 'Not estimated' : `${item.effort} pts`}
        </dd>
        {/* DKT-365: the baseline (first Ready) estimate, with any later re-estimate beside it. */}
        {estimate && (
          <>
            <dt>Estimate</dt>
            <dd>
              {estimate.hours}
              {(estimate.reestimate || estimateSource) && (
                <div className="src">
                  {estimate.reestimate
                    ? `re-estimated ${estimateSource}: ${estimate.reestimate}`
                    : `set ${estimateSource}`}
                </div>
              )}
            </dd>
          </>
        )}
        {/* DKT-367: actuals per phase from the ticket's history; so far, with the open phase running, before Done. */}
        {actual && (
          <>
            <dt>Actual</dt>
            <dd>
              {actual.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </dd>
          </>
        )}
      </dl>
    </Section>
  );
}

/** Hours as "0.7 h", "12 h" or "<0.1 h". */
function formatActualHours(hours: number): string {
  if (hours > 0 && hours < 0.05) return '<0.1 h';
  return `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10} h`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A count beside its phase: "2 rounds", "3 rounds counted to merge: …", "rounds unknown: …". */
function countText(c: ActualCount, word: string, phaseReason: string | null): string | null {
  if (c.value !== null) return `${plural(c.value, word)}${c.reason ? ` ${c.reason}` : ''}`;
  // The phase already names the same missing source.
  return c.reason && c.reason !== phaseReason ? `${word}s unknown: ${c.reason}` : null;
}

/** One phase: "build 0.7 h (on)", "review 1.2 h (running)", "land unknown (queue facts unavailable)". */
function phaseText(name: string, p: PhaseActual, extra: (string | null)[] = []): string | null {
  if (p.state === 'not_started') return null;
  const more = extra.filter((x): x is string => !!x);
  if (p.state === 'unknown' || p.state === 'skipped') {
    const why = p.reason ?? (p.state === 'unknown' ? 'no source' : 'not applicable');
    return `${name} ${p.state} (${[why, ...more].join('; ')})`;
  }
  const notes = [
    p.state === 'running' ? 'running' : null,
    p.band && p.band !== 'not_estimated' ? p.band : null,
    ...more,
    p.state === 'done' && p.reason ? p.reason : null,
  ].filter(Boolean);
  return `${name} ${formatActualHours(p.hours ?? 0)}${notes.length ? ` (${notes.join(', ')})` : ''}`;
}

const BIGGER: Record<TicketActuals['bigger_than_intended']['reasons'][number], string> = {
  over_twice_estimate: 'over twice the estimate',
  over_size_rule: 'over 1,500 changed lines',
};

/** The Actual row (UI_SPEC ticket actual row): phases, then size and cost, then waits; null before any phase starts. */
export function actualLines(a: TicketActuals): string[] | null {
  const { phases } = a;
  if (ACTUAL_PHASES.every((k) => phases[k].state === 'not_started')) return null;
  // Counts go with their phase whatever its state, each with its own reason (FR-013).
  const first = [
    phaseText('wait', phases.wait),
    phaseText('build', phases.build),
    phaseText('review', phases.review, [countText(a.review_rounds, 'round', phases.review.reason)]),
    phaseText('land', phases.land, [countText(a.dequeues, 'dequeue', phases.land.reason)]),
  ].filter((x): x is string => !!x);
  const notEstimated = phases.total.band === 'not_estimated';
  const second = [
    phaseText('release', phases.release),
    phaseText('total', phases.total, notEstimated ? ['not estimated'] : []),
    a.changed_lines.value !== null
      ? `${a.changed_lines.value.toLocaleString('en-US')} lines`
      : `lines unknown (${a.changed_lines.reason ?? 'no source'})`,
    a.cost.usd !== null ? `$${a.cost.usd.toFixed(2)}` : `cost unknown (${a.cost.reason})`,
  ].filter((x): x is string => !!x);
  const third = [
    `Parked ${formatActualHours(a.parked_hours)} · declared waits ${formatActualHours(a.declared_wait_hours)}`,
    a.bigger_than_intended.flag
      ? `Bigger than intended (${a.bigger_than_intended.reasons.map((r) => BIGGER[r]).join(', ')})`
      : null,
  ].filter((x): x is string => !!x);
  return [first.join(' · '), second.join(' · '), third.join(' · ')].filter(Boolean);
}
