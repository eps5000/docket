import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { RoadmapCandidate, RoadmapRead, RoadmapRow } from '@docket/shared';
import { useShell } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { apiClient } from '../../app/queryClient';
import { ApiError, isConflict, queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { showToast, toastSuccess, withWarnings } from '../../lib/undo';
import { useRoadmapPointer, type RoadmapDrop } from './useRoadmapPointer';
import './roadmap.css';
import './roadmap-pointer.css';

type Lane = 'ranked' | 'candidates';
type Destination = { before_id?: string; after_id?: string };

/** Read the global order only for an actual gesture or an opened destination picker. */
async function allRanked(): Promise<RoadmapRow[]> {
  const rows: RoadmapRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await apiClient['roadmap.get']({
      query: { project: 'all', cursor, limit: 100, candidate_limit: 1 },
    });
    rows.push(...page.ranked.rows);
    cursor = page.ranked.next_cursor ?? undefined;
  } while (cursor);
  return rows;
}

function RowFacts({ row }: { row: RoadmapRow }) {
  const workflow = row.workflow_state;
  return (
    <div className="roadmap-facts">
      <span>
        {row.unknown.includes('workflow_state') || !workflow
          ? 'State unknown'
          : `${workflow.phase} · ${workflow.next_owner ?? 'No next actor'} next`}
      </span>
      <span>
        {row.blockers.total
          ? `Waits on: ${row.blockers.items.map((b) => b.id).join(', ')}${row.blockers.total > row.blockers.items.length ? ` +${row.blockers.total - row.blockers.items.length}` : ''}`
          : 'Waits on: none'}
      </span>
      <span>
        {row.unknown.includes('progress')
          ? 'Progress unknown'
          : `${row.progress.done}/${row.progress.total} tickets done`}
      </span>
      {row.producer.state !== 'none' && (
        <span>Producer: {row.producer.label ?? row.producer.state.replace('_', ' ')}</span>
      )}
      {row.paused && <span>Paused</span>}
      {row.held && <span>Held by owner</span>}
      {row.status === 'inbox' && <span>Committed from Inbox</span>}
    </div>
  );
}

function PageButtons({
  lane,
  index,
  hasNext,
  onPage,
}: {
  lane: Lane;
  index: number;
  hasNext: boolean;
  onPage: (lane: Lane, delta: number) => void;
}) {
  const label = lane === 'ranked' ? 'Committed' : 'Candidates';
  return (
    <div className="roadmap-pages" aria-label={`${label} pages`}>
      <button
        type="button"
        disabled={index === 0}
        onClick={() => onPage(lane, -1)}
        aria-label={`Previous ${label.toLowerCase()} page`}
      >
        Previous
      </button>
      <span>Page {index + 1}</span>
      <button
        type="button"
        disabled={!hasNext}
        onClick={() => onPage(lane, 1)}
        aria-label={`Next ${label.toLowerCase()} page`}
      >
        Next
      </button>
    </div>
  );
}

function focusRow(id: string, rank?: number): boolean {
  const node = Array.from(document.querySelectorAll<HTMLElement>('[data-roadmap-focus]')).find(
    (el) => el.dataset.roadmapFocus === id,
  );
  if (!node) return false;
  if (
    rank !== undefined &&
    node.closest('[data-roadmap-id]')?.querySelector('.roadmap-rank')?.textContent !== String(rank)
  )
    return false;
  node.focus();
  return true;
}

/** The owner's single global order, with independently paged ranked and candidate lanes. */
export function Roadmap() {
  const { scope } = useShell();
  const [params] = useSearchParams();
  const project = params.get('project') || scope;
  return <RoadmapContent key={project} project={project} />;
}

