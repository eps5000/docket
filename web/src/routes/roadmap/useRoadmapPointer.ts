import { useState, type DragEvent } from 'react';

export type RoadmapDrop = {
  epicId: string;
  candidate: boolean;
  beforeId?: string;
  afterId?: string;
};

/** Native drag data stays inside this page; only the drop target submits an owner gesture. */
export function useRoadmapPointer(onMove: (drop: RoadmapDrop) => void) {
  const [active, setActive] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const start = (id: string, candidate: boolean) => (event: DragEvent<HTMLElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-docket-roadmap', JSON.stringify({ id, candidate }));
    setDragging(id);
  };
  const target = (slot: string, anchor?: { beforeId?: string; afterId?: string }) => ({
    'data-drop-active': active === slot || undefined,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setActive(slot);
    },
    onDragLeave: () => setActive(null),
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setActive(null);
      setDragging(null);
      try {
        const value = JSON.parse(event.dataTransfer.getData('application/x-docket-roadmap')) as {
          id: string;
          candidate: boolean;
        };
        if (value.id === anchor?.beforeId || value.id === anchor?.afterId) return;
        onMove({ epicId: value.id, candidate: value.candidate, ...anchor });
      } catch {
        // A drag from outside the roadmap is not an owner gesture.
      }
    },
  });
  return {
    start,
    target,
    dragging,
    end: () => {
      setActive(null);
      setDragging(null);
    },
  };
}
