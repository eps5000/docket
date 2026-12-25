import { useQuery } from '@tanstack/react-query';
import type { OverviewWindow } from '@docket/shared';
import { Card, CardHeader } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { HelpLink } from '../../help/HelpLink';
import { queryKeys } from '../../lib/api';
import { PlanLimits } from '../usage/PlanLimits';
import { UsageBreakdown } from '../usage/UsageParts';
import { WINDOW_WORDS } from './overviewWindow';

const REFRESH_MS = 60_000;

/** Token shares and plan limits for the selected window. */
export function UsageCard({ scope, window }: { scope: string; window: OverviewWindow }) {
  const query = { scope, window };
  const { data } = useQuery({
    queryKey: queryKeys.usage(query),
    queryFn: () => apiClient['usage.get']({ query }),
    refetchInterval: REFRESH_MS,
  });
  if (data?.enabled !== true) return null;
  return (
    <Card data-card="token-use" className="ov-usage">
      <CardHeader
        title={`Token use · last ${WINDOW_WORDS[window]}`}
        extra={<HelpLink anchor="overview.token-use" />}
      />
      <div className="usage-body">
        <UsageBreakdown data={data} />
        <PlanLimits />
      </div>
    </Card>
  );
}
