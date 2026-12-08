/**
 * The Roadmap's pointer drag (DKT-292, FR-006; UI_SPEC §6.1f). The page
 * (`Roadmap.tsx`) renders a drag handle on every row and an insertion slot
 * before each ranked row, and spreads the props this hook returns onto them.
 * Dragging is an *addition*: every pointer gesture is the same move the
 * keyboard buttons make, so a drop calls `move` with a request the page
 * already knows how to send (with the roadmap revision it was read at),
 * announce, focus and offer Undo for. The hook never talks to the server.
 *
 * Where a drop lands, from the pointer's position:
 * - an insertion slot, or the upper half of a ranked row → just before that row;
 * - the lower half of a ranked row → just after it;
 * - the committed list's empty space below its last row, on the last page →
 *   the end: a candidate is promoted with no anchor, a ranked row goes after
 *   the last row. With more pages the end isn't known, so nothing moves.
 * Every anchor is a *global* neighbour (a row's id), so a project filter never
 * changes what a drop means. A ranked row can't leave the committed list and
 * a drop on the epic itself moves nothing. Escape, a lost pointer or a drop
 * elsewhere cancels, in words.
 *
 * The listeners live on `window` for the length of one drag, so a pointer that
 * leaves the handle (touch captures to it) keeps working, and the hit test
 * reads the element under the pointer rather than trusting the event target.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react';
import type { RoadmapCandidate, RoadmapRow } from '@docket/shared';

/** Which list a dragged epic comes from. */
export type RoadmapLane = 'ranked' | 'candidates';

/** One global neighbour: exactly one anchor, or none to append (promote only). */
export interface RoadmapPlacement {
  before_id?: string;
  after_id?: string;
}

/** The move a drop asks for: the same request a keyboard gesture sends. */
export interface RoadmapMoveRequest {
  lane: RoadmapLane;
  epicId: string;
  placement: RoadmapPlacement;
}

/** An insertion slot: just before a ranked row, or at the end of the visible order. */
export type RoadmapSlot = { kind: 'before'; id: string } | { kind: 'end' };

export interface RoadmapPointerInput {
  /** Rows and candidates on the current pages, in order; ranks are global. */
  ranked: readonly RoadmapRow[];
  candidates: readonly RoadmapCandidate[];
  /** True on the last ranked page, so the end slot is a real end of the order. */
  rankedComplete: boolean;
  /** Commit a move through the page's one owner path (revision, announce, focus, Undo). */
  move: (request: RoadmapMoveRequest) => Promise<void>;
  /** Say something in the page's polite live region. */
  announce: (message: string) => void;
}

export interface RoadmapPointer {
  /** True when handles drag and slots take drops. */
  enabled: boolean;
  /** Said to every reader of a handle: how dragging works, and what to use instead. */
  unavailableReason: string;
  /** The epic being dragged, if any. */
  draggingId: string | null;
  /** The slot a drag is over, if any. */
  activeSlot: RoadmapSlot | null;
  /** Spread on a row's drag handle. */
  handleProps: (lane: RoadmapLane, id: string) => HTMLAttributes<HTMLElement>;
  /** Spread on an insertion slot. */
  slotProps: (slot: RoadmapSlot) => HTMLAttributes<HTMLElement>;
}

export const POINTER_HINT =
  'Drag with a pointer, or use Move earlier, Move later, Move to or Add to roadmap.';

/** How far a pointer travels before a press becomes a drag, so a click stays a click. */
const DRAG_SLOP_PX = 4;
/** Within this distance of the viewport's top or bottom a drag scrolls the page. */
const EDGE_PX = 56;
const SCROLL_STEP_PX = 14;

/** Where a drag would land, and how to show it. */
interface Target {
  placement: RoadmapPlacement | null;
  slot: RoadmapSlot | null;
  /** The row to mark, and on which edge. */
  mark: { el: Element; edge: 'before' | 'after' } | null;
  /** Why this spot takes nothing, when it doesn't. */
  refusal?: string;
}

interface Drag {
  lane: RoadmapLane;
  id: string;
  handle: HTMLElement;
  page: HTMLElement | null;
  startX: number;
  startY: number;
  started: boolean;
  target: Target | null;
  /** The page as it was when the drag began. */
  seen: string;
  x: number;
  y: number;
  frame: number | null;
}

const MARK = 'data-roadmap-drop';

/** What is on the page, in order, with global ranks: if it changes mid-drag the drop's place is stale. */
const signature = (i: RoadmapPointerInput) =>
  `${i.ranked.map((r) => `${r.id}:${r.rank}`).join(',')}|${i.candidates.map((c) => c.id).join(',')}`;

export const ORDER_CHANGED_TEXT = 'The order changed. Review the current list and try again.';

