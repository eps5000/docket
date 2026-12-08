// @vitest-environment jsdom
/**
 * The Roadmap pointer seam (DKT-302; UI_SPEC §6.1f; frozen S3 fixture
 * variants pointer-reorder, pointer-promote-slot, pointer-promote-append,
 * conflict-pointer and same-place-noop): a drop becomes exactly one owner
 * move naming a global neighbour, and a drop that changes nothing sends none.
 */
import { act, renderHook } from '@testing-library/react';
import type { DragEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { dropMove, dropSide, useRoadmapPointer, type PointerMove } from './useRoadmapPointer';

/** The fixture's base order, all projects: DKT-1, GF-1, DKT-2, GF-2. */
const BASE = ['DKT-1', 'GF-1', 'DKT-2', 'GF-2'];

describe('dropSide', () => {
  it('splits a row at its middle', () => {
    expect(dropSide(10, { top: 0, height: 40 })).toBe('before');
    expect(dropSide(30, { top: 0, height: 40 })).toBe('after');
  });
});

describe('dropMove', () => {
  it('pointer-reorder: DKT-1 dropped after GF-1 reorders with after_id GF-1', () => {
    expect(dropMove({ id: 'DKT-1', lane: 'ranked' }, { id: 'GF-1', side: 'after' }, BASE)).toEqual({
      kind: 'reorder',
      epic_id: 'DKT-1',
      after_id: 'GF-1',
    });
  });

  it('pointer-promote-slot: GF-3 dropped before DKT-2 promotes with before_id DKT-2', () => {
    expect(
      dropMove({ id: 'GF-3', lane: 'candidates' }, { id: 'DKT-2', side: 'before' }, BASE),
    ).toEqual({ kind: 'promote', epic_id: 'GF-3', before_id: 'DKT-2' });
  });

  it('pointer-promote-append: a candidate on the end slot promotes with no anchor', () => {
    expect(dropMove({ id: 'DKT-3', lane: 'candidates' }, 'end', BASE)).toEqual({
      kind: 'promote',
      epic_id: 'DKT-3',
    });
  });

  it('a ranked row on the end slot moves after the last visible row (a global anchor)', () => {
    // Filtered to DKT: the last visible row is DKT-2; GF-2 stays where it is.
    expect(dropMove({ id: 'DKT-1', lane: 'ranked' }, 'end', ['DKT-1', 'DKT-2'])).toEqual({
      kind: 'reorder',
      epic_id: 'DKT-1',
      after_id: 'DKT-2',
    });
  });

  it('same-place-noop: a row dropped onto itself, or the last row onto the end, asks nothing', () => {
    expect(dropMove({ id: 'GF-1', lane: 'ranked' }, { id: 'GF-1', side: 'before' }, BASE)).toBe(
      null,
    );
    expect(dropMove({ id: 'GF-2', lane: 'ranked' }, 'end', BASE)).toBe(null);
    expect(dropMove({ id: 'GF-2', lane: 'ranked' }, 'end', [])).toBe(null);
  });
});

/** A drag event as React hands it to a handler. */
function dragEvent(over: Partial<{ clientY: number; rect: DOMRect; related: Node | null }> = {}) {
  const data = new Map<string, string>();
  const rect = over.rect ?? ({ top: 0, height: 40 } as DOMRect);
  return {
    clientY: over.clientY ?? 0,
    preventDefault: vi.fn(),
    relatedTarget: over.related ?? null,
    currentTarget: {
      getBoundingClientRect: () => rect,
      contains: () => false,
    },
    dataTransfer: {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
    },
  } as unknown as DragEvent<HTMLElement>;
}

describe('useRoadmapPointer', () => {
  function setup(enabled = true, visibleRanked = BASE) {
    const moves: PointerMove[] = [];
    const hook = renderHook(
      (p: { enabled: boolean }) =>
        useRoadmapPointer({ enabled: p.enabled, visibleRanked, onMove: (m) => moves.push(m) }),
      { initialProps: { enabled } },
    );
    return { hook, moves };
  }

  it('drags a ranked handle onto the lower half of a row: one reorder, then idle', () => {
    const { hook, moves } = setup();
    act(() => hook.result.current.handleProps('DKT-1', 'ranked').onDragStart(dragEvent()));
    expect(hook.result.current.dragging).toEqual({ id: 'DKT-1', lane: 'ranked' });
    const over = dragEvent({ clientY: 30 });
    act(() => hook.result.current.rowTargetProps('GF-1').onDragOver(over));
    expect(over.preventDefault).toHaveBeenCalled();
    expect(hook.result.current.over).toEqual({ id: 'GF-1', side: 'after' });
    expect(hook.result.current.rowTargetProps('GF-1')['data-drop']).toBe('after');
    act(() => hook.result.current.rowTargetProps('GF-1').onDrop(dragEvent({ clientY: 30 })));
    expect(moves).toEqual([{ kind: 'reorder', epic_id: 'DKT-1', after_id: 'GF-1' }]);
    expect(hook.result.current.dragging).toBe(null);
    expect(hook.result.current.over).toBe(null);
  });

  it('drags a candidate into the upper half of a row, and another onto the end slot', () => {
    const { hook, moves } = setup();
    act(() => hook.result.current.handleProps('GF-3', 'candidates').onDragStart(dragEvent()));
    act(() => hook.result.current.rowTargetProps('DKT-2').onDrop(dragEvent({ clientY: 5 })));
    act(() => hook.result.current.handleProps('DKT-3', 'candidates').onDragStart(dragEvent()));
    act(() => hook.result.current.endTargetProps().onDragOver(dragEvent()));
    expect(hook.result.current.endTargetProps()['data-drop']).toBe('end');
    act(() => hook.result.current.endTargetProps().onDrop(dragEvent()));
    expect(moves).toEqual([
      { kind: 'promote', epic_id: 'GF-3', before_id: 'DKT-2' },
      { kind: 'promote', epic_id: 'DKT-3' },
    ]);
  });

  it('conflict-pointer: one drop is one write; a second drop without a new drag sends nothing', () => {
    const { hook, moves } = setup();
    act(() => hook.result.current.handleProps('DKT-1', 'ranked').onDragStart(dragEvent()));
    act(() => hook.result.current.rowTargetProps('GF-1').onDrop(dragEvent({ clientY: 30 })));
    act(() => hook.result.current.rowTargetProps('GF-1').onDrop(dragEvent({ clientY: 30 })));
    expect(moves).toHaveLength(1);
  });

  it('ignores drops with no drag in progress, onto itself, and drags while disabled', () => {
    const { hook, moves } = setup(false);
    expect(hook.result.current.handleProps('DKT-1', 'ranked').draggable).toBe(false);
    const start = dragEvent();
    act(() => hook.result.current.handleProps('DKT-1', 'ranked').onDragStart(start));
    expect(start.preventDefault).toHaveBeenCalled();
    expect(hook.result.current.dragging).toBe(null);
    act(() => hook.result.current.rowTargetProps('GF-1').onDrop(dragEvent()));
    hook.rerender({ enabled: true });
    act(() => hook.result.current.handleProps('GF-1', 'ranked').onDragStart(dragEvent()));
    act(() => hook.result.current.rowTargetProps('GF-1').onDrop(dragEvent({ clientY: 5 })));
    expect(moves).toEqual([]);
  });

  it('drag end without a drop clears the drag', () => {
    const { hook, moves } = setup();
    act(() => hook.result.current.handleProps('DKT-2', 'ranked').onDragStart(dragEvent()));
    act(() => hook.result.current.rowTargetProps('DKT-1').onDragOver(dragEvent({ clientY: 5 })));
    act(() => hook.result.current.handleProps('DKT-2', 'ranked').onDragEnd());
    expect(hook.result.current.dragging).toBe(null);
    expect(hook.result.current.over).toBe(null);
    expect(moves).toEqual([]);
  });
});
