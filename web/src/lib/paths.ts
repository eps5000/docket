/**
 * Client routes (UI_SPEC §2 "Routes"). Every link builds its URL here, so
 * the route table in app/router.tsx and the links can't drift.
 */
import type { OverviewMetric, OverviewWindow, WORK_LAYOUTS, WorkQuick } from '@docket/shared';

export type WorkLayout = (typeof WORK_LAYOUTS)[number];
export type ItemTab =
  'details' | 'planning' | 'checklist' | 'deps' | 'map' | 'chat' | 'release' | 'activity';
export const ITEM_TABS: readonly ItemTab[] = [
  'details',
  'planning',
  'checklist',
  'deps',
  'map',
  'chat',
  'release',
  'activity',
];

function withQuery(path: string, query: Record<string, string | number | undefined | null>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

export const paths = {
  /** Overview (decision 43), which holds the Needs you section. */
  overview: () => '/',
  /**
   * DKT-302: the one global roadmap order (UI_SPEC §6.1f). `project` (a key, or
   * `all`) switches the shell scope first and then drops out of the URL, as on
   * Agent files: the filter is the scope, and ranks stay global under it.
   */
  roadmap: (q: { project?: string } = {}) => withQuery('/roadmap', q),
  notices: (notice?: string) => withQuery('/notices', { notice }),
  deliveryReport: () => '/reports/delivery',
  needsYou: () => '/',
  /** The list behind an Overview number that no Work filter can show. */
  overviewList: (metric: OverviewMetric, window?: OverviewWindow) =>
    withQuery(`/overview/${metric}`, { window }),
  /** The daily brief (decision 48); without `day`, today in the configured timezone. */
  brief: (day?: string) => withQuery('/brief', { day }),
  work: (
    q: {
      layout?: WorkLayout;
      epic?: string;
      label?: string;
      /** B43: the quick filter (Active when omitted); decisions 48 and 57 add Startable, Waiting and Queued. */
      quick?: WorkQuick;
      /** B43: ticked checks, comma-separated (`for_you,live_run`). */
      has?: string;
      /** B43: `done`, `canceled` or both, comma-separated. */
      show?: string;
      /** The onboarding review card's links (decision 31; B30): one session's items. */
      onboarding?: string;
      onboarding_change?: 'created' | 'enriched';
      /** Decision 48: the Map's goal, whose critical path it highlights. */
      goal?: string;
    } = {},
  ) => withQuery('/work', q),
  /**
   * `step` (B35) opens that work step's dialog on the Checklist tab;
   * `problem` (decision 37) focuses that problem's banner.
   */
  item: (id: string, tab?: ItemTab, step?: string, problem?: string) =>
    withQuery(`/items/${encodeURIComponent(id)}`, { tab, step, problem }),
  /** A verified decision source opens its owner chat, with the source message selected. */
  chatMessage: (source: { project: string; item_id: string | null; message_id: string }) =>
    source.item_id
      ? withQuery(`/items/${encodeURIComponent(source.item_id)}`, {
          tab: 'chat',
          message: source.message_id,
        })
      : withQuery(`/projects/${encodeURIComponent(source.project)}/decisions`, {
          advisor: 'open',
          message: source.message_id,
        }),
  /** Formatted planning document in a separate tab, pinned to one version. */
  planningDocument: (versionId: string, name: string) =>
    withQuery(`/documents/${encodeURIComponent(versionId)}/view`, { name }),
  noEpic: (project: string) => `/projects/${encodeURIComponent(project)}/no-epic`,
  /** Decision 48: ticket chains live on their epic's Map, or the project's No epic page. */
  criticalPath: (id: string, epic: string | null, project?: string) => {
    if (epic) return withQuery(`/items/${encodeURIComponent(epic)}`, { tab: 'map', goal: id });
    if (!project) throw new Error('A loose ticket critical path needs its project');
    return withQuery(`/projects/${encodeURIComponent(project)}/no-epic`, { goal: id });
  },
  /** Decision 54: which open epic to hand to a new agent. */
  pickEpic: (project: string) => `/projects/${encodeURIComponent(project)}/next-epic`,
  review: (id: string, round?: number) => withQuery(`/review/${encodeURIComponent(id)}`, { round }),
  label: (project: string, name: string) =>
    `/labels/${encodeURIComponent(project)}/${encodeURIComponent(name)}`,
  /** `/agents?state=parked` (Active now, one state) or `/agents#workspaces` (B20). */
  agents: (q: { state?: string; section?: 'workspaces' } = {}) =>
    `${withQuery('/agents', { state: q.state })}${q.section ? `#${q.section}` : ''}`,
  resourceRegister: () => '/resources',
  settings: (tab?: 'workers' | 'chats') => (tab ? `/settings#${tab}` : '/settings'),
  /**
   * A project's Decisions page (owner decision 38; UI_SPEC §6.3.7): `filter=review`
   * shows only agents' unconfirmed records; `decision` scrolls to one and focuses it.
   */
  projectDecisions: (project: string, q: { filter?: 'review'; decision?: string } = {}) =>
    withQuery(`/projects/${encodeURIComponent(project)}/decisions`, q),
  /** Settings → Projects → <project> → Shared parts: the registry and the radar (decision 36). */
  sharedParts: (project: string) =>
    `/settings/projects/${encodeURIComponent(project)}/shared-parts`,
  /**
   * Agent files (UI_SPEC §6.7b) follows the project switcher. `project` (a
   * key, or `all`) switches the scope first, so a link can open one
   * project's view of a file; `file` opens that file.
   */
  agentFiles: (q: { project?: string; file?: string } = {}) => withQuery('/agent-files', q),
  /** `/help` (`?q=` searches) or one article, `/help/run-states` (UI_SPEC §6.7c). */
  help: (slug?: string, q?: string) =>
    slug ? `/help/${encodeURIComponent(slug)}` : withQuery('/help', { q }),
  unlock: (next?: string) =>
    withQuery('/unlock', { next: next && next !== '/' ? next : undefined }),
  devKit: () => '/dev/kit',
};
