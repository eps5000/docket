import { useEffect, useRef } from 'react';
import { IconButton } from './Button';
import { ErrorCopyButton } from './ErrorCopyButton';

/** UI_SPEC §4 Toast: 3.2 s, or 6 s with Undo. */
export const TOAST_MS = 3200;
export const TOAST_UNDO_MS = 6000;

export interface ToastData {
  id: number;
  message: string;
  tone?: 'error';
  /** Present when the change can be undone: shows *Undo* and stays 6 s. */
  onUndo?: () => void;
}

/** Info toasts dismiss after 3.2 s, or 6 s with Undo. Errors stay until dismissed. */
export function Toast({ toast, onDismiss }: { toast: ToastData; onDismiss: (id: number) => void }) {
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });
  const undoable = !!toast.onUndo;
  const error = toast.tone === 'error';
  useEffect(() => {
    if (error) return;
    const t = setTimeout(() => dismiss.current(toast.id), undoable ? TOAST_UNDO_MS : TOAST_MS);
    return () => clearTimeout(t);
  }, [toast.id, undoable, error]);
  return (
    <div
      className={`toast${error ? ' toast-error' : ''}`}
      data-toast={toast.id}
      role={error ? 'alert' : undefined}
    >
      <span className="toast-message">{toast.message}</span>
      {error && <ErrorCopyButton text={toast.message} />}
      {error && (
        <IconButton icon="x" aria-label="Dismiss error" onClick={() => onDismiss(toast.id)} />
      )}
      {toast.onUndo && (
        <button
          type="button"
          onClick={() => {
            toast.onUndo?.();
            onDismiss(toast.id);
          }}
        >
          Undo
        </button>
      )}
    </div>
  );
}

/**
 * Bottom-right toast region. It is always in the DOM as a polite live region
 * (`role=status`); error toasts use `role=alert` for an immediate announcement.
 */
export function ToastRegion({
  toasts,
  onDismiss,
}: {
  toasts: readonly ToastData[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
