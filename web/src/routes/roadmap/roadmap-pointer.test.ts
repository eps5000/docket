// @vitest-environment jsdom
/**
 * The Roadmap's pointer drag (DKT-302 task 2; FR-006; UI_SPEC §6.1f). The hook
 * only turns a drag into the same `move` request a keyboard gesture sends; the
 * page's one owner path (revision, announce, focus, Undo) is covered with the
 * keyboard in `roadmap.test.tsx` and with a real mouse in `web/e2e/roadmap.spec.ts`.
 * Each test is named for the frozen S3 fixture variant it covers
 * (`dkt-302-s3-frozen-v1`). The harness renders the same data attributes the
 * page does (`data-roadmap-row`, `-slot`, `-lane`) and spreads the hook's props
 * the way `Roadmap.tsx` does.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement as h, useEffect, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoadmapCandidate, RoadmapRow } from '@docket/shared';
import {
  useRoadmapPointer,
  type RoadmapMoveRequest,
  type RoadmapPointer,
} from './useRoadmapPointer';

const RANKED = ['DKT-1', 'GF-1', 'DKT-2', 'GF-2'].map((id, i) => ({
  id,
  rank: i + 1,
})) as unknown as RoadmapRow[];
const CANDIDATES = ['GF-3', 'DKT-3'].map((id) => ({ id })) as unknown as RoadmapCandidate[];

interface Props {
  ranked?: readonly RoadmapRow[];
  candidates?: readonly RoadmapCandidate[];
  rankedComplete?: boolean;
  move: (request: RoadmapMoveRequest) => Promise<void>;
  announce: (message: string) => void;
}

let pointer: RoadmapPointer;

/** The page's markup, in miniature: handles, insertion slots and the two lanes. */
function Harness(props: Props): ReactElement {
  const ranked = props.ranked ?? RANKED;
  const candidates = props.candidates ?? CANDIDATES;
  const hook = useRoadmapPointer({
    ranked,
    candidates,
    rankedComplete: props.rankedComplete ?? true,
    move: props.move,
    announce: props.announce,
  });
  // Hand the latest hook value to the test, after the render, the way a user of it would read it.
  useEffect(() => {
    pointer = hook;
  });
  return h(
    'div',
    { 'data-roadmap-page': '' },
    h(
      'section',
      { 'data-roadmap-lane': 'ranked' },
      h(
        'ol',
        null,
        ranked.map((r) =>
          h(
            'li',
            { key: r.id, 'data-roadmap-row': r.id },
            hook.enabled &&
              h('div', {
                'data-roadmap-slot': '',
                ...hook.slotProps({ kind: 'before', id: r.id }),
              }),
            h('button', {
              type: 'button',
              'aria-label': `Drag ${r.id}`,
              ...hook.handleProps('ranked', r.id),
            }),
          ),
        ),
      ),
    ),
    h(
      'section',
      { 'data-roadmap-lane': 'candidates' },
      h(
        'ul',
        null,
        candidates.map((c) =>
          h(
            'li',
            { key: c.id, 'data-roadmap-candidate': c.id },
            h('button', {
              type: 'button',
              'aria-label': `Drag ${c.id}`,
              ...hook.handleProps('candidates', c.id),
            }),
          ),
        ),
      ),
    ),
  );
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const handle = (id: string) => q(`button[aria-label="Drag ${id}"]`);
const row = (id: string) => q(`[data-roadmap-row="${id}"]`);
const slot = (id: string) => row(id).querySelector<HTMLElement>('[data-roadmap-slot]')!;
const lane = (name: 'ranked' | 'candidates') => q(`[data-roadmap-lane="${name}"]`);

/** A pointer event the browser would send: a mouse event of the pointer type, so jsdom keeps its coordinates. */
function ptr(type: string, target: Element | Window, x = 0, y = 0, init: MouseEventInit = {}) {
  act(() => {
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        ...init,
      }),
    );
  });
}

const press = (key: string) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

/** Give a row a box so "upper half" and "lower half" mean something. */
function box(el: Element, top: number, height: number) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom: top + height,
    left: 0,
    right: 800,
    width: 800,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
}

function mount(over: Partial<Props> = {}) {
  const move = vi.fn(async (req: RoadmapMoveRequest) => void req);
  const announce = vi.fn();
  const view = render(h(Harness, { move, announce, ...over }));
  RANKED.forEach((r, i) => {
    const el = document.querySelector(`[data-roadmap-row="${r.id}"]`);
    if (el) box(el, i * 100, 100);
  });
  box(lane('ranked'), 0, 520);
  return { move, announce, view };
}

/** Press a handle, then carry it over `over` at (x, y) and release. */
function drag(id: string, over: Element, x: number, y: number, { drop = true } = {}) {
  const from = handle(id);
  ptr('pointerdown', from, 5, 5);
  ptr('pointermove', over, 5, 5 + 30); // past the dead zone
  ptr('pointermove', over, x, y);
  if (drop) ptr('pointerup', over, x, y);
}

