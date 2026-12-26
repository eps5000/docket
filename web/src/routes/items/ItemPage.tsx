import { ItemInvestigation } from '../notices/Investigation';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router';
import type { ItemDetailResponse } from '@docket/shared';
import { Button, ErrorState, Skeleton, ViewTabs, type ViewTab } from '../../components/kit';
import { cyclesIn } from '../../components/ProgressMap';
import { apiClient } from '../../app/queryClient';
import { useBreadcrumb, useShell, type Crumb } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { ApiError, queryKeys } from '../../lib/api';
import { paths, type ItemTab } from '../../lib/paths';
import { ActivityTab } from './ActivityTab';
import { AgentBar } from './AgentBar';
import { ChecklistTab } from './ChecklistTab';
import { DependenciesTab } from './DependenciesTab';
import { DetailsTab } from './DetailsTab';
import { WorkerPanel } from './WorkerPanel';
import { EpicMapTab } from './EpicMapTab';
import { EpicPlanning } from './EpicPlanning';
import { EpicReleaseTab } from './EpicReleaseTab';
import { EpicHeader } from './EpicHeader';
import { ItemBanners } from './ItemBanners';
import { ItemHeader } from './ItemHeader';
import { claimConflict } from './activity/LeadAndRunsSection';
import { useRunnerExpiry } from '../chats/useRunnerExpiry';
import '../screens.css';

export type ItemKind = 'ticket' | 'epic';

const TICKET_TABS: readonly ItemTab[] = ['details', 'checklist', 'deps', 'activity'];
const EPIC_TABS: readonly ItemTab[] = [
  'details',
  'planning',
  'checklist',
  'map',
  'chat',
  'release',
  'activity',
];

/**
 * The view tab to show: the URL's, else the tab you last used for this item,
 * else Chat while an epic is in Planning, Map for other epics, and Details
 * for a ticket. `deps` and `map` swap.
 */
export function resolveTab(
  kind: ItemKind,
  fromUrl: string | null,
  remembered?: ItemTab,
  phase?: string,
): ItemTab {
  const wanted = (fromUrl ??
    (kind === 'epic' && phase === 'planning' ? 'chat' : remembered) ??
    (kind === 'epic' ? 'map' : 'details')) as ItemTab;
  if (kind === 'epic' && wanted === 'deps') return 'map';
  if (kind === 'ticket' && wanted === 'map') return 'deps';
  return (kind === 'epic' ? EPIC_TABS : TICKET_TABS).includes(wanted) ? wanted : 'details';
}

/** The view tabs with their counts and dots (UI_SPEC §6.3 table). */
export function itemTabs(
  kind: ItemKind,
  data?: ItemDetailResponse,
  opts: { inCycle?: boolean; unreadReplies?: number } = {},
): ViewTab<ItemTab>[] {
  const item = data?.item;
  const work = item?.checklist.work ?? [];
  const workDone = work.filter((w) => w.state === 'done').length;
  const packetReady = !!data?.open_packet;
  const epicTotal = item
    ? item.checklist.work.length + item.checklist.checks.length + item.checklist.human_review.length
    : 0;
  // The map leaves canceled tickets visible as context but excludes them from progress.
  const mapChildren = data?.children.filter((c) => c.status !== 'canceled') ?? [];
  const links = item ? item.links.blocks.length + item.links.blocked_by.length : 0;
  const runTrouble = item?.runs.find((r) => r.is_lead && ['stale', 'failed'].includes(r.run_state));
  const conflict = data ? claimConflict(data) : null;
  const tabs: ViewTab<ItemTab>[] = [
    { key: 'details', label: 'Details', hint: 'What this is: outcome, documents, dates' },
    ...(kind === 'epic'
      ? [{ key: 'planning' as const, label: 'Planning', hint: 'Planning loop and approved set' }]
      : []),
    {
      key: 'checklist',
      label: 'Checklist',
      count:
        kind === 'epic'
          ? epicTotal || undefined
          : work.length
            ? `${workDone}/${work.length}`
            : undefined,
      dot: packetReady ? { tone: 'warn', text: 'packet ready' } : undefined,
      hint: 'Work steps, agent review and human review',
    },
    kind === 'epic'
      ? {
          key: 'map',
          label: 'Map',
          count: data
            ? `${mapChildren.filter((c) => c.status === 'done').length}/${mapChildren.length}`
            : undefined,
          hint: 'Where it is: progress and dependencies across its tickets',
        }
      : {
          key: 'deps',
          label: 'Dependencies',
          count: links || undefined,
          dot: opts.inCycle ? { tone: 'bad', text: 'in a dependency cycle' } : undefined,
          hint: 'Where it sits: what it waits on and what it unblocks',
        },
    ...(kind === 'epic'
      ? [
          {
            key: 'chat' as const,
            label: 'Chat',
            dot: opts.unreadReplies
              ? {
                  tone: 'info' as const,
                  text: `${opts.unreadReplies} new ${opts.unreadReplies === 1 ? 'reply' : 'replies'}`,
                }
              : undefined,
            hint: 'Messages with this epic’s lead',
          },
        ]
      : []),
    ...(kind === 'epic'
      ? [{ key: 'release' as const, label: 'Release', hint: 'Release gates and review' }]
      : []),
    {
      key: 'activity',
      label: 'Activity',
      dot: runTrouble
        ? { tone: 'warn', text: `${runTrouble.run_state} run` }
        : conflict
          ? { tone: 'warn', text: 'claim conflict' }
          : undefined,
      hint: 'What the agents did: lead, runs and history',
    },
  ];
  return tabs;
}

