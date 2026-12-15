/**
 * Roadmap (`/roadmap`; DKT-292 S3, DKT-302; UI_SPEC §6.1f; BUILD_SPEC §5.65):
 * the one global order of committed epics across every project, the Inbox
 * candidates below it, and the owner's two gestures: reorder a ranked epic
 * and promote a candidate into a chosen slot.
 *
 * - The project filter is the shell scope. It narrows both lists but never
 *   renumbers them: every number on the page is the global position.
 * - The two lists page independently (`GET /api/roadmap` cursors, one lane
 *   each). A cursor is bound to the roadmap revision, so after any write a
 *   lane walks back to its place from the first page; a cursor another
 *   owner's write made stale is refused by the server and the page says so.
 * - Every move is reachable without a pointer (DKT-323): one compact Move
 *   menu on a ranked row (Move to top, Move up, Move down, Move to
 *   position…), Alt+Up and Alt+Down on the focused row, and Add to roadmap…
 *   on a candidate. Dragging (useRoadmapPointer) asks for the same moves.
 * - A move names a global neighbour (the nearest visible row under a
 *   filter), sends the revision it was read at, announces the epic's new
 *   global position politely, keeps focus on the moved row and offers Undo
 *   only when the order changed. A stale revision refreshes the order, keeps
 *   the owner's choice and focus, and asks them to try again: nothing is
 *   written twice.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  NEXT_TO_START_NONE,
  PROJECT_KEY_RE,
  ROADMAP_PAGE_DEFAULT,
  ROADMAP_PAGE_MAX,
  type RoadmapCandidate,
  type RoadmapMutationResult,
  type RoadmapRead,
  type RoadmapRow,
} from '@docket/shared';
import {
  Button,
  Callout,
  Dialog,
  DialogCancel,
  EpicHeadline,
  ErrorState,
  Icon,
  Skeleton,
} from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useShell } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { ApiError, isConflict, queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { toasts, undoMutation } from '../../lib/undo';
import { useRoadmapPointer, type PointerMove, type RoadmapLane } from './useRoadmapPointer';
import '../screens.css';
import './roadmap.css';
import './roadmap-pointer.css';

// ---- Copy (UI_SPEC §6.1f; the approved DKT-292 prototype) ----

export const ROADMAP_COPY = {
  help: 'Drag a row by its handle, or use its Move menu (Move to top, Move up, Move down or Move to position…). Shortcuts: Alt+Up and Alt+Down move the focused row up or down one place.',
  emptyRanked: 'No committed epics yet.',
  emptyCandidates: 'No Inbox epics to add.',
  conflict: 'The order changed. Review the current list and try again.',
  stalePage: 'The order changed while you were paging. Showing the current order from here.',
  noBlockers: 'No open epic blockers',
  promoted: 'Committed · Planning not started',
  stateUnknown: 'Workflow state unknown',
  progressUnknown: 'Progress unknown',
};

export const moved = (id: string, rank: number) => `${id} moved to global position ${rank}.`;
export const added = (id: string, rank: number) =>
  `${id} added to the roadmap at global position ${rank}.`;
export const unchangedText = (id: string, rank: number) =>
  `${id} is already at global position ${rank}. Nothing changed.`;

// ---- Lanes: independent pages over revision-bound cursors ----

/** The project of an epic ID (`GF-12` → `GF`). */
export const projectOf = (id: string) => id.slice(0, id.lastIndexOf('-'));

type Memo = Map<number, string>;
/** Cursors by lane and filter: the cursor that starts the page at each offset. */
const cursorMemo = new Map<string, Memo>();
const memoFor = (lane: RoadmapLane, project: string): Memo => {
  const key = `${lane}|${project}`;
  let m = cursorMemo.get(key);
  if (!m) cursorMemo.set(key, (m = new Map()));
  return m;
};
/** After the owner's own write every cursor is stale: walk instead of asking twice. */
const forgetCursors = () => cursorMemo.clear();

export interface LanePage {
  read: RoadmapRead;
  /** The offset of the first row shown (clamped to the last page). */
  offset: number;
  /** True when a stale cursor was refused and the lane walked back from the start. */
  restarted: boolean;
}

/** In-flight first-page reads, so the two lanes' first pages cost one request, not two. */
const firstPagesInFlight = new Map<string, Promise<RoadmapRead>>();
function firstPages(project: string, size: number): Promise<RoadmapRead> {
  const key = `${project}|${size}`;
  let p = firstPagesInFlight.get(key);
  if (!p) {
    p = apiClient['roadmap.get']({ query: { project, limit: size, candidate_limit: size } });
    const clear = () => firstPagesInFlight.delete(key);
    p.then(clear, clear);
    firstPagesInFlight.set(key, p);
  }
  return p;
}

/** A refused cursor: from another revision (`conflict`) or another filter (`validation`). */
function isStaleCursor(err: unknown): boolean {
  if (isConflict(err)) return true;
  if (err instanceof ApiError && err.code === 'validation') {
    const d = err.details ?? {};
    return 'cursor_project' in d || d.field === 'cursor' || d.field === 'candidate_cursor';
  }
  return false;
}

function laneOf(read: RoadmapRead, lane: RoadmapLane) {
  return lane === 'ranked' ? read.ranked : read.candidates;
}

/**
 * One lane's page at `offset`. Past the first page the other lane is read with
 * a limit of 1 and ignored, so paging one list never moves the other.
 */
