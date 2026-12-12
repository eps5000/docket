import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { EpicEdge, WorkResponse } from '@docket/shared';
import { Button, EmptyState, Skeleton } from '../../components/kit';
import { ProgressMap, type MapItem } from '../../components/ProgressMap';
import { apiClient } from '../../app/queryClient';
import { QueryState } from '../../app/QueryState';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { ChainSummary } from '../shared/GoalMap';

const edgeId = (edge: EpicEdge) =>
  edge.derived
    ? `derived:${edge.from}:${edge.to}`
    : (edge.link_id ?? `direct:${edge.from}:${edge.to}`);
const NO_EDGES: readonly EpicEdge[] = [];
const placeholder = (id: string): MapItem => ({
  id,
  project: id.split('-')[0] ?? id,
  title: `Epic ${id}`,
  type: 'Epic',
  // Placement needs a status; the card labels the out-of-view state as unknown.
  status: 'inbox',
  priority: 2,
  epic: null,
  epic_title: null,
  labels: [],
  blocked: false,
  blocked_by: [],
  archived: false,
  lead: null,
  human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
});

/** A loose ticket can still open its blocker chain without putting ticket nodes on Work Map. */
function WorkGoalSummary({ goal }: { goal: string }) {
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

/** Work > Map uses the existing routed map at epic granularity. */
export function MapLayout({ data }: { data: WorkResponse; scoped: boolean }) {
  const [params] = useSearchParams();
  const goal = params.get('goal');
  const edges = data.epic_links ?? NO_EDGES;
  const items = useMemo(() => {
    const nodes: MapItem[] = [...data.epics];
    // The computed No epic group participates only when the API supplies an edge to it.
    const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
    for (const group of data.no_epic ?? []) {
      const id = `no-epic:${group.project}`;
      if (!linked.has(id)) continue;
      nodes.push({
        id,
        project: group.project,
        title: `No epic · ${group.project}`,
        type: 'Epic',
        status: 'inbox',
        priority: 2,
        epic: null,
        epic_title: null,
        labels: [],
        blocked: false,
        blocked_by: [],
        archived: false,
        lead: null,
        human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
      });
    }
    return nodes;
  }, [data.epics, data.no_epic, edges]);
  const visibleIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);
  const visibleEdges = useMemo(
    () => edges.filter((edge) => visibleIds.has(edge.from) || visibleIds.has(edge.to)),
    [edges, visibleIds],
  );
  const extraItems = useMemo(
    () =>
      [
        ...new Set(visibleEdges.filter((edge) => !visibleIds.has(edge.to)).map((edge) => edge.to)),
      ].map(placeholder),
    [visibleEdges, visibleIds],
  );
  const outside = useMemo(
    () =>
      [
        ...new Set(
          visibleEdges.filter((edge) => !visibleIds.has(edge.from)).map((edge) => edge.from),
        ),
      ]
        .filter((id) => !extraItems.some((item) => item.id === id))
        .map(placeholder),
    [visibleEdges, visibleIds, extraItems],
  );
  const unknownStatusIds = useMemo(
    () => new Set([...outside, ...extraItems].map((item) => item.id)),
    [outside, extraItems],
  );
  const links = useMemo(
    () =>
      visibleEdges.map((edge) => ({
        link_id: edgeId(edge),
        from: edge.from,
        to: edge.to,
        type: 'blocks' as const,
        satisfied_when: null,
        cleared: edge.cleared,
      })),
    [visibleEdges],
  );
  const details = useMemo(
    () =>
      new Map(
        visibleEdges.map((edge) => [
          edgeId(edge),
          {
            derived: edge.derived,
            description: edge.derived
              ? `${edge.from} blocks ${edge.to} from ticket links: ${edge.ticket_pairs.map((pair) => `${pair.from} → ${pair.to}`).join(', ')}`
              : `${edge.from} blocks ${edge.to} directly`,
          },
        ]),
      ),
    [visibleEdges],
  );
  const itemHref = (id: string) =>
    id.startsWith('no-epic:') ? paths.noEpic(id.slice('no-epic:'.length)) : paths.item(id, 'map');

  return (
    <>
      {goal && <WorkGoalSummary goal={goal} />}
      <section className="card pad" data-layout="map" aria-label="Epic dependency map">
        <h2>Epic map · {items.length}</h2>
        {items.length === 0 ? (
          <EmptyState text="No epics match." />
        ) : (
          <ProgressMap
            items={items}
            outside={outside}
            extraItems={extraItems}
            unknownStatusIds={unknownStatusIds}
            links={links}
            outsideTitle="Outside this view"
            edgeDetails={details}
            itemHref={itemHref}
            showAllLinks
          />
        )}
        {visibleEdges.length > 0 && (
          <details className="work-map-links">
            <summary>
              Links · {visibleEdges.length} (solid direct, dashed from ticket links)
            </summary>
            <ul aria-label="Epic links">
              {visibleEdges.map((edge) => (
                <li key={edgeId(edge)} data-epic-edge={edge.derived ? 'derived' : 'direct'}>
                  <Link to={itemHref(edge.from)}>{edge.from}</Link> blocks{' '}
                  <Link to={itemHref(edge.to)}>{edge.to}</Link>
                  {edge.derived ? ' · from ticket links' : ' · direct'}
                  {edge.derived && (
                    <ul>
                      {edge.ticket_pairs.map((pair) => (
                        <li key={pair.link_id}>
                          <Link to={paths.item(pair.from)}>{pair.from}</Link> →{' '}
                          <Link to={paths.item(pair.to)}>{pair.to}</Link>
                          {pair.cleared ? ' · cleared' : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </>
  );
}
