import { useEffect, useRef } from 'react';
import { Button } from '../components/kit';
import { UpdateConfirmDialog } from '../routes/settings/UpdateDialog';
import { outcomeShort, UpdateProgressDialog } from '../routes/settings/UpdateProgress';
import {
  attemptNeedsAck,
  attemptRunning,
  progressClosedFor,
  rememberProgressClosed,
  setUpdateDialog,
  useUpdateDialog,
  useUpdater,
} from '../routes/settings/updateModel';
import { useNoProjects } from './useBootstrap';
import '../routes/settings/updates.css';

/**
 * The Update notice (UI_SPEC §6.7f, `data-notice="update"`): a slim bar under
 * the header. A newer release reads "Docket <version> is available." with
 * *What's new* and *Update…*; a waiting request or a running attempt links to
 * the progress view; a finished attempt that didn't update stays, in
 * `--bad`, until the owner acknowledges it (FR-026). A labelled region, not
 * an alert. Not shown on the first-run screen.
 */
export function UpdateNotice({ enabled }: { enabled: boolean }) {
  const noProjects = useNoProjects();
  const query = useUpdater(enabled);
  const d = query.data;
  if (!enabled || noProjects || !d) return null;
  const { attempt, request, newest } = d;

  let state: 'failed' | 'running' | 'waiting' | 'available';
  let body;
  if (!request && attemptNeedsAck(attempt)) {
    state = 'failed';
    body = (
      <>
        <span>{outcomeShort(attempt)}</span>
        <Button size="sm" onClick={() => setUpdateDialog('progress')}>
          Details
        </Button>
      </>
    );
  } else if (attemptRunning(attempt) && !request) {
    state = 'running';
    body = (
      <>
        <span>Updating Docket to {attempt.version}…</span>
        <Button size="sm" onClick={() => setUpdateDialog('progress')}>
          Show progress
        </Button>
      </>
    );
  } else if (request?.state === 'pending') {
    state = 'waiting';
    body = (
      <>
        <span>Waiting for the updater to start the update to {request.version}.</span>
        <Button size="sm" onClick={() => setUpdateDialog('progress')}>
          Show progress
        </Button>
      </>
    );
  } else if (newest) {
    state = 'available';
    body = (
      <>
        <span>Docket {newest.version} is available.</span>
        <a href={newest.notes_url} target="_blank" rel="noreferrer">
          What’s new
        </a>
        <Button size="sm" onClick={() => setUpdateDialog('confirm')}>
          Update…
        </Button>
      </>
    );
  } else {
    return null;
  }
  return (
    <section
      className={`updnotice upd-notice-${state}`}
      aria-label="Docket update"
      data-notice="update"
      data-state={state}
    >
      {body}
    </section>
  );
}

/**
 * The Update dialogs for the whole shell: the confirm dialog and the progress
 * view, opened from the notice or Settings → Updates. After a reload the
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
