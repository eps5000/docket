import { useNoProjects } from '../../app/useBootstrap';
import { NoProjectsPointer } from '../needs-you/Welcome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  ONBOARDING_CHANGES,
  ITEM_TYPES,
  WORK_LAYOUTS,
  toggleWorkFilter,
  type OnboardingChange,
  type WorkFilter,
  type WorkResponse,
} from '@docket/shared';
import { Button, Callout, SegmentedControl, Skeleton, TypeBadge } from '../../components/kit';
import { useBootstrap } from '../../app/useBootstrap';
import { apiClient } from '../../app/queryClient';
import { QueryState } from '../../app/QueryState';
import { useShell } from '../../app/ShellState';
import { fetchWork, queryKeys } from '../../lib/api';
import { paths, type WorkLayout } from '../../lib/paths';
import { EpicsRow } from './EpicsRow';
import { EpicBoard, NoEpicGroups } from './EpicLayouts';
import { ListLayout } from './ListLayout';
import { MapLayout } from './MapLayout';
import { TimelineLayout } from './TimelineLayout';
import { EpicFilters, WorkFilters } from './WorkFilters';
import { PausedBanners } from '../shared/ProjectPause';
import {
  isSettled,
  readStoredWorkFilter,
  resolveWorkFilter,
  SETTLED,
  storeWorkFilter,
  withWorkFilter,
} from './workFilterState';
import '../screens.css';

const LAYOUTS: { key: WorkLayout; label: string }[] = [
  { key: 'board', label: 'Board' },
  { key: 'list', label: 'List' },
  { key: 'map', label: 'Map' },
  { key: 'timeline', label: 'Timeline' },
];

/**
 * The Work URL state (UI_SPEC §2: filters and layout live in the URL). The
 * status filter (B43) is read by `resolveWorkFilter` (workFilterState.ts).
 */
export function readWorkParams(params: URLSearchParams) {
  const layout = params.get('layout');
  return {
    layout: ((WORK_LAYOUTS as readonly string[]).includes(layout ?? '')
      ? layout
      : 'board') as WorkLayout,
    epic: params.get('epic') || undefined,
    label: params.get('label') || undefined,
    onboarding: params.get('onboarding') || undefined,
    onboarding_change: (ONBOARDING_CHANGES as readonly string[]).includes(
      params.get('onboarding_change') ?? '',
    )
      ? (params.get('onboarding_change') as OnboardingChange)
      : undefined,
  };
}

/**
 * Work (`/work`, UI_SPEC §6.2): header with the layout control, the filter
 * whole-page scope and an epic-only Board. List, Map and Timeline retain their
 * ticket layouts until their follow-up tickets land.
 */
