/**
 * Pointer gestures on the Roadmap page (DKT-302; UI_SPEC §6.1f): drag a ranked
 * epic by its handle onto another row to reorder it, or drag an Inbox
 * candidate into a slot of the order to promote it. The page owns the writes;
 * this hook only turns a drop into the same move the keyboard controls make,
 * so there is no drag-only action.
 *
 * A drop names a *global* neighbour: the row it lands on, before or after it
 * by the pointer's half of the row. Under a project filter that row is the
 * nearest visible one, so hidden projects keep their positions. The end slot
 * appends a candidate (no anchor) or moves a ranked epic after the last
 * visible row. Dropping a row onto itself does nothing.
 */
import { useCallback, useLayoutEffect, useRef, useState, type DragEvent } from 'react';

export type RoadmapLane = 'ranked' | 'candidates';
export type DropSide = 'before' | 'after';
/** Where a drop lands: a side of a visible ranked row, or the end slot. */
export type DropTarget = { id: string; side: DropSide } | 'end';

/** The move a drop asks for, in the owner routes' terms. */
export type PointerMove =
  | { kind: 'reorder'; epic_id: string; before_id?: string; after_id?: string }
  | { kind: 'promote'; epic_id: string; before_id?: string; after_id?: string };

export interface RoadmapPointerOptions {
  /** False while a write is in flight or writes are unavailable: nothing is draggable. */
  enabled: boolean;
  /** The ranked rows on screen, in global order (the end slot's anchor). */
  visibleRanked: readonly string[];
  /** Called once per drop that asks for a move; never for a drop onto itself. */
  onMove: (move: PointerMove) => void;
}

export interface RoadmapPointer {
  /** The row being dragged, if any. */
  dragging: { id: string; lane: RoadmapLane } | null;
  /** Where it would land now. */
  over: DropTarget | null;
  /** Spread on a row's drag handle. */
  handleProps: (
    id: string,
    lane: RoadmapLane,
  ) => {
    draggable: boolean;
    onDragStart: (e: DragEvent<HTMLElement>) => void;
    onDragEnd: () => void;
  };
  /** Spread on a ranked row: it accepts drops before or after itself. */
  rowTargetProps: (id: string) => {
    onDragOver: (e: DragEvent<HTMLElement>) => void;
    onDragLeave: (e: DragEvent<HTMLElement>) => void;
    onDrop: (e: DragEvent<HTMLElement>) => void;
    'data-drop'?: DropSide;
  };
  /** Spread on the end slot. */
  endTargetProps: () => {
    onDragOver: (e: DragEvent<HTMLElement>) => void;
    onDragLeave: (e: DragEvent<HTMLElement>) => void;
    onDrop: (e: DragEvent<HTMLElement>) => void;
    'data-drop'?: 'end';
  };
}

/** The pointer's half of a row: its upper half is before, its lower half after. */
export function dropSide(clientY: number, rect: { top: number; height: number }): DropSide {
  return clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

/**
 * The move a drop asks for, or null when it changes nothing on the client's
 * side (a row dropped onto itself, or a ranked row onto the end slot when it
 * is already the last visible row). The server still answers a same-place
 * move with `unchanged: true`, which the page reports without Undo.
 */
export function dropMove(
  dragged: { id: string; lane: RoadmapLane },
  target: DropTarget,
  visibleRanked: readonly string[],
): PointerMove | null {
  const kind = dragged.lane === 'ranked' ? 'reorder' : 'promote';
  if (target === 'end') {
    if (kind === 'promote') return { kind, epic_id: dragged.id };
    const last = visibleRanked[visibleRanked.length - 1];
    if (!last || last === dragged.id) return null;
    return { kind, epic_id: dragged.id, after_id: last };
  }
  if (target.id === dragged.id) return null;
  return target.side === 'before'
    ? { kind, epic_id: dragged.id, before_id: target.id }
    : { kind, epic_id: dragged.id, after_id: target.id };
}

const MIME = 'application/x-docket-roadmap';

export function useRoadmapPointer({
  enabled,
  visibleRanked,
  onMove,
}: RoadmapPointerOptions): RoadmapPointer {
  const [dragging, setDragging] = useState<RoadmapPointer['dragging']>(null);
  const [over, setOver] = useState<DropTarget | null>(null);
  // The handlers read the latest values without re-creating every row's props.
  const live = useRef({ dragging, visibleRanked, onMove, enabled });
  useLayoutEffect(() => {
    live.current = { dragging, visibleRanked, onMove, enabled };
  });

  const end = useCallback(() => {
    setDragging(null);
    setOver(null);
  }, []);

  const drop = useCallback(
    (e: DragEvent<HTMLElement>, target: DropTarget) => {
      const d = live.current.dragging;
      if (!d) return;
      e.preventDefault();
      end();
      const move = dropMove(d, target, live.current.visibleRanked);
      if (move) live.current.onMove(move);
    },
    [end],
  );

  const accept = (e: DragEvent<HTMLElement>) => {
    if (!live.current.dragging) return false;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    return true;
  };

  return {
    dragging,
    over,
    handleProps: (id, lane) => ({
      draggable: enabled,
      onDragStart: (e) => {
        if (!live.current.enabled) {
          e.preventDefault();
          return;
        }
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData(MIME, id);
          e.dataTransfer.setData('text/plain', id);
        }
        setDragging({ id, lane });
      },
      onDragEnd: end,
    }),
    rowTargetProps: (id) => {
      const side = over !== null && over !== 'end' && over.id === id ? over.side : undefined;
      return {
        onDragOver: (e) => {
          if (!accept(e)) return;
          const s = dropSide(e.clientY, e.currentTarget.getBoundingClientRect());
          setOver((o) =>
            o !== null && o !== 'end' && o.id === id && o.side === s ? o : { id, side: s },
          );
        },
        onDragLeave: (e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setOver((o) => (o !== null && o !== 'end' && o.id === id ? null : o));
        },
        onDrop: (e) =>
          drop(e, { id, side: dropSide(e.clientY, e.currentTarget.getBoundingClientRect()) }),
        ...(side ? { 'data-drop': side } : {}),
      };
    },
    endTargetProps: () => ({
      onDragOver: (e) => {
        if (accept(e)) setOver('end');
      },
      onDragLeave: () => setOver((o) => (o === 'end' ? null : o)),
      onDrop: (e) => drop(e, 'end'),
      ...(over === 'end' ? { 'data-drop': 'end' as const } : {}),
    }),
  };
}
