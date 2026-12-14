import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** The place under the question that a button in the footer can open its fields in. */
export const StepPanelSlot = createContext<HTMLElement | null>(null);

/**
 * What *Answer later…* and *Let's discuss* open: their buttons are in the
 * window's footer and their fields under the question. On a page without the
 * window, such as a review, the fields stand where they are.
 */
export function StepPanel({ children }: { children: ReactNode }) {
  const slot = useContext(StepPanelSlot);
  return slot ? createPortal(children, slot) : children;
}