export function Work() {
  const queryClient = useQueryClient();
  const { scope, setScope } = useShell();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { layout, epic, label, onboarding, onboarding_change } = readWorkParams(params);
  const boot = useBootstrap();
  const onboardingScope = onboarding ? params.get('scope') : null;
  useEffect(() => {
    if (
      onboardingScope &&
      onboardingScope !== scope &&
      boot.data?.projects.some((project) => project.key === onboardingScope)
    ) {
      setScope(onboardingScope);
    }
  }, [onboardingScope, scope, boot.data, setScope]);
  // An in-page hash entry (the skip link's #main) is made by the browser, with no router state:
  // it is never an arrival, so it keeps the filter its URL says.
  const settled = isSettled(location.state) || location.hash !== '';
  const { filter, settle } = resolveWorkFilter(params, settled, () => readStoredWorkFilter(scope));
  // Settle this history entry once (B43): an old filter= link becomes the new parameters, and an
  // arrival with no filter in the URL takes the remembered one, so the URL always says what's shown.
  const settledSearch = settle ? withWorkFilter(params, filter).toString() : null;
  useEffect(() => {
    if (settledSearch === null) return;
    void navigate(
      { search: settledSearch ? `?${settledSearch}` : '', hash: location.hash },
      { replace: true, state: SETTLED },
    );
  }, [settledSearch, location.hash, navigate]);
  const epicHas = filter.has.filter((key) => key !== 'archived');
  const epicBoard = layout === 'board';
  const q = {
    level: epicBoard ? ('epics' as const) : ('tickets' as const),
    scope,
    layout,
    epic,
    label,
    onboarding,
    onboarding_change,
    filter_target: 'epics' as const,
    quick: filter.quick,
    ...(epicHas.length ? { has: epicHas.join(',') } : {}),
    // Decision 67: only these types.
    ...(filter.types?.length ? { type: filter.types.join(',') } : {}),
  };
  const first =
    layout === 'list' &&
    filter.quick === 'active' &&
    filter.has.length === 0 &&
    filter.show.length === 0 &&
    !filter.types?.length &&
    !epic &&
    !label &&
    !onboarding;
  // The first screen uses the existing small ticket response. The complete
  // response supplies the epic panel and the Done cards in the background.
  const firstQ = { ...q, filter_target: undefined, first: '1' as const };
  const firstQuery = useQuery({
    queryKey: queryKeys.work(firstQ),
    queryFn: () => apiClient['work.get']({ query: firstQ }),
    enabled: first,
    retry: false,
  });
  const qKey = JSON.stringify(q);
  const [fullFor, setFullFor] = useState<string | null>(null);
  useEffect(() => {
    if (!first || (!firstQuery.data && !firstQuery.isError)) return;
    const timer = setTimeout(() => setFullFor(qKey), firstQuery.isError ? 0 : 500);
    return () => clearTimeout(timer);
  }, [first, firstQuery.data, firstQuery.isError, qKey]);
  const fullQuery = useQuery({
    queryKey: queryKeys.work(q),
    queryFn: () => fetchWork(q, queryClient.getQueryData<WorkResponse>(queryKeys.work(q))),
    enabled: !first || fullFor === qKey,
    placeholderData: (previous) => previous,
    refetchInterval: 30_000,
    refetchOnMount: 'always',
  });
  const query =
    !first || fullQuery.data || fullQuery.isError || (firstQuery.isError && fullFor === qKey)
      ? fullQuery
      : firstQuery;
  const baseQ = { ...q, quick: 'active' as const, has: undefined, type: undefined };
  const filtered = filter.quick !== 'active' || epicHas.length > 0 || !!filter.types?.length;
  const baseQuery = useQuery({
    queryKey: queryKeys.work(baseQ),
    queryFn: () => fetchWork(baseQ, queryClient.getQueryData<WorkResponse>(queryKeys.work(baseQ))),
    enabled: filtered,
  });
  const ticketHas = filter.has.includes('archived');
  const ticketCanceled = filter.show.includes('canceled');
  const ticketQ = {
    ...q,
    has: ticketHas ? 'archived' : undefined,
    show: ticketCanceled ? 'canceled' : undefined,
  };
  const ticketQuery = useQuery({
    queryKey: queryKeys.work(ticketQ),
    queryFn: () =>
      fetchWork(ticketQ, queryClient.getQueryData<WorkResponse>(queryKeys.work(ticketQ))),
    enabled: !epicBoard && (ticketHas || ticketCanceled),
  });
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (!v || (k === 'layout' && v === 'board')) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { state: SETTLED });
  };
  /** A filter choice: into the URL (a new history entry) and remembered for this project. */
  const setFilter = (f: WorkFilter) => {
    storeWorkFilter(scope, f);
    setParams(withWorkFilter(params, f), { state: SETTLED });
  };
  const data: WorkResponse | undefined = query.data;
  const remaining =
    data?.preview && data.board_counts
      ? data.board_counts.inbox +
        data.board_counts.planning +
        data.board_counts.ready +
        data.board_counts.progress +
        data.board_counts.review -
        data.items.length
      : 0;
  const ticketData = ticketHas || ticketCanceled ? (ticketQuery.data ?? data) : data;
  const scopeEpics = baseQuery.data?.epics ?? data?.epics ?? [];
  const noProjects = useNoProjects();

  if (noProjects) {
    // First run (B32): a pointer to the Welcome page instead of empty columns.
    return (
      <div className="work">
        <h1>Work</h1>
        <NoProjectsPointer />
      </div>
    );
  }

  return (
    <div className="work">
      <div className="row headrow">
        <h1>Work</h1>
        <span className="row wrap" style={{ gap: 8 }}>
          {scope !== 'all' && (
            <Link className="btn sm" to={paths.pickEpic(scope)} data-pick-epic-link>
              Pick next epic
            </Link>
          )}
          <SegmentedControl
            label="Layout"
            options={LAYOUTS}
            value={layout}
            onChange={(l) => set({ layout: l })}
          />
        </span>
      </div>
      <PausedBanners />
      {layout !== 'timeline' && (
        <WorkFilters epic={epic} label={label} epics={scopeEpics} onChange={set} />
      )}
      {onboarding && (
        <OnboardingFilter
          session={onboarding}
          change={onboarding_change}
          onRemove={() => set({ onboarding: undefined, onboarding_change: undefined })}
        />
      )}
      {layout === 'timeline' && (epic || label) && (
        <ActiveScope
          epic={epic}
          epicTitle={data?.epics.find((e) => e.id === epic)?.title}
          label={label}
          onRemove={set}
        />
      )}
      <QueryState query={query} skeleton={<WorkSkeleton layout={layout} />}>
        {(d) => (
          <>
            {epicBoard ? (
              <div className="card pad workpanel" aria-label="Epics" data-card="epics">
                <div className="epicpanel-head">
                  <h2>Epics · {d.epics.length + (d.no_epic?.length ?? 0)}</h2>
                  <EpicFilters filter={filter} counts={d.filter_counts} onFilter={setFilter} />
                </div>
                {baseQuery.data && filtered && (
                  <p className="src work-scope-note">
                    Showing {d.epics.length} of {baseQuery.data.epics.length} epics.
                  </p>
                )}
                <NoEpicGroups groups={d.no_epic ?? []} />
                <EpicBoard epics={d.epics} />
              </div>
            ) : (
              layout !== 'timeline' &&
              (d.preview ? (
                <div className="card pad workpanel" aria-label="Epics" data-card="epics">
                  <Skeleton lines={1} delayMs={0} label="Loading epics" />
                </div>
              ) : (
                <EpicsRow
                  key={scope}
                  epics={d.epics}
                  current={epic}
                  filter={filter}
                  counts={d.filter_counts}
                  total={baseQuery.data?.filter_counts.quick.active}
                  layout={layout}
                  loose={d.loose_matched}
                  ticketTotal={d.epics.reduce(
                    (sum, card) => sum + (card.matched ?? 0),
                    d.loose_matched?.count ?? 0,
                  )}
                  onFilter={setFilter}
                />
              ))
            )}
            {label && layout !== 'timeline' && <LabelCallout label={label} />}
            {!epicBoard && layout !== 'timeline' && (
              <section className="card pad workpanel" data-tickets-panel="" aria-label="Tickets">
                <div className="ticketpanel-head">
                  <h2>
                    Tickets ·{' '}
                    {d.preview && d.board_counts
                      ? d.board_counts.inbox +
                        d.board_counts.planning +
                        d.board_counts.ready +
                        d.board_counts.progress +
                        d.board_counts.review
                      : (ticketData ?? d).items.filter(
                          (item) => item.status !== 'done' && item.status !== 'canceled',
                        ).length}{' '}
                    open
                  </h2>
                  <span className="src">
                    Every ticket in scope. The epic filters don't apply here.
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={ticketCanceled}
                    onClick={() => setFilter(toggleWorkFilter(filter, 'canceled'))}
                  >
                    Shows canceled
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={ticketHas}
                    onClick={() => setFilter(toggleWorkFilter(filter, 'archived'))}
                  >
                    Archived
                  </Button>
                  <span
                    className="row wrap"
                    style={{ gap: 12 }}
                    role="group"
                    aria-label="Item types"
                  >
                    {ITEM_TYPES.map((type) => (
                      <TypeBadge key={type} type={type} />
                    ))}
                  </span>
                </div>
                {layout === 'list' && (
                  <ListLayout items={(ticketData ?? d).items} remaining={remaining} />
                )}
                {layout === 'map' && (
                  <MapLayout
                    data={{ ...(ticketData ?? d), epics: scopeEpics }}
                    scoped={!!epic || !!label}
                  />
                )}
              </section>
            )}
            {layout === 'timeline' && (
              <TimelineLayout timeline={d.timeline} epic={epic} label={label} />
            )}
          </>
        )}
      </QueryState>
    </div>
  );
}

