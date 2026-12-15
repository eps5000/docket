import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { CommandPalette, StatusChip, isNotBuilt, type PaletteGroup } from '../components/kit';
import { searchArticles } from '../help/articles';
import { queryKeys } from '../lib/api';
import { paths } from '../lib/paths';
import { apiClient } from './queryClient';
import { useShell } from './ShellState';

/** The "Go to" views (UI_SPEC §6.9). */
export const GO_TO_VIEWS = [
  { key: 'overview', label: 'Overview', path: paths.overview() },
  { key: 'needs-you', label: 'Needs you', path: '/#needs-you' },
  { key: 'roadmap', label: 'Roadmap: the global order of committed epics', path: paths.roadmap() },
  { key: 'work', label: 'Work', path: paths.work() },
  { key: 'timeline', label: 'Timeline (Work)', path: paths.work({ layout: 'timeline' }) },
  { key: 'agents', label: 'Agents', path: paths.agents() },
  { key: 'agent-files', label: 'Agent files and Workflow notes', path: paths.agentFiles() },
  { key: 'settings', label: 'Settings: projects and connections', path: paths.settings() },
  { key: 'help', label: 'Help', path: paths.help() },
] as const;

/** At most this many Help articles in the palette; /help lists the rest. */
export const MAX_HELP_RESULTS = 5;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * The command palette (`Ctrl K`, `/`, or the header Search). Item and label
 * results come from `GET /api/search` (US2 T084 fills it); "Go to" is local.
 */
export function PaletteHost() {
  const { paletteOpen, setPaletteOpen } = useShell();
  if (!paletteOpen) return null;
  return <Palette onClose={() => setPaletteOpen(false)} />;
}

function Palette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { scope } = useShell();
  const [q, setQ] = useState('');
  const [expanded, setExpanded] = useState(false);
  const term = useDebounced(q.trim(), 150);
  const search = useQuery({
    queryKey: queryKeys.search(term, scope, expanded),
    queryFn: () =>
      apiClient['search.get']({
        query: {
          q: term,
          ...(scope === 'all' ? {} : { project: scope }),
          ...(expanded ? { expanded: 'true' as const } : {}),
        },
      }),
    enabled: term.length > 0,
  });
  const lower = q.trim().toLowerCase();
  const groups: PaletteGroup[] = [
    {
      label: 'Work items',
      options: [
        ...(search.data?.items ?? []).map((i) => ({
          key: `item:${i.id}`,
          label: (
            <span className="row" style={{ gap: 10 }}>
              <span className="mono muted" style={{ width: 64 }}>
                {i.id}
              </span>
              {i.step ? (
                // A step whose source holds the query, such as a Jira sub-task key (B35).
                <span className="grow one" title={`${i.step.text} · in ${i.title}`}>
                  step: {i.step.text} <span className="muted">· {i.title}</span>
                </span>
              ) : (
                <span className="grow one">{i.title}</span>
              )}
            </span>
          ),
          meta: (
            <>
              {i.step ? (
                <span className="src mono">{i.step.source}</span>
              ) : (
                i.jira_key && <span className="src mono">{i.jira_key}</span>
              )}
              <span className="src">{i.project}</span>
              <StatusChip status={i.status} />
            </>
          ),
          archived: i.archived,
          // A step hit lands on the item's checklist with that step's dialog open.
          onSelect: () =>
            navigate(i.step ? paths.item(i.id, 'checklist', i.step.id) : paths.item(i.id)),
        })),
        ...(!expanded && search.data && search.data.total > search.data.items.length
          ? [
              {
                key: 'show-all',
                label: `Show all ${search.data.total} results`,
                keepOpen: true,
                onSelect: () => setExpanded(true),
              },
            ]
          : []),
      ],
    },
    {
      label: 'Labels',
      options: (search.data?.labels ?? []).map((l) => ({
        key: `label:${l.project}:${l.name}`,
        label: `# ${l.name}`,
        meta: <span className="src">{l.project}</span>,
        onSelect: () => navigate(paths.label(l.project, l.name)),
      })),
    },
    {
      label: 'Go to',
      options: GO_TO_VIEWS.filter((v) => !lower || v.label.toLowerCase().includes(lower)).map(
        (v) => ({ key: `view:${v.key}`, label: v.label, onSelect: () => navigate(v.path) }),
      ),
    },
    {
      // Help articles (UI_SPEC §6.7c), after Go to so Enter on a view name still goes there.
      label: 'Help',
      options: (lower ? searchArticles(lower).slice(0, MAX_HELP_RESULTS) : []).map((a) => ({
        key: `help:${a.slug}`,
        label: a.title,
        meta: <span className="src">{a.group}</span>,
        onSelect: () => navigate(paths.help(a.slug)),
      })),
    },
  ];
  const total = groups.reduce((n, g) => n + g.options.length, 0);
  const status =
    term && search.isError
      ? isNotBuilt(search.error)
        ? 'Item and label search isn’t built yet.'
        : `Search failed: ${(search.error as Error).message}`
      : total === 0
        ? 'No matches.'
        : undefined;
  return (
    <CommandPalette
      query={q}
      onQueryChange={(value) => {
        setQ(value);
        setExpanded(false);
      }}
      groups={groups}
      onClose={onClose}
      status={status}
    />
  );
}
