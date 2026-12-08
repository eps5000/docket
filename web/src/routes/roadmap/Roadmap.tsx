import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  NEXT_TO_START_NONE,
  PROJECT_KEY_RE,
  ROADMAP_PAGE_DEFAULT,
  type RoadmapCandidate,
  type RoadmapMutationResult,
  type RoadmapRead,
  type RoadmapRow,
} from '@docket/shared';
import { Button, Callout, Card, Chip, EmptyState, Skeleton } from '../../components/kit';
import { QueryState } from '../../app/QueryState';
import { apiClient } from '../../app/queryClient';
import { useShell } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { ApiError, isConflict, queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { toasts, undoMutation } from '../../lib/undo';
import {
  useRoadmapPointer,
  type RoadmapLane,
  type RoadmapMoveRequest,
  type RoadmapPlacement,
} from './useRoadmapPointer';
import '../screens.css';
import './roadmap.css';
import './roadmap-pointer.css';

/**
 * The Roadmap (`/roadmap`; DKT-292; UI_SPEC §6.1f): the one global order of
 * committed epics, filterable by project without ever renumbering, and the
 * Inbox candidates the owner can add to it. The owner moves an epic with
 * Move earlier / Move later, or with *Move to…* / *Add to roadmap…* and a
 * destination picker; a pointer drag is the same move through
 * `useRoadmapPointer`. Every move names the roadmap revision it was read at,
 * announces the epic's global position, returns focus to the row and offers
 * Undo.
 */

const PHASES = {
  inbox: 'Inbox',
  planning: 'Planning',
  build: 'Build',
  release: 'Release',
  closed: 'Closed',
} as const;

/** Both lists and the destination picker live under one key, so one invalidation refreshes them. */
const ROADMAP_KEY = [...queryKeys.family('work'), 'roadmap'] as const;
/** The destination picker reads the whole order in the largest pages the server allows. */
const DESTINATION_PAGE = 100;

const CONFLICT_TEXT = 'The order changed. Review the current list and try again.';
const STALE_PAGE_TEXT = 'The order changed while you were paging. Showing the first pages again.';
const SCOPE_PAGE_TEXT =
  'That page belongs to another project filter. Showing the first pages again.';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Paging state per lane: the cursor stack, and the id that ended each earlier ranked page. */
interface Paging {
  project: string;
  ranked: (string | undefined)[];
  tails: string[];
  candidates: (string | undefined)[];
}
const firstPages = (project: string): Paging => ({
  project,
  ranked: [undefined],
  tails: [],
  candidates: [undefined],
});

type Picker = { kind: 'move' | 'add'; id: string; choice: string };

function isStalePage(err: unknown): 'stale' | 'scope' | null {
  if (isConflict(err)) return 'stale';
  if (err instanceof ApiError && err.code === 'validation' && err.details?.cursor_project)
    return 'scope';
  return null;
}

export function Roadmap() {
  const { scope, setScope } = useShell();
  const boot = useBootstrap();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();

  // The project filter is the shell scope; `?project=` opens the page filtered and follows it.
  const urlProject = params.get('project');
  const linked = urlProject && (urlProject === 'all' || PROJECT_KEY_RE.test(urlProject));
  const project = linked ? urlProject : scope;
  const limitParam = Number(params.get('limit'));
  const limit =
    Number.isInteger(limitParam) && limitParam >= 1 ? Math.min(limitParam, 100) : undefined;
  const pageSize = limit ?? ROADMAP_PAGE_DEFAULT;

  useEffect(() => {
    if (linked && urlProject !== scope) setScope(urlProject);
    // On arrival only: after that the page's filter and the project switcher both set the scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    if (scope !== project) {
      setParams(
        (p) => {
          p.set('project', scope);
          return p;
        },
        { replace: true },
      );
    }
  }, [scope, project, setParams]);

  const [pagingState, setPaging] = useState<Paging>(() => firstPages(project));
  const paging = pagingState.project === project ? pagingState : firstPages(project);
  const cursor = paging.ranked.at(-1);
  const candidateCursor = paging.candidates.at(-1);

  const [message, setMessage] = useState('');
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pending, setPending] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const query = useQuery({
    queryKey: [...ROADMAP_KEY, 'page', { project, cursor, candidateCursor, limit }],
    queryFn: () =>
      apiClient['roadmap.get']({
        query: {
          project,
          ...(cursor ? { cursor } : {}),
          ...(candidateCursor ? { candidate_cursor: candidateCursor } : {}),
          ...(limit ? { limit, candidate_limit: limit } : {}),
        },
      }),
    placeholderData: keepPreviousData,
  });

  // A cursor from an older revision, or cut under another filter, starts the lists over, said in words.
  const stale = query.isError ? isStalePage(query.error) : null;
  const [handledError, setHandledError] = useState<unknown>(null);
  if (stale && query.error !== handledError) {
    setHandledError(query.error);
    setPaging(firstPages(project));
    setMessage(stale === 'stale' ? STALE_PAGE_TEXT : SCOPE_PAGE_TEXT);
  }
  useEffect(() => {
    // The first pages may be cached from before the order changed.
    if (handledError) void queryClient.invalidateQueries({ queryKey: ROADMAP_KEY });
  }, [handledError, queryClient]);

  // Focus returns to the moved row once the refreshed list has rendered.
  const focusRequest = useRef<{ id: string; since: number } | null>(null);
  useEffect(() => {
    const want = focusRequest.current;
    if (!want || query.isFetching || query.dataUpdatedAt < want.since) return;
    const row = document.querySelector<HTMLElement>(`[data-roadmap-row="${want.id}"]`);
    (row ?? heading.current)?.focus();
    focusRequest.current = null;
  }, [query.isFetching, query.dataUpdatedAt, query.data]);

  const projects = boot.data?.projects ?? [];
  const current = projects.find((p) => p.key === project);

  const setProject = (value: string) => {
    setScope(value);
    setPicker(null);
    setPaging(firstPages(value));
    setParams(
      (p) => {
        p.set('project', value);
        return p;
      },
      { replace: true },
    );
  };

  // ---- The one owner path: keyboard buttons, the picker and (later) a pointer drop ----

  const refresh = () => queryClient.invalidateQueries({ queryKey: ROADMAP_KEY });
  /**
   * A write (or its Undo) makes a new roadmap revision, so every cursor the pages hold is cut at the
   * old one. Start both lists from their first pages before refreshing, so no stale cursor is fetched
   * and the announcement of the move isn't replaced by the stale-page text (scale-rank-1001).
   */
  const restartPages = () => {
    if (paging.ranked.length > 1 || paging.candidates.length > 1) setPaging(firstPages(project));
  };

  async function gesture(
    lane: RoadmapLane,
    epicId: string,
    placement: RoadmapPlacement,
    revision: number,
  ): Promise<void> {
    if (pending) return;
    setPending(true);
    const before = query.data?.ranked.rows.find((r) => r.id === epicId)?.rank;
    const since = Date.now();
    try {
      const body = { expected_revision: revision, epic_id: epicId, ...placement };
      const result: RoadmapMutationResult =
        lane === 'ranked'
          ? await apiClient['roadmap.reorder']({ body })
          : await apiClient['roadmap.promote']({ body });
      setPicker(null);
      focusRequest.current = { id: epicId, since };
      restartPages();
      await refresh();
      if (result.unchanged || !result.mutation_id) {
        setMessage(`${epicId} is already at global position ${result.rank}. Nothing changed.`);
        return;
      }
      const mutationId = result.mutation_id;
      setMessage(
        lane === 'ranked'
          ? `${epicId} moved to global position ${result.rank}.`
          : `${epicId} added to the roadmap at global position ${result.rank}.`,
      );
      toasts.show(lane === 'ranked' ? `Moved ${epicId}.` : `Added ${epicId} to the roadmap.`, {
        onUndo: () => {
          focusRequest.current = { id: epicId, since: Date.now() };
          void undoMutation(mutationId).then(async (ok) => {
            if (ok) restartPages();
            await refresh();
            if (!ok) return;
            setMessage(
              lane === 'ranked' && before
                ? `Undone. ${epicId} is back at global position ${before}.`
                : `Undone. ${epicId} is back in the candidates.`,
            );
          });
        },
      });
    } catch (err) {
      if (isConflict(err)) {
        setMessage(CONFLICT_TEXT);
        await refresh();
      } else if (err instanceof ApiError && err.code === 'validation') {
        setMessage(`${err.message} Showing the current order.`);
        setPicker(null);
        await refresh();
      } else {
        setMessage(`Couldn’t move ${epicId}: ${err instanceof Error ? err.message : 'try again.'}`);
        await refresh();
      }
    } finally {
      setPending(false);
    }
  }

  const data = query.data;
  const pointer = useRoadmapPointer({
    ranked: data?.ranked.rows ?? [],
    candidates: data?.candidates.rows ?? [],
    rankedComplete: !data?.ranked.next_cursor,
    move: async (req: RoadmapMoveRequest) => {
      if (data) await gesture(req.lane, req.epicId, req.placement, data.revision);
    },
    announce: setMessage,
  });

  const openPicker = (next: Picker, from: HTMLElement) => {
    opener.current = from;
    setPicker(next);
  };
  const closePicker = () => {
    setPicker(null);
    opener.current?.focus();
  };

  return (
    <div className="roadmap" data-roadmap-page="">
      <div className="row headrow">
        <h1>Roadmap</h1>
        <div className="rm-filter">
          <label htmlFor="rm-project">Project</label>
          <select id="rm-project" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="all">All projects</option>
            {projects.map((p) => (
              <option key={p.key} value={p.key}>
                {p.short_name}
                {p.paused ? ' (paused)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="src rm-lede">
        One order across every project. Filtering hides other projects’ epics but keeps each epic’s
        global position.
      </p>
      <div className="sr" id="rm-pointer-why">
        {pointer.unavailableReason}
      </div>
      <div className="sr" role="status" aria-live="polite" data-roadmap-live="">
        {message}
      </div>
      {current?.paused && project !== 'all' && (
        <Callout tone="warn">
          <span data-roadmap-paused="">
            {current.short_name} is paused. Agents can’t start or resume work here until you resume
            it. You can still reorder the roadmap.
          </span>
        </Callout>
      )}
      <QueryState
        query={stale && !data ? { ...query, isError: false, isPending: true } : query}
        skeleton={
          <Card padded>
            <Skeleton lines={6} label="Loading the roadmap" />
          </Card>
        }
      >
        {(d) => (
          <>
            <NextToStart data={d} />
            <RankedLane
              data={d}
              project={project}
              paging={paging}
              pageSize={pageSize}
              pending={pending}
              pointer={pointer}
              heading={heading}
              picker={picker}
              setPicker={setPicker}
              openPicker={openPicker}
              closePicker={closePicker}
              gesture={gesture}
              setPaging={setPaging}
            />
            <CandidateLane
              data={d}
              paging={paging}
              pageSize={pageSize}
              pending={pending}
              pointer={pointer}
              picker={picker}
              setPicker={setPicker}
              openPicker={openPicker}
              closePicker={closePicker}
              gesture={gesture}
              setPaging={setPaging}
            />
          </>
        )}
      </QueryState>
    </div>
  );
}

function NextToStart({ data }: { data: RoadmapRead }) {
  const n = data.next_to_start;
  return (
    <p className="rm-next" data-roadmap-next="">
      <b>Next to start</b>{' '}
      {n ? (
        <>
          <Link to={paths.item(n.id)}>{n.id}</Link>
          <span className="muted">
            {' '}
            · rank {n.rank} · {n.reason}
          </span>
        </>
      ) : (
        <span className="muted">None. {NEXT_TO_START_NONE}</span>
      )}
    </p>
  );
}

// ---- Destination picker ----

interface PickerProps {
  picker: Picker;
  setPicker: (p: Picker | null) => void;
  closePicker: () => void;
  onSubmit: (placement: RoadmapPlacement, revision: number) => void;
  pending: boolean;
}

/** Every ranked epic, whatever the filter: a long list in pages of the server's largest size. */
function useDestinations(enabled: boolean) {
  const q = useInfiniteQuery({
    queryKey: [...ROADMAP_KEY, 'destinations'],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiClient['roadmap.get']({
        query: {
          project: 'all',
          limit: DESTINATION_PAGE,
          candidate_limit: 1,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    getNextPageParam: (last) => last.ranked.next_cursor ?? undefined,
  });
  const pages = q.data?.pages ?? [];
  return {
    rows: pages.flatMap((p) => p.ranked.rows),
    revision: pages.at(-1)?.revision,
    query: q,
  };
}

function DestinationPicker({ picker, setPicker, closePicker, onSubmit, pending }: PickerProps) {
  const dest = useDestinations(true);
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => select.current?.focus(), []);
  const add = picker.kind === 'add';
  const rows = dest.rows.filter((r) => r.id !== picker.id);
  const submit = () => {
    if (dest.revision === undefined || picker.choice === '') return;
    const [where, id] = picker.choice.split(':');
    const placement: RoadmapPlacement =
      where === 'before' ? { before_id: id } : where === 'after' ? { after_id: id } : {};
    onSubmit(placement, dest.revision);
  };
  return (
    <div
      className="rm-picker"
      role="group"
      aria-label={add ? `Add ${picker.id} to the roadmap` : `Move ${picker.id}`}
      aria-busy={dest.query.isFetching}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          closePicker();
        }
      }}
    >
      <label htmlFor={`rm-dest-${picker.id}`}>Destination</label>
      <select
        id={`rm-dest-${picker.id}`}
        ref={select}
        value={picker.choice}
        onChange={(e) => setPicker({ ...picker, choice: e.target.value })}
      >
        {add ? (
          <option value="end">End of the roadmap</option>
        ) : (
          <option value="">Choose a place</option>
        )}
        {rows.flatMap((r) =>
          (['before', 'after'] as const).map((where) => (
            <option key={`${where}:${r.id}`} value={`${where}:${r.id}`}>
              {cap(where)} {r.id} · {r.title} · global position {r.rank}
            </option>
          )),
        )}
      </select>
      {dest.query.hasNextPage && (
        <Button size="sm" onClick={() => void dest.query.fetchNextPage()}>
          Show more destinations
        </Button>
      )}
      {dest.query.isError && (
        <span className="rm-err" role="alert">
          Couldn’t load the destinations.{' '}
          <button type="button" className="linkbtn" onClick={() => void dest.query.refetch()}>
            Retry
          </button>
        </span>
      )}
      <Button
        size="sm"
        variant="primary"
        disabled={pending || dest.revision === undefined || picker.choice === ''}
        onClick={submit}
      >
        {add ? 'Add here' : 'Move here'}
      </Button>
      <Button size="sm" onClick={closePicker}>
        Cancel
      </Button>
    </div>
  );
}

// ---- Lanes ----

interface LaneProps {
  data: RoadmapRead;
  paging: Paging;
  pageSize: number;
  pending: boolean;
  pointer: ReturnType<typeof useRoadmapPointer>;
  picker: Picker | null;
  setPicker: (p: Picker | null) => void;
  openPicker: (p: Picker, from: HTMLElement) => void;
  closePicker: () => void;
  gesture: (
    lane: RoadmapLane,
    epicId: string,
    placement: RoadmapPlacement,
    revision: number,
  ) => Promise<void>;
  setPaging: (p: Paging) => void;
}

/** A control that can't act says why, to every reader, and stays focusable. */
function Gesture({
  label,
  id,
  why,
  whyId,
  onClick,
}: {
  label: string;
  id: string;
  why: string | null;
  whyId: string;
  onClick: (e: { currentTarget: HTMLButtonElement }) => void;
}) {
  return (
    <>
      <button
        type="button"
        className="btn sm"
        aria-disabled={why ? 'true' : undefined}
        aria-describedby={why ? whyId : undefined}
        title={why ?? undefined}
        onClick={(e) => {
          if (!why) onClick(e);
        }}
      >
        {label}
        <span className="sr"> {id}</span>
      </button>
      {why && (
        <span className="sr" id={whyId}>
          {why}
        </span>
      )}
    </>
  );
}

function PageControls({
  lane,
  label,
  total,
  shown,
  start,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
}: {
  lane: string;
  label: string;
  total: number;
  shown: number;
  start: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  if (!hasPrev && !hasNext) return null;
  return (
    <nav className="rm-pager" aria-label={`${label} pages`}>
      <Button
        size="sm"
        aria-label={`Previous ${lane} page`}
        aria-disabled={hasPrev ? undefined : 'true'}
        onClick={() => hasPrev && onPrev()}
      >
        Previous
      </Button>
      <span className="muted">
        {shown === 0 ? 'No rows' : `${start}–${start + shown - 1}`} of {total}
      </span>
      <Button
        size="sm"
        aria-label={`Next ${lane} page`}
        aria-disabled={hasNext ? undefined : 'true'}
        onClick={() => hasNext && onNext()}
      >
        Next
      </Button>
    </nav>
  );
}

function RankedLane({
  heading,
  project,
  ...props
}: LaneProps & { project: string; heading: RefObject<HTMLHeadingElement | null> }) {
  const { data, paging, pageSize, pending, pointer, picker } = props;
  const rows = data.ranked.rows;
  const page = paging.ranked.length - 1;
  const filtered = project !== 'all';
  const tail = paging.tails.at(-1);
  return (
    <section aria-labelledby="rm-committed" className="rm-lane" data-roadmap-lane="ranked">
      <h2 id="rm-committed" tabIndex={-1} ref={heading}>
        Committed · {data.ranked.total}
      </h2>
      {rows.length === 0 ? (
        <Card padded>
          <EmptyState
            text={
              filtered
                ? `No committed epics yet in ${project}.`
                : 'No committed epics yet. Add an Inbox epic from Candidates, or start planning one.'
            }
          />
        </Card>
      ) : (
        <ol className="rm-list" aria-labelledby="rm-committed" aria-busy={pending || undefined}>
          {rows.map((row, i) => {
            const prev = rows[i - 1]?.id ?? (page > 0 ? tail : undefined);
            const next = rows[i + 1]?.id;
            const edge = i === rows.length - 1 && data.ranked.next_cursor !== null;
            let earlier: string | null = null;
            if (!prev) {
              earlier = filtered
                ? `${row.id} is the first ${project} epic in this view. Use Move to to place it above other projects.`
                : `${row.id} is already first.`;
            }
            let later: string | null = null;
            if (!next) {
              later = edge
                ? `${row.id} is the last row on this page. Open the next page to move it further, or use Move to.`
                : filtered
                  ? `${row.id} is the last ${project} epic in this view. Use Move to to place it below other projects.`
                  : `${row.id} is already last.`;
            }
            return (
              <RankedRow
                key={row.id}
                row={row}
                pointer={pointer}
                picker={picker?.id === row.id ? picker : null}
                earlier={earlier}
                later={later}
                onEarlier={() =>
                  prev && void props.gesture('ranked', row.id, { before_id: prev }, data.revision)
                }
                onLater={() =>
                  next && void props.gesture('ranked', row.id, { after_id: next }, data.revision)
                }
                onMoveTo={(from) =>
                  props.openPicker({ kind: 'move', id: row.id, choice: '' }, from)
                }
                setPicker={props.setPicker}
                closePicker={props.closePicker}
                onSubmit={(placement, revision) =>
                  void props.gesture('ranked', row.id, placement, revision)
                }
                pending={pending}
              />
            );
          })}
        </ol>
      )}
      <PageControls
        lane="committed"
        label="Committed"
        total={data.ranked.total}
        shown={rows.length}
        start={page * pageSize + 1}
        hasPrev={page > 0}
        hasNext={data.ranked.next_cursor !== null}
        onPrev={() =>
          props.setPaging({
            ...paging,
            ranked: paging.ranked.slice(0, -1),
            tails: paging.tails.slice(0, -1),
          })
        }
        onNext={() =>
          props.setPaging({
            ...paging,
            ranked: [...paging.ranked, data.ranked.next_cursor ?? undefined],
            tails: [...paging.tails, rows.at(-1)?.id ?? ''],
          })
        }
      />
    </section>
  );
}

function Fact({ children }: { children: ReactNode }) {
  return <span className="rm-fact">{children}</span>;
}

function stateText(row: RoadmapRow): ReactNode {
  const ws = row.workflow_state;
  if (row.unknown.includes('workflow_state') || !ws) {
    return <Chip kind="warn">Workflow state unavailable</Chip>;
  }
  if (ws.phase === 'inbox') return 'Committed · Planning not started';
  return `${PHASES[ws.phase]} · ${ws.substatus}${ws.next_owner ? ` · ${cap(ws.next_owner)} next` : ''}`;
}

function producerText(row: RoadmapRow): string {
  const label = row.producer.label ? `: ${row.producer.label}` : '';
  switch (row.producer.state) {
    case 'recorded':
      return `Producer recorded${label}`;
    case 'epic_lead':
      return `A producer is working${label}`;
    case 'ticket_run':
      return `A ticket run is working${label}`;
    default:
      return 'No producer yet';
  }
}

function RankedRow({
  row,
  pointer,
  picker,
  earlier,
  later,
  onEarlier,
  onLater,
  onMoveTo,
  setPicker,
  closePicker,
  onSubmit,
  pending,
}: {
  row: RoadmapRow;
  pointer: ReturnType<typeof useRoadmapPointer>;
  picker: Picker | null;
  earlier: string | null;
  later: string | null;
  onEarlier: () => void;
  onLater: () => void;
  onMoveTo: (from: HTMLElement) => void;
  setPicker: (p: Picker | null) => void;
  closePicker: () => void;
  onSubmit: (placement: RoadmapPlacement, revision: number) => void;
  pending: boolean;
}) {
  const { progress, blockers } = row;
  const unknownProgress = row.unknown.includes('progress');
  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const more = blockers.total - blockers.items.length;
  return (
    <li
      className="rm-row"
      data-roadmap-row={row.id}
      tabIndex={-1}
      aria-label={`${row.id} ${row.title}, global position ${row.rank}`}
    >
      {pointer.enabled && (
        <div
          className="rm-slot"
          data-roadmap-slot=""
          {...pointer.slotProps({ kind: 'before', id: row.id })}
        />
      )}
      <button
        type="button"
        className="rm-handle"
        aria-label={`Drag ${row.id}`}
        aria-disabled={pointer.enabled ? undefined : 'true'}
        aria-describedby={pointer.enabled ? undefined : 'rm-pointer-why'}
        title={pointer.enabled ? undefined : pointer.unavailableReason}
        {...pointer.handleProps('ranked', row.id)}
      >
        <span aria-hidden="true">≡</span>
      </button>
      <div className="rm-rankcell">
        <span className="sr">Global position </span>
        <span className="rm-rank" data-roadmap-rank="">
          {row.rank}
        </span>
      </div>
      <div className="rm-main">
        <div className="rm-title">
          <span className="chip rm-proj">{row.project}</span>
          <Link to={paths.item(row.id)} className="mono">
            {row.id}
          </Link>
          <span className="rm-name">{row.title}</span>
        </div>
        <div className="rm-state">{stateText(row)}</div>
        <div className="rm-facts">
          <Fact>
            {blockers.total === 0 ? (
              'No open epic blockers'
            ) : (
              <>
                Waits on:{' '}
                {blockers.items.map((b, i) => (
                  <span key={b.id}>
                    {i > 0 && ', '}
                    <Link to={paths.item(b.id)}>{b.id}</Link>
                  </span>
                ))}
                {more > 0 && ` and ${more} more`}
              </>
            )}
          </Fact>
          <Fact>
            {unknownProgress
              ? 'Progress unavailable'
              : progress.total === 0
                ? 'No tickets yet'
                : `${progress.done}/${progress.total} tickets done`}
            {!unknownProgress && progress.total > 0 && (
              <span className="rm-bar" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </span>
            )}
          </Fact>
          {!unknownProgress &&
            (progress.active > 0 || progress.queued > 0 || progress.blocked > 0) && (
              <Fact>
                {[
                  progress.active > 0 && `${progress.active} active`,
                  progress.queued > 0 && `${progress.queued} queued`,
                  progress.blocked > 0 && `${progress.blocked} blocked`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Fact>
            )}
          <Fact>{producerText(row)}</Fact>
          {row.paused && <Chip kind="warn">Project paused</Chip>}
          {row.held && <Chip kind="warn">Held by your status pin</Chip>}
        </div>
      </div>
      <div className="rm-actions">
        <Gesture
          label="Move earlier"
          id={row.id}
          why={earlier}
          whyId={`rm-why-${row.id}-earlier`}
          onClick={onEarlier}
        />
        <Gesture
          label="Move later"
          id={row.id}
          why={later}
          whyId={`rm-why-${row.id}-later`}
          onClick={onLater}
        />
        <Gesture
          label="Move to…"
          id={row.id}
          why={null}
          whyId={`rm-why-${row.id}-to`}
          onClick={(e) => onMoveTo(e.currentTarget)}
        />
      </div>
      {picker && (
        <DestinationPicker
          picker={picker}
          setPicker={setPicker}
          closePicker={closePicker}
          onSubmit={onSubmit}
          pending={pending}
        />
      )}
    </li>
  );
}

function CandidateLane(props: LaneProps) {
  const { data, paging, pageSize, pending, pointer, picker } = props;
  const rows = data.candidates.rows;
  const page = paging.candidates.length - 1;
  return (
    <section aria-labelledby="rm-candidates" className="rm-lane" data-roadmap-lane="candidates">
      <h2 id="rm-candidates">Candidates · {data.candidates.total}</h2>
      <p className="src">Inbox epics that aren’t on the roadmap.</p>
      {rows.length === 0 ? (
        <Card padded>
          <EmptyState text="No Inbox epics to add." />
        </Card>
      ) : (
        <ul className="rm-list" aria-labelledby="rm-candidates">
          {rows.map((c) => (
            <CandidateRow
              key={c.id}
              candidate={c}
              pointer={pointer}
              picker={picker?.id === c.id ? picker : null}
              onAdd={(from) => props.openPicker({ kind: 'add', id: c.id, choice: 'end' }, from)}
              setPicker={props.setPicker}
              closePicker={props.closePicker}
              onSubmit={(placement, revision) =>
                void props.gesture('candidates', c.id, placement, revision)
              }
              pending={pending}
            />
          ))}
        </ul>
      )}
      <PageControls
        lane="candidates"
        label="Candidates"
        total={data.candidates.total}
        shown={rows.length}
        start={page * pageSize + 1}
        hasPrev={page > 0}
        hasNext={data.candidates.next_cursor !== null}
        onPrev={() => props.setPaging({ ...paging, candidates: paging.candidates.slice(0, -1) })}
        onNext={() =>
          props.setPaging({
            ...paging,
            candidates: [...paging.candidates, data.candidates.next_cursor ?? undefined],
          })
        }
      />
    </section>
  );
}

function CandidateRow({
  candidate,
  pointer,
  picker,
  onAdd,
  setPicker,
  closePicker,
  onSubmit,
  pending,
}: {
  candidate: RoadmapCandidate;
  pointer: ReturnType<typeof useRoadmapPointer>;
  picker: Picker | null;
  onAdd: (from: HTMLElement) => void;
  setPicker: (p: Picker | null) => void;
  closePicker: () => void;
  onSubmit: (placement: RoadmapPlacement, revision: number) => void;
  pending: boolean;
}) {
  return (
    <li className="rm-row rm-cand" data-roadmap-candidate={candidate.id}>
      <button
        type="button"
        className="rm-handle"
        aria-label={`Drag ${candidate.id}`}
        aria-disabled={pointer.enabled ? undefined : 'true'}
        aria-describedby={pointer.enabled ? undefined : 'rm-pointer-why'}
        title={pointer.enabled ? undefined : pointer.unavailableReason}
        {...pointer.handleProps('candidates', candidate.id)}
      >
        <span aria-hidden="true">≡</span>
      </button>
      <div className="rm-main">
        <div className="rm-title">
          <span className="chip rm-proj">{candidate.project}</span>
          <Link to={paths.item(candidate.id)} className="mono">
            {candidate.id}
          </Link>
          <span className="rm-name">{candidate.title}</span>
        </div>
        <div className="rm-state">Inbox · Not on the roadmap</div>
      </div>
      <div className="rm-actions">
        <Gesture
          label="Add to roadmap…"
          id={candidate.id}
          why={null}
          whyId={`rm-why-${candidate.id}-add`}
          onClick={(e) => onAdd(e.currentTarget)}
        />
      </div>
      {picker && (
        <DestinationPicker
          picker={picker}
          setPicker={setPicker}
          closePicker={closePicker}
          onSubmit={onSubmit}
          pending={pending}
        />
      )}
    </li>
  );
}