function clearMarks() {
  document.querySelectorAll(`[${MARK}]`).forEach((el) => el.removeAttribute(MARK));
}

function scroller(from: Element | null): Element | null {
  for (let el = from?.parentElement ?? null; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight)
      return el;
  }
  return null;
}

export function useRoadmapPointer(input: RoadmapPointerInput): RoadmapPointer {
  // The window listeners outlive a render, so they read the page's latest input from here.
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  const drag = useRef<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [activeSlot, setActiveSlot] = useState<RoadmapSlot | null>(null);

  const locate = useCallback((d: Drag, x: number, y: number, hit: EventTarget | null): Target => {
    const { ranked, rankedComplete } = latest.current;
    const under =
      (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null) ??
      (hit instanceof Element ? hit : null);
    const slotEl = under?.closest('[data-roadmap-slot]') ?? null;
    const rowEl = (slotEl ?? under)?.closest('[data-roadmap-row]') ?? null;
    const laneEl = under?.closest('[data-roadmap-lane]') ?? null;
    const laneName = laneEl?.getAttribute('data-roadmap-lane');
    if (laneName !== 'ranked') {
      return {
        placement: null,
        slot: null,
        mark: null,
        refusal:
          d.lane === 'ranked'
            ? 'A committed epic can only move within the committed list.'
            : 'Drop an epic among the committed rows to add it.',
      };
    }
    if (rowEl) {
      const anchor = rowEl.getAttribute('data-roadmap-row')!;
      let edge: 'before' | 'after' = 'before';
      if (!slotEl) {
        const box = rowEl.getBoundingClientRect();
        edge = y >= box.top + box.height / 2 ? 'after' : 'before';
      }
      const placement = edge === 'before' ? { before_id: anchor } : { after_id: anchor };
      const slot: RoadmapSlot | null = edge === 'before' ? { kind: 'before', id: anchor } : null;
      if (anchor === d.id) return { placement: null, slot, mark: { el: rowEl, edge } };
      return { placement, slot, mark: { el: rowEl, edge } };
    }
    // The committed list's own space: past its last row, or an empty list.
    if (!rankedComplete) {
      return {
        placement: null,
        slot: null,
        mark: null,
        refusal: 'More committed rows follow this page. Move to the last page, or use Move to.',
      };
    }
    const last = ranked.at(-1);
    if (!last) return { placement: {}, slot: { kind: 'end' }, mark: null };
    const lastEl = document.querySelector(`[data-roadmap-row="${last.id}"]`);
    if (lastEl && y < lastEl.getBoundingClientRect().bottom)
      return { placement: null, slot: null, mark: null };
    if (d.lane === 'candidates') return { placement: {}, slot: { kind: 'end' }, mark: null };
    if (last.id === d.id) return { placement: null, slot: { kind: 'end' }, mark: null };
    return { placement: { after_id: last.id }, slot: { kind: 'end' }, mark: null };
  }, []);

  const show = useCallback((d: Drag, target: Target | null) => {
    clearMarks();
    if (target?.mark && target.placement) target.mark.el.setAttribute(MARK, target.mark.edge);
    const appendOk = latest.current.rankedComplete;
    d.page?.setAttribute('data-roadmap-append', appendOk ? 'on' : 'off');
    d.page?.toggleAttribute(
      'data-roadmap-over-end',
      !!target?.placement && target.slot?.kind === 'end',
    );
    setActiveSlot(target?.placement ? target.slot : null);
  }, []);

  const finish = useCallback((d: Drag) => {
    stop.current?.();
    stop.current = null;
    if (d.frame !== null) cancelAnimationFrame(d.frame);
    d.frame = null;
    drag.current = null;
    clearMarks();
    d.page?.removeAttribute('data-roadmap-drag');
    d.page?.removeAttribute('data-roadmap-append');
    d.page?.removeAttribute('data-roadmap-over-end');
    setDraggingId(null);
    setActiveSlot(null);
  }, []);

  const where = (d: Drag): string => {
    if (d.lane === 'candidates') return `${d.id} stays in the candidates.`;
    const rank = latest.current.ranked.find((r) => r.id === d.id)?.rank;
    return rank ? `${d.id} stays at global position ${rank}.` : `${d.id} stays where it is.`;
  };

  const begin = useCallback(
    (lane: RoadmapLane, id: string, e: React.PointerEvent<HTMLElement>) => {
      if (drag.current) return;
      if (e.button !== 0 || e.isPrimary === false) return;
      const handle = e.currentTarget;
      const d: Drag = {
        lane,
        id,
        handle,
        page: handle.closest<HTMLElement>('[data-roadmap-page]'),
        startX: e.clientX,
        startY: e.clientY,
        started: false,
        target: null,
        seen: signature(latest.current),
        x: e.clientX,
        y: e.clientY,
        frame: null,
      };
      drag.current = d;

      const edgeScroll = () => {
        d.frame = null;
        if (!drag.current) return;
        const dir = d.y < EDGE_PX ? -1 : d.y > window.innerHeight - EDGE_PX ? 1 : 0;
        if (dir === 0) return;
        const box = scroller(d.page);
        if (box) box.scrollTop += dir * SCROLL_STEP_PX;
        else window.scrollBy(0, dir * SCROLL_STEP_PX);
        d.frame = requestAnimationFrame(edgeScroll);
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.isPrimary === false) return;
        d.x = ev.clientX;
        d.y = ev.clientY;
        if (!d.started) {
          if (Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY) < DRAG_SLOP_PX) return;
          d.started = true;
          d.page?.setAttribute('data-roadmap-drag', d.lane);
          setDraggingId(d.id);
          latest.current.announce(
            `Picked up ${d.id}. Drag it to a place in the committed list and release, or press Escape to cancel.`,
          );
        }
        d.target = locate(d, ev.clientX, ev.clientY, ev.target);
        show(d, d.target);
        const near = ev.clientY < EDGE_PX || ev.clientY > window.innerHeight - EDGE_PX;
        if (near && d.frame === null && typeof requestAnimationFrame === 'function') {
          d.frame = requestAnimationFrame(edgeScroll);
        }
      };

      const settle = async () => {
        // The page refreshes the list after a write; keep the handle the owner is on.
        if (document.activeElement === document.body || document.activeElement === null) {
          if (handle.isConnected) handle.focus();
        }
      };

      const onUp = (ev: PointerEvent) => {
        if (ev.isPrimary === false) return;
        const started = d.started;
        const target = started ? locate(d, ev.clientX, ev.clientY, ev.target) : null;
        finish(d);
        if (!started) return;
        const { announce, move } = latest.current;
        if (signature(latest.current) !== d.seen) {
          // Another owner's change reached the page mid-drag: the place the pointer chose
          // is no longer the place the owner saw. Nothing is written; the list is current.
          announce(ORDER_CHANGED_TEXT);
          void settle();
          return;
        }
        if (!target?.placement) {
          announce(`Nothing moved. ${where(d)}${target?.refusal ? ` ${target.refusal}` : ''}`);
          return;
        }
        if (target.placement.before_id === d.id || target.placement.after_id === d.id) {
          announce(`Nothing moved. ${where(d)}`);
          return;
        }
        void move({ lane: d.lane, epicId: d.id, placement: target.placement })
          .catch((err: unknown) => {
            announce(
              `Couldn’t move ${d.id}: ${err instanceof Error ? err.message : 'try again'}. Nothing changed.`,
            );
          })
          .finally(() => void settle());
      };

      const onCancel = () => {
        const started = d.started;
        finish(d);
        if (started) latest.current.announce(`Move canceled. ${where(d)}`);
      };

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !d.started) return;
        ev.preventDefault();
        ev.stopPropagation();
        onCancel();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
      stop.current = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKey, true);
      };
    },
    [finish, locate, show],
  );

  // Leaving the page mid-drag ends it: no listener, no marks, no write.
  useEffect(
    () => () => {
      const d = drag.current;
      if (d) {
        stop.current?.();
        stop.current = null;
        if (d.frame !== null) cancelAnimationFrame(d.frame);
        drag.current = null;
        clearMarks();
        d.page?.removeAttribute('data-roadmap-drag');
        d.page?.removeAttribute('data-roadmap-append');
        d.page?.removeAttribute('data-roadmap-over-end');
      }
    },
    [],
  );

  return useMemo<RoadmapPointer>(
    () => ({
      enabled: true,
      unavailableReason: POINTER_HINT,
      draggingId,
      activeSlot,
      handleProps: (lane, id) => ({
        onPointerDown: (e) => begin(lane, id, e),
        // A press from the keyboard has no pointer: say what to use instead.
        onClick: (e) => {
          if (e.detail !== 0) return;
          latest.current.announce(
            lane === 'ranked'
              ? `Dragging needs a pointer. Use Move earlier, Move later or Move to to move ${id} with the keyboard.`
              : `Dragging needs a pointer. Use Add to roadmap to add ${id} with the keyboard.`,
          );
        },
        'aria-describedby': 'rm-pointer-why',
        ...({ 'data-dragging': draggingId === id ? 'true' : undefined } as object),
      }),
      slotProps: (slot) => ({
        ...({
          'data-active':
            activeSlot &&
            (slot.kind === 'end'
              ? activeSlot.kind === 'end'
              : activeSlot.kind === 'before' && activeSlot.id === slot.id)
              ? 'true'
              : undefined,
        } as object),
      }),
    }),
    [begin, draggingId, activeSlot],
  );
}
