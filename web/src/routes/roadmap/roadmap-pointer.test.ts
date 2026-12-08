// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import type { DragEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useRoadmapPointer } from './useRoadmapPointer';

function transfer() {
  let payload = '';
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    types: ['application/x-docket-roadmap'],
    setData: (_type: string, value: string) => {
      payload = value;
    },
    getData: () => payload,
  };
}
function event(dataTransfer: ReturnType<typeof transfer>) {
  return { dataTransfer, preventDefault: vi.fn() } as unknown as DragEvent<HTMLElement>;
}

describe('Roadmap pointer gesture', () => {
  it('reorders a ranked row against a global after anchor', () => {
    const onMove = vi.fn();
    const hook = renderHook(() => useRoadmapPointer(onMove));
    const data = transfer();
    act(() => hook.result.current.start('DKT-1', false)(event(data)));
    act(() =>
      hook.result.current.target('after-GF-1', { afterId: 'GF-1' }).onDragOver(event(data)),
    );
    act(() => hook.result.current.target('after-GF-1', { afterId: 'GF-1' }).onDrop(event(data)));
    expect(onMove).toHaveBeenCalledWith({ epicId: 'DKT-1', candidate: false, afterId: 'GF-1' });
  });

  it('promotes into a slot or appends without an anchor', () => {
    const onMove = vi.fn();
    const hook = renderHook(() => useRoadmapPointer(onMove));
    const first = transfer();
    act(() => hook.result.current.start('GF-3', true)(event(first)));
    act(() =>
      hook.result.current.target('before-DKT-2', { beforeId: 'DKT-2' }).onDrop(event(first)),
    );
    const second = transfer();
    act(() => hook.result.current.start('DKT-3', true)(event(second)));
    act(() => hook.result.current.target('append').onDrop(event(second)));
    expect(onMove.mock.calls).toEqual([
      [{ epicId: 'GF-3', candidate: true, beforeId: 'DKT-2' }],
      [{ epicId: 'DKT-3', candidate: true }],
    ]);
  });

  it('ignores a same-row slot and foreign drag data', () => {
    const onMove = vi.fn();
    const hook = renderHook(() => useRoadmapPointer(onMove));
    const data = transfer();
    act(() => hook.result.current.start('DKT-1', false)(event(data)));
    act(() =>
      hook.result.current.target('before-DKT-1', { beforeId: 'DKT-1' }).onDrop(event(data)),
    );
    act(() =>
      hook.result.current
        .target('append')
        .onDrop(event({ ...transfer(), getData: () => 'invalid' })),
    );
    expect(onMove).not.toHaveBeenCalled();
  });
});
