import { useEffect, useRef } from 'react';
import { UpdateConfirmDialog } from '../routes/settings/UpdateDialog';
import { UpdateProgressDialog } from '../routes/settings/UpdateProgress';
import {
  attemptRunning,
  progressClosedFor,
  rememberProgressClosed,
  setUpdateDialog,
  useUpdateDialog,
  useUpdater,
} from '../routes/settings/updateModel';
import '../routes/settings/updates.css';

/**
 * The Update dialogs for the whole shell: the confirm dialog and the progress
 * view, opened from the sidebar or Settings → Updates. After a reload the
 * progress view reopens while a request waits or an attempt runs, unless the
 * owner closed it for that attempt in this tab (FR-025).
 */
export function UpdateDialogsHost({ enabled }: { enabled: boolean }) {
  const open = useUpdateDialog();
  const query = useUpdater(enabled);
  const d = query.data;
  const resumed = useRef(false);

  // The ID that ties a waiting request to the attempt it becomes (`attempt_id` is the request ID).
  const inFlight =
    d?.request?.state === 'pending'
      ? d.request.id
      : attemptRunning(d?.attempt)
        ? d.attempt.id
        : null;

  useEffect(() => {
    if (resumed.current || !d) return;
    resumed.current = true;
    if (inFlight && progressClosedFor() !== inFlight && open === null) setUpdateDialog('progress');
  }, [d, inFlight, open]);

  if (!enabled || !d || open === null) return null;
  if (open === 'confirm') {
    return (
      <UpdateConfirmDialog
        data={d}
        onClose={() => setUpdateDialog(null)}
        onRequested={() => {
          rememberProgressClosed(null);
          setUpdateDialog('progress');
        }}
      />
    );
  }
  return (
    <UpdateProgressDialog
      data={d}
      unreachable={query.isError}
      onClose={() => {
        rememberProgressClosed(inFlight);
        setUpdateDialog(null);
      }}
    />
  );
}