export async function fetchLane(
  lane: RoadmapLane,
  project: string,
  offset: number,
  size: number,
): Promise<LanePage> {
  const memo = memoFor(lane, project);
  const read = (cursor: string | undefined, limit: number) =>
    apiClient['roadmap.get']({
      query:
        lane === 'ranked'
          ? { project, limit, candidate_limit: 1, ...(cursor ? { cursor } : {}) }
          : {
              project,
              limit: 1,
              candidate_limit: limit,
              ...(cursor ? { candidate_cursor: cursor } : {}),
            },
    });
  const finish = (r: RoadmapRead, at: number, restarted: boolean): LanePage => {
    const l = laneOf(r, lane);
    if (l.next_cursor) memo.set(at + l.rows.length, l.next_cursor);
    return { read: r, offset: at, restarted };
  };

  // Both lanes on their first page (every cold load, every refresh after a move) share one read.
  if (offset === 0) return finish(await firstPages(project, size), 0, false);
  let restarted = false;
  const known = memo.get(offset);
  if (known) {
    try {
      return finish(await read(known, size), offset, false);
    } catch (err) {
      if (!isStaleCursor(err)) throw err;
      restarted = true;
      memo.clear();
    }
  }
  // Walk from the first page in chunks of up to ROADMAP_PAGE_MAX to reach `offset`.
  let target = offset;
  for (let attempt = 0; attempt < 2; attempt++) {
    let pos = 0;
    let cursor: string | undefined;
    let ended = false;
    while (pos < target) {
      const l = laneOf(await read(cursor, Math.min(ROADMAP_PAGE_MAX, target - pos)), lane);
      if (!l.next_cursor) {
        // The list ends before `offset`: clamp to its last page and walk again.
        target = Math.floor(Math.max(0, l.total - 1) / size) * size;
        ended = true;
        break;
      }
      pos += l.rows.length;
      cursor = l.next_cursor;
      memo.set(pos, cursor);
    }
    if (ended) continue;
    return finish(await read(target === 0 ? undefined : memo.get(target), size), target, restarted);
  }
  return finish(await read(undefined, size), 0, restarted);
}

/** `per_page` (1–100, default 20): rows per page in each list. */
function pageSize(raw: string | null): number {
  const n = raw && /^\d+$/.test(raw) ? Number(raw) : ROADMAP_PAGE_DEFAULT;
  return Math.min(ROADMAP_PAGE_MAX, Math.max(1, n));
}

const laneKey = (lane: RoadmapLane, project: string, offset: number, size: number) =>
  [...queryKeys.family('work'), 'roadmap', lane, project, offset, size] as const;
const pickerKey = [...queryKeys.family('work'), 'roadmap', 'picker'] as const;
const roadmapKey = [...queryKeys.family('work'), 'roadmap'] as const;

// ---- Moves ----

type MoveKind = 'reorder' | 'promote';
/**
 * Which control keeps focus after the move: the same one on the moved row (its
 * Move menu button, its ID link, or the row itself), or a restored candidate's
 * Add to roadmap… after Undo of a promotion.
 */
type FocusControl = 'menu' | 'link' | 'row' | 'add';
/** A one-place move on a ranked row: up (earlier) or down (later) past the nearest visible row. */
type StepDir = 'up' | 'down';

interface MoveRequest {
  kind: MoveKind;
  epic_id: string;
  before_id?: string;
  after_id?: string;
  focus: FocusControl;
  /** Ranked rows the caller read, with the revision they were read at (the picker's order). */
  seen?: { revision: number; rows: readonly { id: string; rank: number }[] };
}

/** A whole global order the server handed back, with its revision. */
interface KnownOrder {
  revision: number;
  order: readonly string[];
}

/** The order before a move, from the order after it (for Undo's focus and announcement). */
function priorOrder(order: readonly string[], epic: string, fromRank: number | null): string[] {
  const rest = order.filter((id) => id !== epic);
  if (fromRank === null) return rest;
  rest.splice(fromRank - 1, 0, epic);
  return rest;
}

/**
 * An epic's global rank at `revision`, from a source read at exactly that
 * revision: a whole order the server returned, or rows read at it. Null when
 * none was; never a rank read at another revision.
 */
function rankAt(
  epic: string,
  revision: number,
  known: KnownOrder | null,
  ...reads: (
    { revision: number | undefined; rows: readonly { id: string; rank: number }[] } | undefined
  )[]
): number | null {
  if (known?.revision === revision) {
    const i = known.order.indexOf(epic);
    if (i >= 0) return i + 1;
  }
  for (const r of reads) {
    if (r?.revision !== revision) continue;
    const hit = r.rows.find((o) => o.id === epic);
    if (hit) return hit.rank;
  }
  return null;
}

/**
 * An epic's current global rank, read from the server: its project's ranked
 * list, a page of up to 100 at a time. Null when it isn't ranked or the order
 * changed while reading.
 */
async function locateRank(epic: string): Promise<number | null> {
  const project = projectOf(epic);
  let cursor: string | undefined;
  try {
    for (;;) {
      const r = await apiClient['roadmap.get']({
        query: {
          project,
          limit: ROADMAP_PAGE_MAX,
          candidate_limit: 1,
          ...(cursor ? { cursor } : {}),
        },
      });
      const hit = r.ranked.rows.find((o) => o.id === epic);
      if (hit) return hit.rank;
      if (!r.ranked.next_cursor) return null;
      cursor = r.ranked.next_cursor;
    }
  } catch {
    return null;
  }
}

/** The offset of the page that shows `epic`, in a lane filtered to `project`. */
function offsetFor(order: readonly string[], epic: string, project: string, size: number): number {
  const visible = project === 'all' ? order : order.filter((id) => projectOf(id) === project);
  const i = visible.indexOf(epic);
  return i < 0 ? 0 : Math.floor(i / size) * size;
}

// ---- The page ----