/**
 * The Timeline hides the filter row, so an epic or label filter it was opened
 * with shows here as a removable chip (B18; UI_SPEC §6.2.4).
 */
function ActiveScope({
  epic,
  epicTitle,
  label,
  onRemove,
}: {
  epic?: string;
  epicTitle?: string;
  label?: string;
  onRemove: (patch: Record<string, string | undefined>) => void;
}) {
  return (
    <div className="filters" role="group" aria-label="Active filters" data-active-filters>
      {epic && (
        <button
          type="button"
          className="chip c-info fchip"
          aria-label={`Remove the epic filter: ${epicTitle ?? epic}`}
          title="Show every epic"
          onClick={() => onRemove({ epic: undefined })}
        >
          <span aria-hidden="true">◆</span> {epicTitle ?? epic}
          <span aria-hidden="true" className="fchip-x">
            ×
          </span>
        </button>
      )}
      {label && (
        <button
          type="button"
          className="chip c-info fchip"
          aria-label={`Remove the label filter: #${label}`}
          title="Show every label"
          onClick={() => onRemove({ label: undefined })}
        >
          # {label}
          <span aria-hidden="true" className="fchip-x">
            ×
          </span>
        </button>
      )}
    </div>
  );
}

/**
 * The onboarding review card's links (decision 31; UI_SPEC §6.7d; B30): a
 * removable chip says why the list is short, "Onboarding by claude · created".
 */
