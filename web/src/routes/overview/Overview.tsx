import { NoticeLines, useOverviewNotices } from './NoticeLines';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import {
  NEXT_TO_START_NONE,
  needsYouCount,
  ownerNeedsYouCount,
  OVERVIEW_WINDOWS,
  type DesignReviewRow,
  type NeedsYouResponse,
  type OwnerAction,
  type OverlapRow,
  type OverviewResponse,
  type ResolutionRow,
  type ReviewMoveRow,
  type SelfReadiedRow,
  type UndeclaredHoldRow,
  type WorkspaceRow,
} from '@docket/shared';
import { Button, Card, Skeleton } from '../../components/kit';
import { WorkflowLine } from '../../components/kit/WorkflowLine';
import { QueryState } from '../../app/QueryState';
import { apiClient } from '../../app/queryClient';
import { useShell } from '../../app/ShellState';
import { NEEDS_YOU_REFRESH_MS, useNoProjects } from '../../app/useBootstrap';
import { HelpLink } from '../../help/HelpLink';
import { queryKeys } from '../../lib/api';
import { plural } from '../../lib/format';
import { paths } from '../../lib/paths';
import { useWorkspaces } from '../agents/WorkspacesCard';
import { DeferredCard } from '../needs-you/DeferredCard';
import { ForYouNow } from '../needs-you/ForYouNow';
import { QuestionsApart } from '../needs-you/QuestionEntry';
import { NotificationsCallout } from '../needs-you/NotificationsCallout';
import { OnboardingReviews } from '../needs-you/OnboardingReviews';
import { PlanningQueueCard } from '../needs-you/PlanningQueueCard';
import { ResolutionCards } from '../needs-you/ResolutionCards';
import { ReviewMoveCards } from '../needs-you/ReviewMoveCards';
import { SelfReadyCards } from '../needs-you/SelfReadyCards';
import { SharedQuestions } from '../needs-you/SharedQuestions';
import { Welcome } from '../needs-you/Welcome';
import { CompletedChart } from './CompletedChart';
import { DeliverySpeedCard } from './DeliverySpeedCard';
import { FlowChart } from './FlowChart';
import { HealthCard } from './HealthCard';
import { HeldResourceChoice } from './HeldResourceChoice';
import { NeedsYouGroups, needsYouProblemGroups } from './NeedsYouGroups';
import { OverviewStats } from './OverviewStats';
import { OwnerStepsAhead } from './OwnerStepsAhead';
import { epicHref, epicKey, epicLabel, groupOwnerActions } from './ownerEpicGroups';
import { useOverviewWindow, WINDOW_LABELS, WINDOW_WORDS } from './overviewWindow';
import { UsageCard } from './UsageCard';
import { WorkloadCard } from './WorkloadCard';
import { PauseProjectAction, PausedBanners } from '../shared/ProjectPause';
import '../screens.css';
import './overview.css';

/** The numbers go stale as runs fall silent, with no event to say so. */
const METRICS_REFRESH_MS = 60_000;

/**
 * Overview (`/`; owner decision 43; UI_SPEC §6.1): are agents making progress,
 * is anything stuck, and do I need to do anything? The four numbers, then the
 * owner's actions and Health, then the charts, then the two long lists.
 *
 * Needs you keeps its own query, the one the sidebar badge reads, so the badge
 * and the section can't disagree, and a failed metric never hides an action.
 * With no projects this is the Welcome page (UI_SPEC §6.0; B32).
 *
 * Radar insights (a later batch) get their own section between the charts and
 * the long lists; nothing renders there until they exist.
 */