export function Roadmap() {
  const { scope, setScope } = useShell();
  const boot = useBootstrap();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const size = pageSize(params.get('per_page'));

  // `?project=` switches the scope, then drops out of the URL (as Agent files does).
  const rawProject = params.get('project');
  const fromUrl =
    rawProject === 'all' || (rawProject && PROJECT_KEY_RE.test(rawProject)) ? rawProject : null;
  useEffect(() => {
    if (!fromUrl) return;
    if (fromUrl !== scope) setScope(fromUrl);
    const next = new URLSearchParams(params);
    next.delete('project');
    const search = next.toString();
    void navigate({ search: search ? `?${search}` : '', hash: location.hash }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromUrl]);
  const project = fromUrl ?? scope;
  const projects = boot.data?.projects ?? [];

  // Each lane's offset, per filter: changing the filter starts both lists again.
  const [offsets, setOffsets] = useState({ project, ranked: 0, candidates: 0 });
  const rankedOffset = offsets.project === project ? offsets.ranked : 0;
  const candidateOffset = offsets.project === project ? offsets.candidates : 0;
  const setOffset = useCallback(
    (lane: RoadmapLane, offset: number) =>
      setOffsets((o) => ({
        ...(o.project === project ? o : { project, ranked: 0, candidates: 0 }),
        [lane]: offset,
      })),
    [project],
  );

  const ranked = useQuery({
    queryKey: laneKey('ranked', project, rankedOffset, size),
    queryFn: () => fetchLane('ranked', project, rankedOffset, size),
    placeholderData: keepPreviousData,
  });
  const candidates = useQuery({
    queryKey: laneKey('candidates', project, candidateOffset, size),
    queryFn: () => fetchLane('candidates', project, candidateOffset, size),
    placeholderData: keepPreviousData,
  });
  // A clamped page (the list got shorter) shows from `page.offset`; paging moves from there.

  const [live, setLive] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<{
    kind: MoveKind;
    epic: RoadmapRow | RoadmapCandidate;
    /** The revision the epic's row was read at. */
    revision: number | undefined;
  } | null>(null);
  const [pickerNotice, setPickerNotice] = useState<string | null>(null);
  const focusNext = useRef<{
    id: string;
    control: FocusControl;
    lane: RoadmapLane;
    /** When focus was asked for: a ranked row is only given up on after a read since then. */
    since: number;
  } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  /**
   * Ask for focus on a row's control once its lane has settled. A row that
   * isn't on the settled page falls back to its list's heading.
   */
  const wantFocus = useCallback(
    (id: string, control: FocusControl, lane: RoadmapLane = 'ranked') => {
      focusNext.current = { id, control, lane, since: Date.now() };
      setFocusTick((t) => t + 1);
    },
    [],
  );

  const revision = ranked.data?.read.revision;
  const rows = useMemo(() => ranked.data?.read.ranked.rows ?? [], [ranked.data]);
  const visibleIds = useMemo(() => rows.map((r) => r.id), [rows]);
  /**
   * The latest whole order the server returned (a move's result, or a refused
   * move's `current`): the authority for an epic's rank at that revision,
   * however few of its rows the page or the picker has loaded.
   */
  const [known, setKnown] = useState<KnownOrder | null>(null);

  // Keep focus on the moved row (or the row a refused move named) once it is on screen.
  const rankedSettling = ranked.isFetching || ranked.isPlaceholderData;
  const candidatesSettling = candidates.isFetching;
  useEffect(() => {
    const want = focusNext.current;
    if (!want || picker) return;
    const cand = want.lane === 'candidates';
    if (cand ? candidatesSettling : rankedSettling) return;
    const row = document.querySelector<HTMLElement>(
      cand ? `[data-roadmap-candidate="${want.id}"]` : `[data-roadmap-row="${want.id}"]`,
    );
    // Not on the page yet: wait for a ranked read made after the request before giving up on it.
    if (!row && !cand && ranked.dataUpdatedAt < want.since) return;
    const control = row?.querySelector<HTMLElement>(`[data-control="${want.control}"]`);
    // A row not on the settled page: its list's heading, never the page body.
    (control ?? row ?? document.getElementById(cand ? 'rm-cand-h' : 'rm-ranked-h'))?.focus();
    focusNext.current = null;
  }, [
    ranked.data,
    ranked.dataUpdatedAt,
    candidates.data,
    rankedSettling,
    candidatesSettling,
    picker,
    focusTick,
  ]);

  /**
   * Re-read after a refused move. An open picker starts over from its first page, inside
   * the busy window: a reset after it would wipe the order the owner retries from (DKT-755).
   */
  const refresh = useCallback(async () => {
    forgetCursors();
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: roadmapKey,
        predicate: (q) => q.queryKey[pickerKey.length - 1] !== 'picker',
      }),
      queryClient.resetQueries({ queryKey: pickerKey }),
    ]);
  }, [queryClient]);

  const undo = useCallback(
    async (
      result: RoadmapMutationResult,
      req: MoveRequest,
      candidatesAt: number,
      fromRank: number | null,
    ) => {
      // Refresh and announce here without waiting on unrelated queries' refetches (DKT-326).
      const ok = await undoMutation(result.mutation_id!, { background: true });
      forgetCursors();
      if (!ok) {
        await queryClient.invalidateQueries({ queryKey: roadmapKey });
        return;
      }
      if (req.kind === 'promote') {
        await queryClient.invalidateQueries({ queryKey: roadmapKey });
        // Back in the candidates: show the page it was promoted from and focus its Add control.
        setOffset('candidates', candidatesAt);
        wantFocus(req.epic_id, 'add', 'candidates');
        setLive(`Undone. ${req.epic_id} is back in the candidates.`);
        return;
      }
      // Undo restores the order the move was made on. With no source read at that
      // revision, ask the server where the epic is now rather than guess.
      const rank = fromRank ?? (await locateRank(req.epic_id));
      // Turn to the page first, so the refresh reads that page and not the one left behind.
      flushSync(() => {
        if (rank !== null) {
          const before = priorOrder(result.order, req.epic_id, rank);
          setOffset('ranked', offsetFor(before, req.epic_id, project, size));
        }
        wantFocus(req.epic_id, req.focus);
        setLive(
          rank === null
            ? `Undone. ${req.epic_id} is back where it was.`
            : `Undone. ${req.epic_id} is back at global position ${rank}.`,
        );
      });
      await queryClient.invalidateQueries({ queryKey: roadmapKey });
    },
    [project, queryClient, setOffset, size, wantFocus],
  );

  const runMove = useCallback(
    async (req: MoveRequest): Promise<'done' | 'conflict' | 'failed'> => {
      if (revision === undefined || busy) return 'failed';
      const candidatesAt = candidateOffset;
      // The rank Undo restores: the epic's rank in the order this move is checked against.
      const fromRank =
        req.kind === 'reorder'
          ? rankAt(req.epic_id, revision, known, { revision, rows }, req.seen)
          : null;
      setBusy(true);
      setNotice(null);
      const body = {
        expected_revision: revision,
        epic_id: req.epic_id,
        ...(req.before_id ? { before_id: req.before_id } : {}),
        ...(req.after_id ? { after_id: req.after_id } : {}),
      };
      try {
        const result =
          req.kind === 'reorder'
            ? await apiClient['roadmap.reorder']({ body })
            : await apiClient['roadmap.promote']({ body });
        setKnown({ revision: result.revision, order: result.order });
        if (result.unchanged) {
          const text = unchangedText(result.epic_id, result.rank);
          setLive(text);
          toasts.show(text);
          wantFocus(req.epic_id, req.focus);
          return 'done';
        }
        const text =
          req.kind === 'reorder'
            ? moved(result.epic_id, result.rank)
            : added(result.epic_id, result.rank);
        const warned =
          result.warnings && result.warnings.length > 0
            ? `${text} ${result.warnings.map((w) => `! ${w}`).join(' ')}`
            : text;
        forgetCursors();
        // Turn to the page first, so the refresh reads that page and not the one left behind.
        flushSync(() => {
          setOffset('ranked', offsetFor(result.order, result.epic_id, project, size));
          wantFocus(result.epic_id, req.focus);
        });
        setLive(text);
        toasts.show(
          warned,
          result.mutation_id
            ? { onUndo: () => void undo(result, req, candidatesAt, fromRank) }
            : {},
        );
        await queryClient.invalidateQueries({ queryKey: roadmapKey });
        return 'done';
      } catch (err) {
        // Stale revision, or the candidate was ranked meanwhile: show the current order, keep the choice.
        const conflict = isConflict(err);
        const current = conflict ? (err.current as Partial<KnownOrder> | undefined) : undefined;
        if (typeof current?.revision === 'number' && Array.isArray(current.order)) {
          setKnown({ revision: current.revision, order: current.order });
        }
        const message = conflict
          ? ROADMAP_COPY.conflict
          : err instanceof ApiError
            ? `${err.message} The current order is shown.`
            : 'The move failed. Try again.';
        setNotice(message);
        setLive(message);
        // An open picker says so at once; the order it shows refreshes below.
        setPickerNotice(ROADMAP_COPY.conflict);
        wantFocus(req.epic_id, req.focus);
        await refresh();
        return conflict ? 'conflict' : 'failed';
      } finally {
        setBusy(false);
      }
    },
    [
      busy,
      candidateOffset,
      known,
      project,
      queryClient,
      refresh,
      revision,
      rows,
      setOffset,
      size,
      undo,
      wantFocus,
    ],
  );

  /** A neighbour read failed because the order changed: say so and show the current order. */
  const neighbourChanged = useCallback(
    async (row: RoadmapRow, focus: FocusControl) => {
      setNotice(ROADMAP_COPY.conflict);
      setLive(ROADMAP_COPY.conflict);
      wantFocus(row.id, focus);
      await refresh();
    },
    [refresh, wantFocus],
  );

  /**
   * Move up or down: past the nearest visible row, a global anchor. A page's
   * first or last row reads its neighbour from the page before or after.
   */
  const step = useCallback(
    async (row: RoadmapRow, dir: StepDir, page: LanePage, i: number, focus: FocusControl) => {
      const near = page.read.ranked.rows[dir === 'up' ? i - 1 : i + 1];
      let id = near?.id ?? null;
      if (!id) {
        try {
          id =
            dir === 'up'
              ? await neighbour(project, page.offset - 1)
              : await neighbour(project, page.offset + i + 1, page.read.ranked.next_cursor);
        } catch {
          await neighbourChanged(row, focus);
          return;
        }
      }
      if (!id) return;
      await runMove({
        kind: 'reorder',
        epic_id: row.id,
        ...(dir === 'up' ? { before_id: id } : { after_id: id }),
        focus,
      });
    },
    [neighbourChanged, project, runMove],
  );

  /** Move to top: before the epic at global position 1, whichever project it is in. */
  const toTop = useCallback(
    async (row: RoadmapRow, page: LanePage, focus: FocusControl) => {
      let first: string | null =
        project === 'all' && page.offset === 0 ? (page.read.ranked.rows[0]?.id ?? null) : null;
      if (!first) {
        try {
          first = await neighbour('all', 0);
        } catch {
          await neighbourChanged(row, focus);
          return;
        }
      }
      if (!first || first === row.id) return;
      await runMove({ kind: 'reorder', epic_id: row.id, before_id: first, focus });
    },
    [neighbourChanged, project, runMove],
  );

  const pointer = useRoadmapPointer({
    enabled: !busy && revision !== undefined,
    visibleRanked: visibleIds,
    onMove: (m: PointerMove) => void runMove({ ...m, focus: 'row' }),
  });

  const read = ranked.data?.read;
  const paused = projects.filter((p) => p.paused);
  const filterId = useId();

  return (
    <div className="roadmap" data-roadmap={project}>
      <div className="rm-head">
        <h1>Roadmap</h1>
        <div className="rm-filter">
          <label htmlFor={filterId}>Project</label>
          <select id={filterId} value={project} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All projects</option>
            {projects.map((p) => (
              <option key={p.key} value={p.key}>
                {p.short_name} ({p.key}){p.paused ? ' · Paused' : ''}
              </option>
            ))}
          </select>
          <span className="rm-scopechip" data-roadmap-scope={project}>
            {project === 'all'
              ? 'One order across every project'
              : `Showing ${project} only · positions stay global`}
          </span>
        </div>
      </div>
      <p className="rm-lede muted">
        The order you want committed epics started in. It is an order, not a timeline: no dates.
        Only you change it; agents read it.
      </p>
      <p className="rm-help muted" data-roadmap-help="">
        {ROADMAP_COPY.help}
      </p>

      {read && <NextToStart next={read.next_to_start} />}

      {(project === 'all' ? paused : paused.filter((p) => p.key === project)).map((p) => (
        <Callout key={p.key} tone="warn" className="rm-paused">
          <span data-roadmap-paused={p.key}>
            {p.short_name} ({p.key}) is paused: agents don’t start its work. You can still change
            its epics’ positions.
          </span>
        </Callout>
      ))}

      <p className="sr" role="status" aria-live="polite" data-roadmap-live="">
        {live}
      </p>
      {notice && (
        <Callout tone="warn" role="status" className="rm-notice">
          <span data-roadmap-notice="">{notice}</span>
        </Callout>
      )}

      <section className="rm-lane" aria-labelledby="rm-ranked-h" data-roadmap-lane="ranked">
        <h2 id="rm-ranked-h" tabIndex={-1}>
          Committed · <span data-roadmap-total="ranked">{read ? read.ranked.total : '…'}</span>
        </h2>
        <LaneBody query={ranked}>
          {(page) => (
            <>
              {page.restarted && <p className="rm-stale muted">{ROADMAP_COPY.stalePage}</p>}
              {page.read.ranked.rows.length === 0 ? (
                <p className="rm-empty muted" data-roadmap-empty="ranked">
                  {ROADMAP_COPY.emptyRanked}
                </p>
              ) : (
                <ol
                  className={`rm-list${pointer.dragging ? ' rm-dragging' : ''}`}
                  aria-label="Committed epics in global order"
                >
                  {page.read.ranked.rows.map((row, i) => (
                    <RankedRow
                      key={row.id}
                      row={row}
                      first={page.offset + i === 0}
                      last={page.offset + i === page.read.ranked.total - 1}
                      busy={busy}
                      pointer={pointer}
                      onStep={(dir, focus) => void step(row, dir, page, i, focus)}
                      onTop={(focus) => void toTop(row, page, focus)}
                      onPick={() => {
                        setPickerNotice(null);
                        setPicker({ kind: 'reorder', epic: row, revision });
                      }}
                      onUnavailable={setLive}
                    />
                  ))}
                </ol>
              )}
              {pointer.dragging && (
                <div className="rm-endslot" {...pointer.endTargetProps()} data-roadmap-endslot="">
                  {pointer.dragging.lane === 'candidates'
                    ? 'Drop here to add it at the end of the roadmap'
                    : 'Drop here to move it after the last row shown'}
                </div>
              )}
              <Pager
                lane="ranked"
                label="Committed"
                offset={page.offset}
                shown={page.read.ranked.rows.length}
                total={page.read.ranked.total}
                hasNext={!!page.read.ranked.next_cursor}
                size={size}
                onPage={(o) => setOffset('ranked', o)}
              />
            </>
          )}
        </LaneBody>
      </section>

      <section className="rm-lane" aria-labelledby="rm-cand-h" data-roadmap-lane="candidates">
        <h2 id="rm-cand-h" tabIndex={-1}>
          Candidates ·{' '}
          <span data-roadmap-total="candidates">
            {candidates.data ? candidates.data.read.candidates.total : '…'}
          </span>
        </h2>
        <p className="muted rm-sub">
          Inbox epics, not on the roadmap. Adding one leaves it in Inbox.
        </p>
        <LaneBody query={candidates}>
          {(page) => (
            <>
              {page.restarted && <p className="rm-stale muted">{ROADMAP_COPY.stalePage}</p>}
              {page.read.candidates.rows.length === 0 ? (
                <p className="rm-empty muted" data-roadmap-empty="candidates">
                  {ROADMAP_COPY.emptyCandidates}
                </p>
              ) : (
                <ul className="rm-cands" aria-label="Candidates: Inbox epics not on the roadmap">
                  {page.read.candidates.rows.map((c) => (
                    <li key={c.id} className="rm-cand" data-roadmap-candidate={c.id} tabIndex={-1}>
                      <span
                        className="rm-handle"
                        data-control="handle"
                        role="img"
                        aria-label={`Drag ${c.id} into the order`}
                        title="Drag into the order, or use Add to roadmap…"
                        {...pointer.handleProps(c.id, 'candidates')}
                      >
                        ⠿
                      </span>
                      <span className="rm-key">{c.project}</span>
                      <Link to={paths.item(c.id)} className="mono">
                        {c.id}
                      </Link>
                      <span className="rm-title">{c.title}</span>
                      {c.headline && (
                        <div className="rm-meta rm-cand-headline">
                          <EpicHeadline size="row" layout="inline" headline={c.headline} />
                        </div>
                      )}
                      <Button
                        size="sm"
                        data-control="add"
                        aria-disabled={busy || undefined}
                        onClick={() => {
                          if (busy) return;
                          setPickerNotice(null);
                          setPicker({ kind: 'promote', epic: c, revision });
                        }}
                      >
                        Add to roadmap…
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Pager
                lane="candidates"
                label="Candidates"
                offset={page.offset}
                shown={page.read.candidates.rows.length}
                total={page.read.candidates.total}
                hasNext={!!page.read.candidates.next_cursor}
                size={size}
                onPage={(o) => setOffset('candidates', o)}
              />
            </>
          )}
        </LaneBody>
      </section>

      {picker && (
        <MoveDialog
          kind={picker.kind}
          epic={picker.epic}
          busy={busy}
          notice={pickerNotice}
          knownRank={
            // The newest order at hand: a refused move's order is newer than the page until it refreshes.
            picker.kind === 'reorder' && revision !== undefined
              ? rankAt(
                  picker.epic.id,
                  Math.max(revision, known?.revision ?? 0),
                  known,
                  { revision, rows },
                  {
                    revision: picker.revision,
                    rows: [picker.epic as RoadmapRow],
                  },
                )
              : null
          }
          onClose={() => setPicker(null)}
          onSubmit={async (choice, order, orderRevision) => {
            const anchor = anchorFor(picker.kind, picker.epic.id, choice, order);
            if (!anchor) return;
            // Undo's rank comes from a source read at the revision the move is sent at
            // (runMove), never from the row as the dialog first opened it.
            const outcome = await runMove({
              kind: picker.kind,
              epic_id: picker.epic.id,
              ...anchor,
              focus: 'menu',
              ...(orderRevision !== undefined
                ? { seen: { revision: orderRevision, rows: order } }
                : {}),
            });
            // A refused move already re-read the picker's order (refresh, DKT-755).
            if (outcome === 'done') setPicker(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * The visible row at `index` of a filtered lane that is not on this page: the
 * neighbour of a page's first or last row. `cursor` (the page's next cursor)
 * reads the row after the page directly; otherwise the lane walks to it.
 */
async function neighbour(
  project: string,
  index: number,
  cursor?: string | null,
): Promise<string | null> {
  if (index < 0) return null;
  if (cursor) {
    const r = await apiClient['roadmap.get']({
      query: { project, cursor, limit: 1, candidate_limit: 1 },
    });
    return r.ranked.rows[0]?.id ?? null;
  }
  const page = await fetchLane('ranked', project, index, 1);
  if (page.restarted || page.offset !== index) throw new Error('The order changed.');
  return page.read.ranked.rows[0]?.id ?? null;
}

/** The global anchor for "place at the position of `choice`" (or `end`). */
export function anchorFor(
  kind: MoveKind,
  epic: string,
  choice: string,
  order: readonly { id: string; rank: number }[],
): { before_id?: string; after_id?: string } | null {
  if (choice === END) return kind === 'promote' ? {} : null;
  const target = order.find((o) => o.id === choice);
  if (!target || choice === epic) return null;
  if (kind === 'promote') return { before_id: target.id };
  const self = order.find((o) => o.id === epic);
  // Moving later takes the target's place by going after it; moving earlier, before it.
  return self && self.rank < target.rank ? { after_id: target.id } : { before_id: target.id };
}

/** An epic's global rank in an order the picker read, or null when that part isn't loaded. */
function currentRank(order: readonly { id: string; rank: number }[], epic: string): number | null {
  return order.find((o) => o.id === epic)?.rank ?? null;
}

const END = '__end';

// ---- Pieces ----

function LaneBody({
  query,
  children,
}: {
  query: { data?: LanePage; error: unknown; isError: boolean; refetch: () => unknown };
  children: (page: LanePage) => ReactNode;
}) {
  if (query.isError && !query.data) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!query.data) return <Skeleton lines={3} />;
  return <>{children(query.data)}</>;
}

function NextToStart({ next }: { next: RoadmapRead['next_to_start'] }) {
  return (
    <p className="rm-next" data-roadmap-next={next ? next.id : 'none'}>
      <span className="rm-next-label">Next to start</span>
      {next ? (
        <>
          <Link to={paths.item(next.id)}>{next.id}</Link>
          {` · global position ${next.rank} · ${next.reason}`}
        </>
      ) : (
        <>None. {NEXT_TO_START_NONE}</>
      )}
    </p>
  );
}

const PHASES: Record<string, string> = {
  inbox: 'Inbox',
  planning: 'Planning',
  build: 'Build',
  release: 'Release',
  closed: 'Closed',
};

/** Phase, step and who acts next, in words; unknown is said, never guessed. */
export function workflowText(row: RoadmapRow): string {
  if (row.status === 'inbox') return ROADMAP_COPY.promoted;
  const ws = row.workflow_state;
  if (!ws || row.unknown.includes('workflow_state')) return ROADMAP_COPY.stateUnknown;
  const parts = [PHASES[ws.phase] ?? ws.phase];
  if (ws.substatus) parts.push(ws.substatus.replace(/_/g, ' '));
  if (ws.next_owner) parts.push(`${ws.next_owner} next`);
  return parts.join(' · ');
}

function producerText(p: RoadmapRow['producer']): string {
  switch (p.state) {
    case 'none':
      return 'No producer yet';
    case 'recorded':
      return `Producer: ${p.label ?? 'recorded'}`;
    case 'epic_lead':
      return `Producer: ${p.label ?? 'an agent'} (epic lead)`;
    case 'ticket_run':
      return `Producer: ${p.label ?? 'an agent'} (on a ticket run)`;
  }
}

function Progress({ row }: { row: RoadmapRow }) {
  if (row.unknown.includes('progress')) {
    return <span className="rm-progress">{ROADMAP_COPY.progressUnknown}</span>;
  }
  const { done, total, active, blocked } = row.progress;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const extra = [
    active > 0 ? `${active} in progress` : null,
    blocked > 0 ? `${blocked} blocked` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="rm-progress">
      <span className="rm-bar" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </span>
      {`${done}/${total} tickets done`}
      {extra ? ` · ${extra}` : ''}
    </span>
  );
}

function Blockers({ row }: { row: RoadmapRow }) {
  const direct = row.blockers;
  const derived = row.derived_blockers ?? { total: 0, items: [] };
  const total = direct.total + derived.total;
  if (total === 0) return <span className="rm-blockers">{ROADMAP_COPY.noBlockers}</span>;
  return (
    <span className="rm-blockers" data-roadmap-blockers={total}>
      Waits on:{' '}
      {direct.items.map((b, i) => (
        <span key={`${b.id}-direct`}>
          {i > 0 && ', '}
          <Link to={paths.item(b.id)} className="mono">
            {b.id}
          </Link>
          <span className="muted">{` (until ${b.satisfied_when})`}</span>
        </span>
      ))}
      {derived.items.map((b, i) => (
        <span key={`${b.id}-derived`}>
          {(direct.items.length > 0 || i > 0) && ', '}
          <Link
            to={
              b.id.startsWith('no-epic:')
                ? paths.noEpic(b.id.slice('no-epic:'.length))
                : paths.item(b.id)
            }
            className="mono"
          >
            {b.title}
          </Link>
          <span className="muted">{` (through ticket links: ${b.ticket_pairs.map((pair) => `${pair.from} → ${pair.to}`).join(', ')})`}</span>
        </span>
      ))}
      {total > direct.items.length + derived.items.length &&
        ` and ${total - direct.items.length - derived.items.length} more`}
    </span>
  );
}

/** Which entry of a row's Move menu. */
type MenuEntry = 'top' | 'up' | 'down' | 'position';

/**
 * A ranked row's one compact Move control (DKT-323; ARIA menu button): a
 * button named "Move GF-1" with `aria-haspopup="menu"` and a `menu` of Move
 * to top, Move up, Move down and Move to position…. Enter, Space or Down
 * opens it on the first entry (Up: the last); Up, Down, Home and End move;
 * Enter or Space chooses; Escape closes it and returns to the button; Tab or a
 * click outside closes it. An unavailable entry stays focusable with
 * `aria-disabled` and says why in text. Choosing an entry closes the menu and
 * puts focus back on the button before the move, so focus stays on the row.
 */
function MoveMenu({
  id,
  busyReason,
  reasons,
  onChoose,
}: {
  id: string;
  busyReason: string | null;
  reasons: Record<MenuEntry, string | null>;
  onChoose: (entry: MenuEntry) => void;
}) {
  const [open, setOpen] = useState<false | 'first' | 'last'>(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const reasonId = useId();
  const items = () =>
    Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    const all = items();
    (open === 'last' ? all[all.length - 1] : all[0])?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };
  const choose = (entry: MenuEntry) => {
    if (reasons[entry]) return;
    flushSync(() => setOpen(false));
    button.current?.focus();
    onChoose(entry);
  };
  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || busyReason) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(e.key === 'ArrowUp' ? 'last' : 'first');
    }
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (to: number) => {
      e.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    };
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (e.key === 'Tab') close(false);
  };
  const entries: [MenuEntry, string][] = [
    ['top', 'Move to top'],
    ['up', 'Move up'],
    ['down', 'Move down'],
    ['position', 'Move to position…'],
  ];

  return (
    <span className="rm-menuwrap">
      <Button
        ref={button}
        size="sm"
        className="rm-movebtn"
        data-control="menu"
        aria-label={`Move ${id}`}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? menuId : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        aria-disabled={busyReason ? true : undefined}
        aria-describedby={busyReason ? reasonId : undefined}
        title={busyReason ?? undefined}
        onClick={() => {
          if (busyReason) return;
          if (open) close(false);
          else setOpen('first');
        }}
        onKeyDown={onButtonKey}
      >
        Move
        <Icon name="chev" small />
      </Button>
      {busyReason && (
        <span id={reasonId} className="sr">
          {busyReason}
        </span>
      )}
      {open && (
        <div
          ref={menu}
          id={menuId}
          className="menu rm-menu"
          role="menu"
          aria-label={`Move ${id}`}
          onKeyDown={onMenuKey}
        >
          {entries.map(([entry, label]) => (
            <button
              key={entry}
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-move={entry}
              aria-disabled={reasons[entry] ? true : undefined}
              aria-describedby={reasons[entry] ? `${reasonId}-${entry}` : undefined}
              title={reasons[entry] ?? undefined}
              onClick={() => choose(entry)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {/* Outside the menu: a menu owns only its entries. */}
      {open &&
        entries.map(([entry]) =>
          reasons[entry] ? (
            <span key={entry} id={`${reasonId}-${entry}`} className="sr">
              {reasons[entry]}
            </span>
          ) : null,
        )}
    </span>
  );
}

function RankedRow({
  row,
  first,
  last,
  busy,
  pointer,
  onStep,
  onTop,
  onPick,
  onUnavailable,
}: {
  row: RoadmapRow;
  first: boolean;
  last: boolean;
  busy: boolean;
  pointer: ReturnType<typeof useRoadmapPointer>;
  onStep: (dir: StepDir, focus: FocusControl) => void;
  onTop: (focus: FocusControl) => void;
  onPick: () => void;
  /** Say, politely, why a shortcut did nothing. */
  onUnavailable: (reason: string) => void;
}) {
  const busyReason = busy ? 'A move is being saved.' : null;
  const reasons: Record<MenuEntry, string | null> = {
    top: busyReason ?? (row.rank === 1 ? `${row.id} is already at global position 1.` : null),
    up:
      busyReason ??
      (first
        ? `${row.id} is first in this view. Use Move to position… to place it among other projects.`
        : null),
    down:
      busyReason ??
      (last
        ? `${row.id} is last in this view. Use Move to position… to place it among other projects.`
        : null),
    position: busyReason,
  };
  /** Alt+Up and Alt+Down on the focused row (any control in it, or the row itself). */
  const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const target = e.target as HTMLElement;
    if (target.closest('[role="menu"]')) return;
    e.preventDefault();
    const dir: StepDir = e.key === 'ArrowUp' ? 'up' : 'down';
    const reason = reasons[dir];
    if (reason) {
      onUnavailable(reason);
      return;
    }
    const used = target.closest('[data-control]')?.getAttribute('data-control');
    onStep(dir, used === 'menu' || used === 'link' ? used : 'row');
  };
  return (
    <li
      className="rm-row"
      data-roadmap-row={row.id}
      data-rank={row.rank}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      {...pointer.rowTargetProps(row.id)}
    >
      <span
        className="rm-handle"
        data-control="handle"
        role="img"
        aria-label={`Drag ${row.id} to reorder`}
        title="Drag to reorder, or use the Move menu"
        {...pointer.handleProps(row.id, 'ranked')}
      >
        ⠿
      </span>
      <span className="rm-rank" title={`Global position ${row.rank}`}>
        <span className="sr">Global position </span>
        {row.rank}
      </span>
      <div className="rm-main">
        <div className="rm-line">
          <span className="rm-key">{row.project}</span>
          <Link to={paths.item(row.id)} className="mono" data-control="link">
            {row.id}
          </Link>
          <span className="rm-title">{row.title}</span>
        </div>
        <div className="rm-meta">
          {row.headline ? (
            <EpicHeadline size="row" layout="inline" headline={row.headline} />
          ) : (
            <>
              <span
                className="rm-state"
                data-roadmap-state={row.unknown.includes('workflow_state') ? 'unknown' : 'known'}
              >
                {workflowText(row)}
              </span>
              <Blockers row={row} />
              {row.stalled && (
                <span className="chip c-bad" data-roadmap-stalled="">
                  {row.stalled}
                </span>
              )}
            </>
          )}
          <Progress row={row} />
          <span className="rm-producer">{producerText(row.producer)}</span>
          {row.paused && (
            <span className="chip c-warn" data-roadmap-row-paused="">
              {row.held ? 'Paused · status pinned by you' : 'Paused · project paused'}
            </span>
          )}
        </div>
      </div>
      <div className="rm-actions">
        <MoveMenu
          id={row.id}
          busyReason={busyReason}
          reasons={reasons}
          onChoose={(entry) => {
            if (entry === 'position') onPick();
            else if (entry === 'top') onTop('menu');
            else onStep(entry, 'menu');
          }}
        />
      </div>
    </li>
  );
}

function Pager({
  lane,
  label,
  offset,
  shown,
  total,
  hasNext,
  size,
  onPage,
}: {
  lane: RoadmapLane;
  label: string;
  offset: number;
  shown: number;
  total: number;
  hasNext: boolean;
  size: number;
  onPage: (offset: number) => void;
}) {
  if (total <= shown && offset === 0) return null;
  const prevReason = offset === 0 ? 'This is the first page.' : null;
  const nextReason = hasNext ? null : 'This is the last page.';
  return (
    <nav className="rm-pager" aria-label={`${label} pages`} data-roadmap-pager={lane}>
      <span className="muted">
        {shown === 0 ? `None of ${total}` : `${offset + 1}–${offset + shown} of ${total}`}
      </span>
      <PagerButton
        label={`Previous ${label.toLowerCase()} page`}
        text="Previous"
        reason={prevReason}
        onClick={() => onPage(Math.max(0, offset - size))}
      />
      <PagerButton
        label={`Next ${label.toLowerCase()} page`}
        text="Next"
        reason={nextReason}
        onClick={() => onPage(offset + size)}
      />
    </nav>
  );
}

function PagerButton({
  label,
  text,
  reason,
  onClick,
}: {
  label: string;
  text: string;
  reason: string | null;
  onClick: () => void;
}) {
  const id = useId();
  return (
    <>
      <Button
        size="sm"
        aria-label={label}
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? id : undefined}
        onClick={() => {
          if (!reason) onClick();
        }}
      >
        {text}
      </Button>
      {reason && (
        <span id={id} className="sr">
          {reason}
        </span>
      )}
    </>
  );
}

/**
 * The destination picker: place an epic at any global position, across
 * projects and past the page, by keyboard. It lists the whole global order
 * (100 positions at a time). After a refused move it shows the current order
 * and keeps the choice, so the owner retries from the current revision.
 */
function MoveDialog({
  kind,
  epic,
  busy,
  notice,
  knownRank,
  onClose,
  onSubmit,
}: {
  kind: MoveKind;
  epic: RoadmapRow | RoadmapCandidate;
  busy: boolean;
  notice: string | null;
  /** The epic's rank in the page's current order, when known beyond the rows loaded here. */
  knownRank: number | null;
  onClose: () => void;
  onSubmit: (
    choice: string,
    order: { id: string; rank: number }[],
    revision: number | undefined,
  ) => Promise<void>;
}) {
  const [choice, setChoice] = useState('');
  const selectId = useId();
  const order = useInfiniteQuery({
    queryKey: pickerKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiClient['roadmap.get']({
        query: {
          project: 'all',
          limit: ROADMAP_PAGE_MAX,
          candidate_limit: 1,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    getNextPageParam: (last) => last.ranked.next_cursor ?? undefined,
  });
  const all = useMemo(() => (order.data?.pages ?? []).flatMap((p) => p.ranked.rows), [order.data]);
  const total = order.data?.pages[0]?.ranked.total ?? 0;
  const title = kind === 'reorder' ? `Move ${epic.id}` : `Add ${epic.id} to the roadmap`;
  // After a refused move the order is re-read: say where the epic is now, not where it was.
  const selfRank = kind === 'reorder' ? (currentRank(all, epic.id) ?? knownRank) : null;
  const anchor = choice ? anchorFor(kind, epic.id, choice, all) : null;
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <DialogCancel onClick={onClose}>Cancel</DialogCancel>
          <Button
            variant="primary"
            data-roadmap-submit=""
            aria-disabled={!anchor || busy ? true : undefined}
            onClick={() => {
              if (anchor && !busy) void onSubmit(choice, all, order.data?.pages[0]?.revision);
            }}
          >
            {kind === 'reorder' ? 'Move here' : 'Add here'}
          </Button>
        </>
      }
    >
      <p className="muted rm-dlg-lede">
        {epic.id} · {epic.title}
        {kind === 'promote'
          ? ' · Inbox, not on the roadmap'
          : selfRank !== null
            ? ` · now at global position ${selfRank}`
            : ''}
      </p>
      {notice && (
        <Callout tone="warn" role="status">
          <span data-roadmap-picker-notice="">{notice}</span>
        </Callout>
      )}
      {order.isError ? (
        <ErrorState error={order.error} onRetry={() => void order.refetch()} />
      ) : (
        <div className="field">
          <label htmlFor={selectId}>Global position (all projects)</label>
          <select
            id={selectId}
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            data-roadmap-destination=""
          >
            <option value="" disabled>
              {order.isPending ? 'Loading the order…' : 'Choose a position'}
            </option>
            {all.map((o) => (
              <option key={o.id} value={o.id} disabled={o.id === epic.id}>
                {o.id === epic.id
                  ? `${o.rank} · ${o.id} (its current position)`
                  : `${o.rank} · take ${o.id}’s place · ${o.title}`}
              </option>
            ))}
            {kind === 'promote' && !order.isPending && !order.hasNextPage && (
              <option value={END}>{`${total + 1} · the end of the roadmap`}</option>
            )}
          </select>
          {order.hasNextPage && (
            <Button
              size="sm"
              onClick={() => void order.fetchNextPage()}
              aria-disabled={order.isFetchingNextPage || undefined}
            >
              Show more positions ({all.length} of {total} loaded)
            </Button>
          )}
        </div>
      )}
    </Dialog>
  );
}
