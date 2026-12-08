/**
 * The Roadmap's pointer seam (DKT-292, FR-006; UI_SPEC §6.1e). The page
 * (`Roadmap.tsx`) renders a drag handle on every row and an insertion slot
 * before each ranked row and after the last, and spreads the props this hook
 * returns onto them. Dragging is an *addition*: every pointer gesture is the
 * same move the keyboard buttons make, so a drop calls `move` with a request
 * the page already knows how to send, announce, focus and offer Undo for.
 *
 * Today the hook is disabled and inert: it returns no handlers, so the
 * handle shows as unavailable and no slot renders. The drag/drop
 * implementation replaces the body of {@link useRoadmapPointer} without
 * changing this contract or the page.
 */
import type { HTMLAttributes } from 'react';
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
  /** Why the handle does nothing, in words, while `enabled` is false. */
  unavailableReason: string;
  /** The epic being dragged, if any. */
  draggingId: string | null;
  /** The slot a drag is over, if any. */
  activeSlot: RoadmapSlot | null;
  /** Spread on a row's drag handle. Empty while disabled. */
  handleProps: (lane: RoadmapLane, id: string) => HTMLAttributes<HTMLElement>;
  /** Spread on an insertion slot. Empty while disabled. */
  slotProps: (slot: RoadmapSlot) => HTMLAttributes<HTMLElement>;
}

export const POINTER_UNAVAILABLE =
  'Dragging isn’t available yet. Use Move earlier, Move later, Move to or Add to roadmap.';

const NONE: HTMLAttributes<HTMLElement> = Object.freeze({});

/** The disabled implementation: no handlers, no state. */
export function useRoadmapPointer(input: RoadmapPointerInput): RoadmapPointer {
  void input;
  return {
    enabled: false,
    unavailableReason: POINTER_UNAVAILABLE,
    draggingId: null,
    activeSlot: null,
    handleProps: () => NONE,
    slotProps: () => NONE,
  };
}
