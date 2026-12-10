import { estimateParts, type ItemDetailResponse } from '@docket/shared';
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
      </dl>
    </Section>
  );
}