/**
 * The ticket and epic page (`/items/:id`, UI_SPEC §6.3): header, the agent
 * bar (B20), banners, the view tabs, and one column of sections per tab. Tab memory lives in
 * the open-item tab (sessionStorage). US2 (T083) fills the read views.
 */
export function ItemPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { tabs, updateTab, scope, setCapture } = useShell();
  const boot = useBootstrap();
  const query = useQuery({
    queryKey: queryKeys.item(id),
    queryFn: () => apiClient['items.get']({ params: { id } }),
    refetchInterval: 30_000,
    refetchOnMount: 'always',
  });
  const data = query.data;
  const item = data?.item;
  const cachedTab = tabs.tabs.find((entry) => entry.id === id);
  const kind: ItemKind = (item?.type ?? cachedTab?.type) === 'Epic' ? 'epic' : 'ticket';
  const cachedTitle = cachedTab?.title;
  const connectionError =
    query.isError &&
    (query.error instanceof TypeError ||
      (query.error instanceof ApiError && [502, 503, 504].includes(query.error.status)));
  const chatStatus = useQuery({
    queryKey: queryKeys.chatStatus(`ch_e_${id}`),
    queryFn: () => apiClient['chats.status']({ params: { id: `ch_e_${id}` } }),
    enabled: kind === 'epic' && !!item,
  });
  useRunnerExpiry(`ch_e_${id}`, chatStatus.data?.runner?.last_seen_at);
  const unreadReplies = chatStatus.data?.unread_count ?? 0;
  // The item page carries every link of a cycle the item is in (BUILD_SPEC §5.2).
  const inCycle = kind === 'ticket' && !!data && cyclesIn(data.links).some((c) => c.includes(id));
  const remembered = tabs.tabs.find((t) => t.id === id)?.view;
  const tab =
    kind === 'epic' && params.has('problem')
      ? 'details'
      : resolveTab(kind, params.get('tab'), remembered, item?.workflow_state?.phase);
  const priorPhase = useRef<{ id: string; phase: string } | null>(null);

  // Problem links from Needs you may name another tab. On an epic the card's
  // home is Status details, so keep the URL and selected tab together.
  useEffect(() => {
    if (kind !== 'epic' || !params.has('problem') || params.get('tab') === 'details') return;
    const next = new URLSearchParams(params);
    next.set('tab', 'details');
    setParams(next, { replace: true });
  }, [kind, params, setParams]);

  // Start planning begins the planner's conversation on this same epic page.
  useEffect(() => {
    if (kind !== 'epic') return;
    const phase = item?.workflow_state?.phase;
    if (!phase) return;
    if (
      priorPhase.current?.id === id &&
      priorPhase.current.phase !== 'planning' &&
      phase === 'planning'
    ) {
      const next = new URLSearchParams(params);
      next.set('tab', 'chat');
      setParams(next, { replace: true });
    }
    priorPhase.current = { id, phase };
  }, [id, kind, item?.workflow_state?.phase, params, setParams]);

  // The open-item tab learns the type and title, and remembers the view.
  useEffect(() => {
    updateTab(id, { view: tab, ...(item ? { type: item.type, title: item.title } : {}) });
  }, [id, tab, item, updateTab]);

  const project = item ? boot.data?.projects.find((p) => p.key === item.project) : undefined;
  const scopeName =
    scope === 'all'
      ? 'All projects'
      : (boot.data?.projects.find((p) => p.key === scope)?.short_name ?? scope);
  const crumbs: Crumb[] = item
    ? [
        { kind: 'text', text: project?.short_name ?? item.project },
        item.epic && item.epic_title
          ? { kind: 'link', text: item.epic_title, to: paths.item(item.epic), epic: true }
          : { kind: 'link', text: 'Work', to: paths.work() },
        { kind: 'current', text: item.title, mono: item.id },
      ]
    : [
        { kind: 'text', text: scopeName },
        { kind: 'link', text: 'Work', to: paths.work() },
        { kind: 'current', text: id },
      ];
  useBreadcrumb({ crumbs });

  const setTab = (t: ItemTab) => {
    const next = new URLSearchParams(params);
    next.set('tab', t);
    if (kind === 'epic' && t !== 'details') next.delete('problem');
    // An open step dialog (`?step=`, B35) belongs to the Checklist tab.
    next.delete('step');
    setParams(next, { replace: true });
  };

  return (
    <div className="itempage" data-item-page={id}>
      {kind === 'epic' ? (
        <EpicHeader
          id={id}
          data={data}
          cachedTitle={cachedTitle}
          loadError={connectionError}
          loading={!query.isError}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <ItemHeader id={id} data={data} cachedTitle={cachedTitle} />
      )}
      {kind === 'ticket' && data && <AgentBar data={data} />}
      {kind === 'ticket' && data && <ItemBanners data={data} />}
      {item && <ItemInvestigation item={item} />}
      <ViewTabs
        label={kind === 'epic' ? 'Epic views' : 'Ticket views'}
        tabs={itemTabs(kind, data, { inCycle, unreadReplies })}
        active={tab}
        onChange={setTab}
        extra={
          kind === 'epic' && item ? (
            <Button
              size="sm"
              onClick={() =>
                setCapture({ epic: { id: item.id, title: item.title, project: item.project } })
              }
            >
              + New item in this epic
            </Button>
          ) : undefined
        }
      >
        {query.isError && !(kind === 'epic' && connectionError) ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : data ? (
          <TabBody tab={tab} kind={kind} data={data} />
        ) : connectionError ? null : (
          <div className="card pad">
            <Skeleton lines={4} label="Loading the item" />
          </div>
        )}
      </ViewTabs>
    </div>
  );
}

