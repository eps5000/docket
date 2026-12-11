import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { Card, ErrorState, Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useBreadcrumb } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { paths } from '../../lib/paths';
import { EpicRollup } from './EpicRollup';
import '../screens.css';

/** The computed home for a project's loose open tickets. */
export function NoEpicPage() {
  const { key = '' } = useParams();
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