beforeEach(() => {
  document.body.innerHTML = '';
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Roadmap pointer drag (A2, P2, P3)', () => {
  it('is on: handles drag, slots take drops, and the hint names the keyboard way', () => {
    mount();
    expect(pointer.enabled).toBe(true);
    expect(pointer.unavailableReason).toMatch(/Move earlier/);
    expect(pointer.draggingId).toBeNull();
    expect(Object.keys(pointer.handleProps('ranked', 'DKT-1'))).toContain('onPointerDown');
    expect(pointer.handleProps('ranked', 'DKT-1')['aria-describedby']).toBe('rm-pointer-why');
    expect(document.querySelectorAll('[data-roadmap-slot]')).toHaveLength(4);
  });

  it('pointer-reorder: dropping on the lower half of a row sends the owner reorder an after anchor', async () => {
    const { move, announce } = mount();
    drag('DKT-1', row('GF-1'), 40, 175, { drop: false });
    expect(pointer.draggingId).toBe('DKT-1');
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Picked up DKT-1/));
    expect(row('GF-1').getAttribute('data-roadmap-drop')).toBe('after');
    ptr('pointerup', row('GF-1'), 40, 175);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move).toHaveBeenCalledWith({
      lane: 'ranked',
      epicId: 'DKT-1',
      placement: { after_id: 'GF-1' },
    });
    expect(pointer.draggingId).toBeNull();
    expect(document.querySelector('[data-roadmap-drop]')).toBeNull();
    expect(q('[data-roadmap-page]').hasAttribute('data-roadmap-drag')).toBe(false);
  });

  it('pointer-reorder: the upper half of a row, and its insertion slot, send a before anchor', async () => {
    const { move } = mount();
    drag('GF-2', row('GF-1'), 40, 110);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move).toHaveBeenLastCalledWith({
      lane: 'ranked',
      epicId: 'GF-2',
      placement: { before_id: 'GF-1' },
    });
    drag('GF-2', slot('DKT-1'), 40, 2);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(2));
    expect(move).toHaveBeenLastCalledWith({
      lane: 'ranked',
      epicId: 'GF-2',
      placement: { before_id: 'DKT-1' },
    });
  });

  it('pointer-reorder: the slot under the pointer is the active slot while dragging', () => {
    mount();
    drag('DKT-2', slot('GF-2'), 40, 302, { drop: false });
    expect(pointer.activeSlot).toEqual({ kind: 'before', id: 'GF-2' });
    expect(slot('GF-2').getAttribute('data-active')).toBe('true');
    press('Escape');
  });

  it('pointer-promote-slot: a candidate dropped on a slot sends the owner promote a before anchor', async () => {
    const { move } = mount();
    drag('GF-3', slot('DKT-2'), 40, 202);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move).toHaveBeenCalledWith({
      lane: 'candidates',
      epicId: 'GF-3',
      placement: { before_id: 'DKT-2' },
    });
  });

  it('pointer-promote-append: a candidate dropped below the last row, on the last page, sends no anchor', async () => {
    const { move } = mount();
    // Inside the committed lane, below the last row's box (rows end at y = 400).
    drag('DKT-3', lane('ranked'), 40, 450, { drop: false });
    expect(pointer.activeSlot).toEqual({ kind: 'end' });
    expect(q('[data-roadmap-page]').getAttribute('data-roadmap-drag')).toBe('candidates');
    expect(q('[data-roadmap-page]').getAttribute('data-roadmap-append')).toBe('on');
    ptr('pointerup', lane('ranked'), 40, 450);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move).toHaveBeenCalledWith({ lane: 'candidates', epicId: 'DKT-3', placement: {} });
  });

  it('pointer-promote-append: an empty committed list takes the first candidate as an append', async () => {
    const { move } = mount({ ranked: [] });
    drag('GF-3', lane('ranked'), 40, 20);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move).toHaveBeenCalledWith({ lane: 'candidates', epicId: 'GF-3', placement: {} });
  });

  it('pointer-promote-append: with more pages the end is not the end, so nothing is appended and it says so', () => {
    const { move, announce } = mount({ rankedComplete: false });
    drag('DKT-3', lane('ranked'), 40, 450);
    expect(move).not.toHaveBeenCalled();
    expect(q('[data-roadmap-page]').hasAttribute('data-roadmap-drag')).toBe(false);
    expect(announce).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Nothing moved\. DKT-3 stays in the candidates/),
    );
  });

  it('pointer-reorder: below the last row of the last page a ranked drag lands after the last row', async () => {
    const { move } = mount();
    drag('DKT-1', lane('ranked'), 40, 450);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move).toHaveBeenCalledWith({
      lane: 'ranked',
      epicId: 'DKT-1',
      placement: { after_id: 'GF-2' },
    });
  });

  it('same-place-noop: dropping a row on itself sends nothing and says it stayed', () => {
    const { move, announce } = mount();
    drag('GF-1', row('GF-1'), 40, 110);
    expect(move).not.toHaveBeenCalled();
    expect(announce).toHaveBeenLastCalledWith('Nothing moved. GF-1 stays at global position 2.');
  });

  it('no-op: a click without a drag does nothing, and a ranked epic cannot be dropped among candidates', () => {
    const { move, announce } = mount();
    ptr('pointerdown', handle('DKT-1'), 5, 5);
    ptr('pointermove', handle('DKT-1'), 7, 6);
    ptr('pointerup', handle('DKT-1'), 7, 6);
    expect(move).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(pointer.draggingId).toBeNull();

    drag('DKT-1', lane('candidates'), 40, 600);
    expect(move).not.toHaveBeenCalled();
    expect(announce).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Nothing moved\. DKT-1 stays at global position 1/),
    );
  });

  it('Escape cancels a drag in progress and the window stops listening', () => {
    const { move, announce } = mount();
    drag('DKT-1', row('GF-1'), 40, 175, { drop: false });
    press('Escape');
    expect(pointer.draggingId).toBeNull();
    expect(announce).toHaveBeenLastCalledWith('Move canceled. DKT-1 stays at global position 1.');
    ptr('pointerup', row('GF-1'), 40, 175);
    expect(move).not.toHaveBeenCalled();
  });

  it('a lost pointer (pointercancel) ends the drag with nothing moved', () => {
    const { move } = mount();
    drag('DKT-1', row('GF-1'), 40, 175, { drop: false });
    ptr('pointercancel', row('GF-1'), 40, 175);
    expect(pointer.draggingId).toBeNull();
    expect(move).not.toHaveBeenCalled();
  });

  it('only the primary button starts a drag', () => {
    const { move } = mount();
    ptr('pointerdown', handle('DKT-1'), 5, 5, { button: 2 });
    ptr('pointermove', row('GF-1'), 40, 175);
    ptr('pointerup', row('GF-1'), 40, 175);
    expect(move).not.toHaveBeenCalled();
    expect(pointer.draggingId).toBeNull();
  });

  it('conflict-pointer: a refused drop is the page’s to explain; the hook sends it once and lets focus return to the handle', async () => {
    // The page refreshes the list after the write, which drops focus from the handle.
    const move = vi.fn(async () => {
      handle('DKT-1').blur();
    });
    const announce = vi.fn();
    render(h(Harness, { move, announce }));
    RANKED.forEach((r, i) => box(row(r.id), i * 100, 100));
    handle('DKT-1').focus();
    drag('DKT-1', row('GF-1'), 40, 175);
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    // A second release (the browser repeating pointerup) is not a second write.
    ptr('pointerup', row('GF-1'), 40, 175);
    expect(move).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(document.activeElement).toBe(handle('DKT-1')));
  });

  it('conflict-pointer: if the list changed under the pointer mid-drag, the drop writes nothing and says the order changed', async () => {
    const { move, announce, view } = mount();
    drag('DKT-1', row('GF-1'), 40, 175, { drop: false });
    // Another owner's move arrives as a refresh: the same rows, in a new order.
    const moved = [RANKED[1]!, RANKED[0]!, ...RANKED.slice(2)].map((r, i) => ({
      ...r,
      rank: i + 1,
    }));
    view.rerender(h(Harness, { move, announce, ranked: moved as unknown as RoadmapRow[] }));
    ptr('pointerup', row('GF-1'), 40, 175);
    expect(move).not.toHaveBeenCalled();
    expect(announce).toHaveBeenLastCalledWith(
      'The order changed. Review the current list and try again.',
    );
    expect(pointer.draggingId).toBeNull();
  });

  it('conflict-pointer: a drop that throws says nothing moved and keeps the handle focused', async () => {
    const move = vi.fn(async () => {
      throw new Error('offline');
    });
    const announce = vi.fn();
    render(h(Harness, { move, announce }));
    RANKED.forEach((r, i) => box(row(r.id), i * 100, 100));
    drag('DKT-1', row('GF-1'), 40, 175);
    await vi.waitFor(() =>
      expect(announce).toHaveBeenLastCalledWith('Couldn’t move DKT-1: offline. Nothing changed.'),
    );
    expect(pointer.draggingId).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(handle('DKT-1')));
  });

  it('focus-live: the handle’s keyboard press says how to move without a pointer', () => {
    const { announce } = mount();
    fireEvent.click(handle('DKT-1'), { detail: 0 });
    expect(announce).toHaveBeenCalledWith(
      'Dragging needs a pointer. Use Move earlier, Move later or Move to to move DKT-1 with the keyboard.',
    );
    fireEvent.click(handle('GF-3'), { detail: 0 });
    expect(announce).toHaveBeenLastCalledWith(
      'Dragging needs a pointer. Use Add to roadmap to add GF-3 with the keyboard.',
    );
    announce.mockClear();
    fireEvent.click(handle('DKT-1'), { detail: 1 });
    expect(announce).not.toHaveBeenCalled();
  });

  it('removes its window listeners when the page goes away mid-drag', () => {
    const { move } = mount();
    drag('DKT-1', row('GF-1'), 40, 175, { drop: false });
    cleanup();
    ptr('pointerup', window, 40, 175);
    expect(move).not.toHaveBeenCalled();
  });
});