function TabBody({ tab, kind, data }: { tab: ItemTab; kind: ItemKind; data: ItemDetailResponse }) {
  switch (tab) {
    case 'details':
      // DKT-453: a ticket's worker stands above its details, as in the approved prototype.
      return kind === 'ticket' ? (
        <div className="stack1">
          <WorkerPanel data={data} />
          <DetailsTab kind={kind} data={data} />
        </div>
      ) : (
        <DetailsTab kind={kind} data={data} />
      );
    case 'planning':
      return kind === 'epic' ? <EpicPlanning data={data} /> : null;
    case 'checklist':
      return <ChecklistTab kind={kind} data={data} />;
    case 'deps':
      return <DependenciesTab data={data} />;
    case 'map':
      return <EpicMapTab data={data} />;
    case 'chat':
      return kind === 'epic' ? (
        <Suspense fallback={<Skeleton lines={4} label="Loading chat" />}>
          <LazyChatView epicId={data.item.id} epicStatus={data.item.status} />
        </Suspense>
      ) : null;
    case 'release':
      return <EpicReleaseTab data={data} />;
    case 'activity':
      return <ActivityTab kind={kind} data={data} />;
  }
}

const LazyChatView = lazy(() =>
  import('../chats/ChatView').then((module) => ({ default: module.ChatView })),
);