function OnboardingFilter({
  session,
  change,
  onRemove,
}: {
  session: string;
  change?: OnboardingChange;
  onRemove: () => void;
}) {
  const sessions = useQuery({
    queryKey: queryKeys.onboarding({}),
    queryFn: () => apiClient['onboarding.list']({ query: {} }),
  });
  const s = sessions.data?.sessions.find((x) => x.id === session);
  const who = s ? (s.started_by.split(' · ')[0] ?? s.started_by) : 'an agent';
  const text = `Onboarding by ${who}${s && s.project ? ` (${s.project})` : ''} · ${change ?? 'created or enriched'}`;
  return (
    <div
      className="filters"
      role="group"
      aria-label="Active filters"
      data-onboarding-filter={session}
    >
      <button
        type="button"
        className="chip c-info fchip"
        aria-label={`Remove the onboarding filter: ${text}`}
        title="Show all work"
        onClick={onRemove}
      >
        {text}
        <span aria-hidden="true" className="fchip-x">
          ×
        </span>
      </button>
    </div>
  );
}

function WorkSkeleton({ layout }: { layout: WorkLayout }) {
  if (layout === 'board') {
    return (
      <div className="board">
        {Array.from({ length: 6 }, (_, k) => (
          <div className="col" key={k}>
            <Skeleton lines={1} tall={2} label={k === 0 ? 'Loading the board' : 'Loading'} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="card pad">
      <Skeleton lines={6} />
    </div>
  );
}

/** "Filtered by #label. Open the label page for its brief, progress by epic and bulk actions." */
function LabelCallout({ label }: { label: string }) {
  const { scope } = useShell();
  const boot = useBootstrap();
  const project =
    scope !== 'all' ? scope : boot.data?.labels.find((l) => l.name === label)?.project;
  return (
    <Callout className="mb">
      Filtered by <b>#{label}</b>.{' '}
      {project ? (
        <Link to={paths.label(project, label)}>Open the label page</Link>
      ) : (
        'Open the label page'
      )}{' '}
      for its brief, progress by epic and bulk actions.
    </Callout>
  );
}
