import { useAgentsNow, useNoProjects } from '../../app/useBootstrap';
import { NoProjectsPointer } from '../needs-you/Welcome';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { QueryState } from '../../app/QueryState';
import { useShell } from '../../app/ShellState';
import { queryKeys } from '../../lib/api';
import { plural } from '../../lib/format';
import { paths } from '../../lib/paths';
import '../screens.css';
import { ActiveRunsSection, RecentRunsSection, stateFilter } from './RunsCard';
import { WorkersSection, workersQuery } from './WorkersSection';
import { WorkspacesCard } from './WorkspacesCard';

/**
 * Agents (`/agents`, UI_SPEC §6.6), four sections:
 * - **Workers:** the workers Docket runs (DKT-452);
 * - **Active now:** needs input, failed, stale, parked, live, reported.
 *   `?state=parked` shows one state;
 * - **Workspaces:** every recorded worktree, "n at risk" in its header
 *   (`/agents#workspaces`);
 * - **Recent:** finished and interrupted runs from the last 24 h, collapsed
 *   by default.
 *
 * Subagent log entries aren't listed; they show on their item's Checklist.
 *
 * These are **runs**: a ticket with a lead and two child runs is three rows. The
 * line under the h1 gives the ticket counts the sidebar and Overview show (decision 43).
 */
/** The number in the sidebar, and why the lists below can hold more rows than that. */
function StoriesLine() {
  const now = useAgentsNow();
  if (!now) return null;
  return (
    <p className="src agents-stories" data-agents-stories>
      <Link to={paths.overviewList('agents_working')}>
        {plural(now.working, 'ticket')} being worked
      </Link>
      {' · '}
      <Link to={paths.overviewList('agents_waiting')}>{now.waiting} parked/waiting</Link>. The lists
      below show individual runs, so one ticket can have several.
    </p>
  );
}

/** What the owner does to move the page; after one, the hash no longer scrolls it. */
const OWNER_SCROLLS = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

export function Agents() {
  const { scope } = useShell();
  const [params] = useSearchParams();
  const only = stateFilter(params.get('state'));
  const { hash, key } = useLocation();
  const query = useQuery({
    queryKey: queryKeys.agents({ scope }),
    queryFn: () => apiClient['agents.list']({ query: { scope } }),
    refetchInterval: 30_000,
    refetchOnMount: 'always',
  });
  const workers = useQuery(workersQuery(scope));

  // Overview's at-risk worktrees line links to `/agents#workspaces` (DKT-790). Agents
  // mounts before its lists arrive, so scroll once the lists above Workspaces have
  // rendered: once per navigation, and not at all if the owner scrolled first.
  const scrolled = useRef<string | null>(null);
  const settled = !query.isPending && !workers.isPending;
  useEffect(() => {
    if (hash !== '#workspaces' || scrolled.current === key) return;
    const ownerMoved = () => {
      scrolled.current = key;
    };
    for (const e of OWNER_SCROLLS) window.addEventListener(e, ownerMoved, { passive: true });
    return () => {
      for (const e of OWNER_SCROLLS) window.removeEventListener(e, ownerMoved);
    };
  }, [hash, key]);
  useEffect(() => {
    if (!settled || hash !== '#workspaces' || scrolled.current === key) return;
    scrolled.current = key;
    document.getElementById('workspaces')?.scrollIntoView?.();
  }, [settled, hash, key]);
  const noProjects = useNoProjects();

  if (noProjects) {
    // First run (B32): a pointer to the Welcome page instead of empty run lists.
    return (
      <div className="agents stack">
        <h1>Agents</h1>
        <NoProjectsPointer />
      </div>
    );
  }

  return (
    <div className="agents stack">
      <h1>Agents</h1>
      <Link to={paths.resourceRegister()}>Resource register</Link>
      <StoriesLine />
      <WorkersSection />
      <QueryState
        query={query}
        skeleton={
          <div className="card pad" data-card="runs">
            <Skeleton lines={5} label="Loading runs" />
          </div>
        }
      >
        {(d) => <ActiveRunsSection rows={d.rows} only={only} />}
      </QueryState>
      <WorkspacesCard />
      {query.data && <RecentRunsSection rows={query.data.rows} />}
    </div>
  );
}