function RoadmapContent({ project }: { project: string }) {
  const boot = useBootstrap();
  const [params, setParams] = useSearchParams();
  const limit = Math.min(100, Math.max(1, Number(params.get('limit')) || 20));
  const candidateLimit = Math.min(100, Math.max(1, Number(params.get('candidate_limit')) || 20));
  const [rankedCursors, setRankedCursors] = useState<(string | undefined)[]>([undefined]);
  const [candidateCursors, setCandidateCursors] = useState<(string | undefined)[]>([undefined]);
  const [rankedIndex, setRankedIndex] = useState(0);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [picker, setPicker] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const focusTarget = useRef<{ id: string; rank?: number } | null>(null);
  const queryClient = useQueryClient();
  const request = {
    project,
    cursor: rankedCursors[rankedIndex],
    candidate_cursor: candidateCursors[candidateIndex],
    limit,
    candidate_limit: candidateLimit,
  };
  const query = useQuery({
    queryKey: [...queryKeys.family('work'), 'roadmap', request],
    queryFn: async () => {
      try {
        return await apiClient['roadmap.get']({ query: request });
      } catch (error) {
        if (isConflict(error)) {
          setMessage('The order changed. Review the current list and try again.');
          resetPages();
        }
        throw error;
      }
    },
    refetchOnMount: 'always',
  });
  const global = useQuery({
    queryKey: [...queryKeys.family('work'), 'roadmap-order', query.data?.revision],
    queryFn: allRanked,
    enabled: !!picker,
    staleTime: 0,
  });
  const data: RoadmapRead | undefined = query.data;

  const resetPages = () => {
    setRankedCursors([undefined]);
    setCandidateCursors([undefined]);
    setRankedIndex(0);
    setCandidateIndex(0);
  };
  useEffect(() => {
    if (!data || !focusTarget.current) return;
    const target = focusTarget.current;
    requestAnimationFrame(() => {
      if (focusRow(target.id, target.rank)) focusTarget.current = null;
    });
  }, [data]);

  const page = (lane: Lane, delta: number) => {
    if (!data) return;
    if (lane === 'ranked') {
      if (delta > 0 && data.ranked.next_cursor)
        setRankedCursors((v) => [...v.slice(0, rankedIndex + 1), data.ranked.next_cursor!]);
      setRankedIndex((v) => Math.max(0, v + delta));
    } else {
      if (delta > 0 && data.candidates.next_cursor)
        setCandidateCursors((v) => [
          ...v.slice(0, candidateIndex + 1),
          data.candidates.next_cursor!,
        ]);
      setCandidateIndex((v) => Math.max(0, v + delta));
    }
  };

  const showMovedRow = async (id: string, rank?: number) => {
    const cursors: (string | undefined)[] = [undefined];
    let cursor: string | undefined;
    for (let index = 0; index < 1000; index++) {
      const result = await apiClient['roadmap.get']({
        query: { project, cursor, limit, candidate_limit: 1 },
      });
      if (result.ranked.rows.some((row) => row.id === id) || !result.ranked.next_cursor) {
        focusTarget.current = { id, rank };
        setRankedCursors(cursors);
        setRankedIndex(index);
        requestAnimationFrame(() => {
          if (focusRow(id, rank)) focusTarget.current = null;
        });
        return;
      }
      cursor = result.ranked.next_cursor;
      cursors.push(cursor);
    }
  };

  const move = async (id: string, candidate: boolean, destination: Destination) => {
    if (!data || busy) return;
    setBusy(true);
    try {
      const body = { expected_revision: data.revision, epic_id: id, ...destination };
      const result = candidate
        ? await apiClient['roadmap.promote']({ body })
        : await apiClient['roadmap.reorder']({ body });
      const sentence = result.unchanged
        ? `${id} is already at global position ${result.rank}.`
        : `${id} moved to global position ${result.rank}.`;
      setMessage(sentence);
      toastSuccess(withWarnings(sentence, result.warnings), result.mutation_id);
      setCandidateCursors([undefined]);
      setCandidateIndex(0);
      setPicker(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.family('work') });
      await showMovedRow(id, result.rank);
    } catch (error) {
      if (isConflict(error) || (error instanceof ApiError && error.code === 'validation')) {
        setMessage('The order changed. Review the current list and try again.');
        showToast('The order changed. Review the current list and try again.');
        resetPages();
        await queryClient.invalidateQueries({ queryKey: queryKeys.family('work') });
        await showMovedRow(id);
      } else {
        setMessage(error instanceof Error ? error.message : 'Could not move the epic.');
      }
    } finally {
      setBusy(false);
    }
  };
  const pointer = useRoadmapPointer(
    (drop: RoadmapDrop) =>
      void move(drop.epicId, drop.candidate, { before_id: drop.beforeId, after_id: drop.afterId }),
  );
  const oneStep = async (row: RoadmapRow, direction: -1 | 1) => {
    try {
      const rows = await allRanked();
      const at = rows.findIndex((r) => r.id === row.id);
      const neighbor = rows[at + direction];
      if (!neighbor) return;
      await move(
        row.id,
        false,
        direction < 0 ? { before_id: neighbor.id } : { after_id: neighbor.id },
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not read the current order.');
    }
  };
  const destinations = global.data ?? [];
  const renderPicker = (id: string, candidate: boolean) =>
    picker === id && (
      <label>
        Destination for {id}
        <select
          aria-label={`Destination for ${id}`}
          defaultValue=""
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (!value) return;
            void move(id, candidate, value === 'append' ? {} : { before_id: value });
          }}
          disabled={busy || global.isLoading}
        >
          <option value="">Choose a position</option>
          {destinations
            .filter((row) => row.id !== id)
            .map((row) => (
              <option key={row.id} value={row.id}>
                Before {row.id} · global {row.rank}
              </option>
            ))}
          <option value="append">At end of roadmap</option>
        </select>
      </label>
    );

  return (
    <div className="roadmap" data-roadmap-page>
      <div className="roadmap-head">
        <h1>Roadmap</h1>
        <label className="roadmap-filter">
          Project
          <select
            aria-label="Roadmap project"
            value={project}
            onChange={(event) => {
              setParams(event.target.value === 'all' ? {} : { project: event.target.value });
            }}
          >
            <option value="all">All projects</option>
            {(boot.data?.projects ?? []).map((p) => (
              <option key={p.key} value={p.key}>
                {p.short_name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="roadmap-advice">
        <strong>Next to start</strong>
        {data?.next_to_start ? (
          <Link to={paths.item(data.next_to_start.id)}>
            {data.next_to_start.id} · global rank {data.next_to_start.rank} ·{' '}
            {data.next_to_start.reason}
          </Link>
        ) : (
          'No committed epic needs a producer.'
        )}
      </p>
      <p
        className="roadmap-message"
        role="status"
        aria-live="polite"
        tabIndex={-1}
        data-roadmap-status
      >
        {pointer.dragging
          ? `Dragging ${pointer.dragging}. Drop before or after an epic, or at the end.`
          : message}
      </p>
      {query.isLoading && <p>Loading roadmap…</p>}
      {query.isError && !isConflict(query.error) && (
        <p role="alert">
          {query.error instanceof Error ? query.error.message : 'Could not load the roadmap.'}
        </p>
      )}
      {data && (
        <>
          <section className="roadmap-lane" aria-labelledby="roadmap-committed">
            <h2 id="roadmap-committed">Committed · {data.ranked.total}</h2>
            {data.ranked.rows.length === 0 && <p>No committed epics yet.</p>}
            <ol className="roadmap-list">
              {data.ranked.rows.map((row, index) => (
                <li key={row.id}>
                  <div
                    className="roadmap-drop"
                    aria-hidden="true"
                    {...pointer.target(`before-${row.id}`, { beforeId: row.id })}
                  />
                  <article className="roadmap-row" data-roadmap-id={row.id}>
                    <button
                      type="button"
                      className="roadmap-handle"
                      draggable
                      onDragStart={pointer.start(row.id, false)}
                      onDragEnd={pointer.end}
                      aria-label={`Drag ${row.id} to reorder`}
                      title={`Drag ${row.id} to reorder`}
                    >
                      ≡
                    </button>
                    <span className="roadmap-rank">{row.rank}</span>
                    <div className="roadmap-main">
                      <Link to={paths.item(row.id)}>
                        {row.project} · {row.id} {row.title}
                      </Link>
                      <RowFacts row={row} />
                    </div>
                    <div className="roadmap-actions">
                      <button
                        type="button"
                        data-roadmap-focus={row.id}
                        disabled={busy || row.rank === 1}
                        title={row.rank === 1 ? 'Already first in the global order' : undefined}
                        onClick={() => void oneStep(row, -1)}
                      >
                        Move earlier
                      </button>
                      <button
                        type="button"
                        disabled={busy || (project === 'all' && row.rank === data.ranked.total)}
                        title={
                          project === 'all' && row.rank === data.ranked.total
                            ? 'Already last in the global order'
                            : undefined
                        }
                        onClick={() => void oneStep(row, 1)}
                      >
                        Move later
                      </button>
                      <button
                        type="button"
                        onClick={() => setPicker(picker === row.id ? null : row.id)}
                      >
                        Choose destination
                      </button>
                      {renderPicker(row.id, false)}
                    </div>
                  </article>
                  <div
                    className="roadmap-drop"
                    aria-hidden="true"
                    {...pointer.target(`after-${row.id}-${index}`, { afterId: row.id })}
                  />
                </li>
              ))}
            </ol>
            <div className="roadmap-drop" aria-hidden="true" {...pointer.target('append')} />
            <PageButtons
              lane="ranked"
              index={rankedIndex}
              hasNext={!!data.ranked.next_cursor}
              onPage={page}
            />
          </section>
          <section className="roadmap-lane" aria-labelledby="roadmap-candidates">
            <h2 id="roadmap-candidates">Candidates · {data.candidates.total}</h2>
            {data.candidates.rows.length === 0 && <p>No Inbox epics to add.</p>}
            <ul className="roadmap-list">
              {data.candidates.rows.map((row: RoadmapCandidate) => (
                <li className="roadmap-row" key={row.id} data-roadmap-id={row.id}>
                  <button
                    type="button"
                    className="roadmap-handle"
                    draggable
                    onDragStart={pointer.start(row.id, true)}
                    onDragEnd={pointer.end}
                    aria-label={`Drag ${row.id} to add to roadmap`}
                  >
                    ≡
                  </button>
                  <span className="roadmap-rank">—</span>
                  <div className="roadmap-main">
                    <Link to={paths.item(row.id)}>
                      {row.project} · {row.id} {row.title}
                    </Link>
                    <div className="roadmap-facts">Inbox · Not on the roadmap</div>
                  </div>
                  <div className="roadmap-actions">
                    <button
                      type="button"
                      data-roadmap-focus={row.id}
                      onClick={() => setPicker(picker === row.id ? null : row.id)}
                    >
                      Add to roadmap
                    </button>
                    {renderPicker(row.id, true)}
                  </div>
                </li>
              ))}
            </ul>
            <PageButtons
              lane="candidates"
              index={candidateIndex}
              hasNext={!!data.candidates.next_cursor}
              onPage={page}
            />
          </section>
        </>
      )}
    </div>
  );
}
