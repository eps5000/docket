import { useEffect, useRef, useState } from 'react';
import { type EpicCard as EpicCardData, type WorkFilter, type WorkResponse } from '@docket/shared';
import { Button, EpicCard } from '../../components/kit';
import { EpicFilters } from './WorkFilters';

/** Done epics with tickets wait behind Show N done, except the chosen epic. */
export function splitEpics(epics: readonly EpicCardData[], current?: string) {
  const hidden = (e: EpicCardData) =>
    (e.status === 'done' || e.status === 'canceled') && e.children.total > 0 && e.id !== current;
  return { shown: epics.filter((e) => !hidden(e)), done: epics.filter(hidden) };
}

function matchWord(filter: WorkFilter): string {
  if (filter.quick !== 'active')
    return (
      {
        progress: 'in progress',
        startable: 'startable',
        waiting: 'waiting',
        queued: 'queued',
        blocked: 'blocked',
      }[filter.quick] ?? filter.quick
    );
  const first = filter.has.find((key) => key !== 'archived');
  if (first) return first.replaceAll('_', ' ');
  if (filter.types?.length) return filter.types.join(' or ');
  return 'matching';
}

/** The approved compact Epics panel: its filters affect only these tiles. */
export function EpicsRow({
  epics,
  current,
  filter,
  counts,
  total,
  layout = 'board',
  loose,
  ticketTotal = 0,
  onFilter,
}: {
  epics: readonly EpicCardData[];
  current?: string;
  filter?: WorkFilter;
  counts?: WorkResponse['filter_counts'];
  total?: number;
  layout?: 'board' | 'list' | 'map';
  loose?: WorkResponse['loose_matched'];
  ticketTotal?: number;
  onFilter?: (filter: WorkFilter) => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [columns, setColumns] = useState(4);
  const grid = useRef<HTMLDivElement>(null);
  const { shown, done } = splitEpics(epics, current);
  const filtered =
    !!filter &&
    (filter.quick !== 'active' ||
      filter.has.some((key) => key !== 'archived') ||
      !!filter.types?.length);
  const cards = showDone ? epics : shown;
  const totalTiles = cards.length + Number(!!loose);
  const foldAt = columns * 3;
  const folded = !filtered && totalTiles > foldAt;
  const visible = folded && !showAll ? cards.slice(0, foldAt - Number(!!loose)) : cards;
  const word = filter ? matchWord(filter) : 'matching';
  const baseline = total ?? counts?.quick.active ?? shown.length;

  useEffect(() => {
    const node = grid.current;
    if (!node) return;
    const measure = () => {
      const count = getComputedStyle(node).gridTemplateColumns.split(' ').filter(Boolean).length;
      if (count > 0) setColumns(count);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <section className="card pad workpanel" aria-label="Epics" data-card="epics">
      <div className="epicpanel-head">
        <h2>
          Epics · {totalTiles}
          {filtered ? ` of ${baseline}` : ''}
        </h2>
        {filter && onFilter && <EpicFilters filter={filter} counts={counts} onFilter={onFilter} />}
      </div>
      {filtered && (
        <p className="src work-scope-note" role="status">
          Showing {totalTiles} {totalTiles === 1 ? 'epic' : 'epics'} with {word} tickets (
          {ticketTotal} tickets), of {baseline}. The {layout} below still
          shows every ticket.
        </p>
      )}
      <div className="epicrow" ref={grid}>
        {visible.map((e) => (
          <EpicCard
            key={e.id}
            epic={e}
            forYou={e.children.for_you}
            current={current === e.id}
            matched={e.matched === undefined ? undefined : { count: e.matched, word }}
          />
        ))}
        {loose && (
          <div className="epiccard-wrap" data-loose-epic="">
            <div className="epiccard empty" role="group" aria-label="Tickets with no epic">
              <span className="epiccard-line epiccard-title">Tickets with no epic</span>
              <span className="epiccard-line epiccard-progress src">
                {loose.count} tickets · {loose.ids.join(', ')}
              </span>
              <span className="epiccard-line epiccard-attention src">
                {loose.count} {word}
              </span>
            </div>
          </div>
        )}
      </div>
      {(folded || done.length > 0) && (
        <div className="epicpanel-foot">
          {folded && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showAll}
              data-epics-all=""
              onClick={() => setShowAll(!showAll)}
            >
              {showAll ? `Show the first ${foldAt} epics` : `Show all ${totalTiles} epics`}
            </Button>
          )}
          {done.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showDone}
              data-epics-done=""
              onClick={() => setShowDone(!showDone)}
            >
              {showDone ? 'Hide done' : `Show ${done.length} done`}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