export function Overview() {
  const { scope } = useShell();
  const location = useLocation();
  const [window, setWindow] = useOverviewWindow();
  const needs = useQuery({
    queryKey: queryKeys.needsYou({ scope }),
    queryFn: () => apiClient['needsYou.get']({ query: { scope } }),
    refetchInterval: NEEDS_YOU_REFRESH_MS,
  });
  const metrics = useQuery({
    queryKey: queryKeys.overview({ scope, window }),
    queryFn: () => apiClient['overview.get']({ query: { scope, window } }),
    refetchInterval: METRICS_REFRESH_MS,
    // A new window keeps the old numbers until the new ones land; a new project never does.
    placeholderData: (previous, query) =>
      (query?.queryKey[3] as { scope?: string } | undefined)?.scope === scope
        ? previous
        : undefined,
  });
  const workspaces = useWorkspaces().data?.rows ?? NO_WORKSPACES;
  const noProjects = useNoProjects();
  const usage = useOverviewNotices(scope, !noProjects);

  // `#needs-you` and `#problems`: the target renders after its data, so scroll once it's there.
  const loaded = needs.data !== undefined;
  useEffect(() => {
    if (!loaded || !location.hash) return;
    const target = document.getElementById(location.hash.slice(1));
    if (!target) return;
    target.scrollIntoView?.({ block: 'start' });
    target.focus?.({ preventScroll: true });
  }, [loaded, location.hash, location.key]);

  if (noProjects) return <Welcome />;
  const count = needs.data ? ownerNeedsYouCount(needs.data) : 0;
  return (
    <div className="overview">
      <div className="ov-head">
        <div className="withhelp wh-h1">
          <h1 id="overview-heading" tabIndex={-1}>
            Overview
          </h1>
          <HelpLink anchor="needs-you.page" />
          {/* Only actions the owner owes drive the badge and tab title. */}
          {count > 0 && (
            <span className="src" data-needs-you-count={count}>
              {plural(count, 'thing')} to act on
            </span>
          )}
        </div>
        <div className="ov-head-actions">
          <PauseProjectAction />
          <Link to={paths.brief()} data-brief-link>
            Daily brief
          </Link>
          <Link to={paths.deliveryReport()}>Delivery report</Link>
          <div className="seg" role="group" aria-label="Time window" data-overview-window={window}>
            {OVERVIEW_WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={w === window}
                title={`The last ${WINDOW_WORDS[w]}`}
                onClick={() => setWindow(w)}
              >
                {WINDOW_LABELS[w]}
              </button>
            ))}
          </div>
        </div>
      </div>
      <PausedBanners />
      <NotificationsCallout />
      {/* The numbers name the window they were counted over, even while a new one loads. */}
      <OverviewStats
        metrics={metrics.data}
        needs={needs.data}
        window={metrics.data?.window ?? window}
      />
      <NoticeLines key={scope} scope={scope} notices={usage.notices} />
      <OwnerStepsAhead batch={metrics.data?.owner_steps_ahead} />
      {needs.data?.next_to_start !== undefined && (
        <NextToStartRow next={needs.data.next_to_start} />
      )}
      {metrics.isError && !metrics.data && (
        <p className="src ov-metrics-error" role="status">
          Couldn’t load the numbers.{' '}
          <Button size="sm" onClick={() => void metrics.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {needs.isError && needs.data && (
        <p className="src ov-metrics-error" role="alert">
          Couldn’t refresh Needs you. Showing the last loaded counts.{' '}
          <Button
            size="sm"
            onClick={() => {
              void needs.refetch().then((result) => {
                // Only a successful, user-triggered retry moves focus. The
                // heading survives when this alert and its button unmount.
                if (result.isSuccess)
                  document.getElementById('needs-you-title')?.focus({ preventScroll: true });
              });
            }}
          >
            Try again
          </Button>
        </p>
      )}
      {needs.data ? (
        <div className="ov-main">
          <NeedsYouSection data={needs.data} workspaces={workspaces} />
          <HealthCard
            usage={usage}
            data={needs.data}
            lastBackupAt={metrics.data?.last_backup_at}
            metricsLoaded={metrics.data !== undefined}
            workspaces={workspaces}
          />
        </div>
      ) : (
        <QueryState query={needs} skeleton={<OwnerSkeleton />}>
          {(data) => <NeedsYouSection data={data} workspaces={workspaces} />}
        </QueryState>
      )}
      {metrics.isPending && <Skeleton lines={4} label="Loading overview metrics" />}
      {metrics.data && <OverviewCharts metrics={metrics.data} />}
      <div className="ov-delivery-row">
        <UsageCard scope={scope} window={metrics.data?.window ?? window} />
        <DeliverySpeedCard scope={scope} />
      </div>
      {/* Radar insights go here (design: "Later: Radar insights"). */}
      {needs.data && !needs.data.owner_actions && (
        <div className="dash-row two">
          <PlanningQueueCard items={needs.data.planning_queue} />
          <DeferredCard rows={needs.data.deferred} />
        </div>
      )}
    </div>
  );
}

/**
 * DKT-301 (UI_SPEC §6.1): the roadmap's one advisory suggestion. A quiet line, not a
 * card: it is not an owner action, so it has no count, badge or red styling, and it
 * says "none" outright when no committed epic needs a producer. Nothing is dispatched.
 */
function NextToStartRow({ next }: { next: NeedsYouResponse['next_to_start'] }) {
  return (
    <p className="src ov-advice" data-roadmap-advice={next ? 'suggestion' : 'none'}>
      <span className="ov-advice-label">Next to start</span>
      {next ? (
        <>
          <Link to={paths.item(next.id)}>{next.id}</Link>
          {` · rank ${next.rank} · ${next.reason}`}
        </>
      ) : (
        <>None. {NEXT_TO_START_NONE}</>
      )}
    </p>
  );
}

function OverviewCharts({ metrics }: { metrics: OverviewResponse }) {
  return (
    <div className="ov-charts">
      <CompletedChart completed={metrics.completed} />
      <FlowChart flow={metrics.flow} />
      <WorkloadCard workload={metrics.workload} />
    </div>
  );
}

/**
 * Every row stays reachable; the heading is the full count, while the badge
 * counts only actions the owner owes.
 */
function NeedsYouSection({
  data,
  workspaces,
}: {
  data: NeedsYouResponse;
  workspaces: readonly WorkspaceRow[];
}) {
  return data.owner_actions ? (
    <RoutedNeedsYouSection data={data} />
  ) : (
    <LegacyNeedsYouSection data={data} workspaces={workspaces} />
  );
}

function RoutedNeedsYouSection({ data }: { data: NeedsYouResponse }) {
  const { scope, setScope } = useShell();
  const actions = data.owner_actions ?? [];
  const handled = data.handled_by_others ?? [];
  const sources = new Set(actions.flatMap((a) => a.sources));
  const forYouRows = data.for_you_now.filter(
    (r) =>
      sources.has(r.kind === 'packet' ? r.packet_id : r.question_id) ||
      (r.kind === 'question' && (r.older ?? !r.run_id)),
  );
  const projectOf = (a: (typeof actions)[number]) =>
    a.item_id?.split('-')[0] ??
    (a.epic && 'project' in a.epic ? a.epic.project : a.epic?.id.split('-')[0]) ??
    a.target.match(/^\/projects\/([^/]+)/)?.[1] ??
    null;
  const otherCount = scope === 'all' ? 0 : actions.filter((a) => projectOf(a) !== scope).length;
  // DKT-659: an entry of several questions counts each one, as the sidebar does.
  const counted = (items: readonly OwnerAction[]) =>
    items.reduce((sum, action) => sum + (action.count ?? 1), 0);
  const total = ownerNeedsYouCount(data);
  const actionList = (items: readonly OwnerAction[]) =>
    items.length > 0 && (
      <ul>
        {items.map((a) => (
          <li key={a.id}>
            {a.workflow_state ? (
              <WorkflowLine
                state={a.workflow_state}
                ownerAction={{ text: a.action_text, target: a.target }}
              />
            ) : (
              <Link to={a.target}>{a.action_text}</Link>
            )}
            {!a.workflow_state && <p className="src">{a.reason}</p>}
            {a.resource_decision && <HeldResourceChoice action={a} />}
          </li>
        ))}
      </ul>
    );
  return (
    <section id="needs-you" className="needs-you" tabIndex={-1} aria-labelledby="needs-you-title">
      <h2 id="needs-you-title" className="ov-h2" tabIndex={-1}>
        Needs you{total ? ` · ${total}` : ''}
      </h2>
      {otherCount > 0 && (
        <p className="src">
          <Link to={paths.needsYou()} onClick={() => setScope('all')}>
            {otherCount} owner {otherCount === 1 ? 'item' : 'items'} in other projects · Show all
          </Link>
        </p>
      )}
      {actions.length === 0 ? (
        <Card padded data-card="nothing-needs-you">
          <p className="ov-nothing">
            <span aria-hidden="true">✓ </span>Nothing needs you
          </p>
        </Card>
      ) : (
        <div className="stack" data-owner-actions={actions.length}>
          {groupOwnerActions(actions).map((group) => {
            const sources = new Set(group.actions.flatMap((action) => action.sources));
            const rows = forYouRows.filter((row) =>
              sources.has(row.kind === 'packet' ? row.packet_id : row.question_id),
            );
            return (
              <section
                key={epicLabel(group.epic)}
                className="card pad stack ny-epic-group"
                data-needs-epic-group=""
                data-epic-key={epicKey(group.epic)}
                data-count={counted(group.actions)}
                aria-label={`${epicLabel(group.epic)} · ${counted(group.actions)} asks`}
              >
                <h3>
                  <Link to={epicHref(group.epic)}>{epicLabel(group.epic)}</Link> ·{' '}
                  {counted(group.actions)}
                </h3>
                {rows.length > 0 && <ForYouNow rows={rows} entries={data.question_groups} />}
                {actionList(group.actions)}
              </section>
            );
          })}
        </div>
      )}
      {forYouRows.some(
        (row) =>
          !actions.some((action) =>
            action.sources.includes(row.kind === 'packet' ? row.packet_id : row.question_id),
          ),
      ) && (
        <ForYouNow
          rows={forYouRows.filter(
            (row) =>
              !actions.some((action) =>
                action.sources.includes(row.kind === 'packet' ? row.packet_id : row.question_id),
              ),
          )}
          entries={data.question_groups}
        />
      )}
      <QuestionsApart groups={data.question_groups ?? []} />
      <OnboardingReviews
        sessions={(data.onboarding_reviews ?? []).filter((r) => sources.has(r.id))}
      />
      <SharedQuestions
        overlaps={NO_OVERLAPS}
        holds={NO_HOLDS}
        designReviews={(data.design_reviews ?? []).filter((r) => sources.has(r.id))}
      />
      <ReviewMoveCards moves={(data.review_moves ?? []).filter((r) => sources.has(r.id))} />
      <ResolutionCards resolutions={(data.resolutions ?? []).filter((r) => sources.has(r.id))} />
      <section className="card pad" id="handled-by-others" aria-label="Handled by others">
        <h3>Handled by others · {handled.length}</h3>
        <p className="src">These findings have an assigned next step.</p>
        <details>
          <summary>Show assigned work</summary>
          <ul>
            {handled.map((row) => (
              <li key={row.id}>
                <Link to={row.target}>{row.item_id ?? row.kind}</Link>: {row.reason} ·{' '}
                {row.resolver} — {row.next_step}
                <WorkflowLine state={row.workflow_state} />
                {row.escalated ? ' · Coordinator follow-up due' : ''}
              </li>
            ))}
          </ul>
        </details>
      </section>
    </section>
  );
}

function LegacyNeedsYouSection({
  data,
  workspaces,
}: {
  data: NeedsYouResponse;
  workspaces: readonly WorkspaceRow[];
}) {
  const count = needsYouCount(data);
  const owner = ownerNeedsYouCount(data);
  const groups = needsYouProblemGroups(data);
  const reached = groups.reached.length;
  const held = groups.heldCount;
  const summary = `${count} total, ${owner} yours, ${reached > 0 ? `${plural(reached, 'agent-owned problem')} reached you, ` : ''}${plural(held, 'coordinator hold')}.`;
  const prior = useRef<{ total: number; owner: number; reached: number; held: number } | null>(
    null,
  );
  const [announcement, setAnnouncement] = useState('');
  const [change, setChange] = useState('');
  useEffect(() => {
    const before = prior.current;
    if (!before) setAnnouncement(`Needs you: ${summary}`);
    else if (
      before.total !== count ||
      before.owner !== owner ||
      before.reached !== reached ||
      before.held !== held
    ) {
      const difference = count - before.total;
      const ownerDifference = owner - before.owner;
      const reachedDifference = reached - before.reached;
      const heldDifference = held - before.held;
      const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
      const reachedChange =
        before.reached > 0 || reached > 0
          ? `agent-owned problems reaching you ${signed(reachedDifference)}, `
          : '';
      setChange(
        `Since last update: ${signed(ownerDifference)} yours, ${reachedChange}${signed(heldDifference)} ${Math.abs(heldDifference) === 1 ? 'coordinator hold' : 'coordinator holds'}; ${signed(difference)} total.`,
      );
      setAnnouncement(
        `Needs you changed: ${summary} ${difference === 0 ? 'The breakdown changed.' : difference > 0 ? `${difference} more overall.` : `${-difference} fewer overall.`}`,
      );
    }
    prior.current = { total: count, owner, reached, held };
  }, [count, owner, reached, held, summary]);
  return (
    <section id="needs-you" className="needs-you" tabIndex={-1} aria-labelledby="needs-you-title">
      <h2 id="needs-you-title" className="ov-h2" tabIndex={-1}>
        Needs you{count > 0 ? ` · ${count}` : ''}
      </h2>
      <p className="sr" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {change && <p className="src ny-change">{change}</p>}
      {count === 0 ? (
        <Card padded data-card="nothing-needs-you">
          <p className="ov-nothing">
            <span aria-hidden="true">✓ </span>Nothing needs you
          </p>
        </Card>
      ) : (
        <>
          {owner === 0 && (
            <p className="ov-nothing">
              {reached > 0
                ? `Nothing for you to decide; agent-owned problems that reached you${held > 0 ? ' and coordinator holds' : ''} are listed below.`
                : 'Nothing for you to decide; coordinator holds are listed below.'}
            </p>
          )}
          {data.for_you_now.length > 0 && <ForYouNow rows={data.for_you_now} />}
          <OnboardingReviews sessions={data.onboarding_reviews ?? []} />
          <SharedQuestions
            overlaps={data.overlaps ?? NO_OVERLAPS}
            holds={data.undeclared_holds ?? NO_HOLDS}
            designReviews={data.design_reviews ?? NO_DESIGN_REVIEWS}
          />
          <ResolutionCards resolutions={data.resolutions ?? NO_RESOLUTIONS} />
          <ReviewMoveCards moves={data.review_moves ?? NO_REVIEW_MOVES} />
          <SelfReadyCards rows={data.self_readied ?? NO_SELF_READIED} />
          <NeedsYouGroups data={data} workspaces={workspaces} />
        </>
      )}
    </section>
  );
}

const NO_WORKSPACES: readonly WorkspaceRow[] = [];
const NO_SELF_READIED: readonly SelfReadiedRow[] = [];
const NO_OVERLAPS: readonly OverlapRow[] = [];
const NO_HOLDS: readonly UndeclaredHoldRow[] = [];
const NO_DESIGN_REVIEWS: readonly DesignReviewRow[] = [];
const NO_RESOLUTIONS: readonly ResolutionRow[] = [];
const NO_REVIEW_MOVES: readonly ReviewMoveRow[] = [];

function OwnerSkeleton() {
  return (
    <div className="ov-main">
      <div className="card pad">
        <Skeleton lines={3} tall={1} label="Loading what needs you" />
      </div>
      <div className="card pad">
        <Skeleton lines={4} label="Loading health" />
      </div>
    </div>
  );
}
