import { useQuery } from '@tanstack/react-query';
import { planLimitWords } from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';

function time(date: Date) {
  return date
    .toLocaleTimeString('en-GB', {
      hour12: true,
      hour: 'numeric',
      minute: date.getMinutes() ? '2-digit' : undefined,
    })
    .toLowerCase();
}
function day(date: Date) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function PlanLimits() {
  const { data } = useQuery({
    queryKey: [...queryKeys.usage(), 'limits'],
    queryFn: () => apiClient['usage.limits']({}),
    refetchInterval: 60000,
  });
  if (!data?.limits?.length) return null;
  const limits = data.limits;
  return (
    <dl style={{ margin: '10px 0', display: 'grid', gap: 4 }}>
      {limits.map((limit) => {
        const { client, percent_used: percent } = limit;
        const words =
          percent === null
            ? planLimitWords({ client, percent })
            : planLimitWords({
                client,
                percent,
                minutes: limit.window_minutes,
                account: limits.some(
                  (other) =>
                    other.client === client &&
                    other.percent_used !== null &&
                    other.account !== limit.account,
                )
                  ? limit.account
                  : undefined,
                reset: day(new Date(limit.resets_at)) + ', ' + time(new Date(limit.resets_at)),
                read: time(new Date(limit.read_at)),
              });
        return (
          <div key={words.label} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <dt style={{ minWidth: 150, color: 'var(--ink-2)' }}>{words.label}</dt>
            <dd style={{ margin: 0 }}>
              {percent === null ? <span>{words.value}</span> : <b>{words.value}</b>}{' '}
              <span className="src">{words.detail}</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
