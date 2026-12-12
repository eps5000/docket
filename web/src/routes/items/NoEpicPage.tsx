import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { Button, Card, ErrorState, Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { QueryState } from '../../app/QueryState';
import { useBreadcrumb } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { ChainSummary } from '../shared/GoalMap';
import { EpicRollup } from './EpicRollup';
import '../screens.css';

function NoEpicGoalSummary({ goal }: { goal: string }) {
  const [params, setParams] = useSearchParams();
  const query = useQuery({
    queryKey: queryKeys.criticalPath(goal),
    queryFn: () => apiClient['items.criticalPath']({ params: { id: goal } }),
  });
  const clear = () => {
    const next = new URLSearchParams(params);
    next.delete('goal');
    setParams(next, { replace: true });
  };
  return (
    <section className="card pad" data-critical-path="" aria-label={`Blocker chain for ${goal}`}>
      <div className="cp-head">
        <h2>What’s holding up {goal}</h2>
        <Button size="sm" onClick={clear}>
          Clear goal
        </Button>
      </div>
      <QueryState query={query} skeleton={<Skeleton lines={2} label="Finding the chain" />}>
        {(data) => <ChainSummary data={data} />}
      </QueryState>
    </section>
  );
}

/** The computed home for a project's loose open tickets. */
export function NoEpicPage() {
  const { key = '' } = useParams();
  const [params] = useSearchParams();
  const goal = params.get('goal');
  const boot = useBootstrap();
  const project = boot.data?.projects.find((p) => p.key === key);
  useBreadcrumb({
    crumbs: [
      { kind: 'text', text: project?.short_name ?? key },
      { kind: 'link', text: 'Work', to: paths.work() },
      { kind: 'current', text: 'No epic' },
    ],
  });
  const query = useQuery({
    queryKey: ['no-epic', key],
    queryFn: () => apiClient['projects.noEpic']({ params: { key } }),
    enabled: !!key,
    refetchInterval: 30_000,
  });
  return (
    <div className="itempage" data-no-epic={key}>
      <div className="tk-head">
        <h1>No epic</h1>
        <p className="src">{project?.name ?? key} · open tickets without an epic</p>
      </div>
      {goal && <NoEpicGoalSummary goal={goal} />}
      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !query.data ? (
        <Card padded>
          <Skeleton lines={3} label="Loading No epic" />
        </Card>
      ) : query.data.rollup.rows.length ? (
        <EpicRollup rollup={query.data.rollup} />
      ) : (
        <Card padded>
          <p>No open ticket asks here.</p>
        </Card>
      )}
      <Link to={paths.work()}>Back to Work</Link>
    </div>
  );
}
