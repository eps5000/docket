import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { UpdateWhen, UpdaterStatusResponse } from '@docket/shared';
import { Button, Callout, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { plural } from '../../lib/format';
import { errorText } from '../agent-files/install-common';
import { updateBlocker } from './UpdatesCard';
import './updates.css';

/** The two choices with open runs (FR-028; decision dec_01M8N1RP609A6SZ55S7XT6HNET). */
export const WHEN_TEXT: Record<UpdateWhen, { label: string; help: string }> = {
  quiet: {
    label: 'Update when quiet',
    help: 'Waits until no agent is working, up to 30 minutes. If they’re still busy, nothing changes.',
  },
  now: {
    label: 'Update now',
    help: 'Agents working now see Docket unavailable for about a minute, then continue with the same run.',
  },
};

export const RESTART_NOTE =
  'Docket restarts during the update. Writes made in the last couple of minutes can be lost if it has to roll back.';

/** The stages that will run, in words (UI_SPEC §6.7f). */
function stagesFor(waitQuiet: boolean): string[] {
  return [
    ...(waitQuiet ? ['Wait until no agent is working'] : []),
    'Check the release',
    'Back up',
    'Prove it on a copy',
    'Swap',
    'Check it’s healthy',
    'Roll back if it isn’t',
  ];
}

/**
 * The confirm dialog (UI_SPEC §6.7f): the version and *What's new*, the
 * stages, the runs in flight with *Update when quiet* (default) and *Update
 * now*, and the restart note. *Cancel* is focused; *Update* records the
 * request and stays enabled while sending, so focus stays in the dialog (B34).
 */
export function UpdateConfirmDialog({
  data,
  onClose,
  onRequested,
}: {
  data: UpdaterStatusResponse;
  onClose: () => void;
  /** The request was recorded: show the progress view. */
  onRequested: () => void;
}) {
  const qc = useQueryClient();
  const name = useId();
  const [when, setWhen] = useState<UpdateWhen>('quiet');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const release = data.newest;
  const { census } = data;
  const hasOpen = census.open_total > 0;
  const blocker = updateBlocker(data);

  const confirm = async () => {
    if (busy.current || !release || blocker) return;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      await apiClient['updater.request']({
        body: { version: release.version, when: hasOpen ? when : 'quiet' },
      });
      await qc.invalidateQueries({ queryKey: queryKeys.updater() });
      onRequested();
    } catch (err) {
      setError(errorText(err));
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <Dialog
      title={release ? `Update Docket to ${release.version}?` : 'Update Docket?'}
      onClose={onClose}
      destructive
      className="upd-dlg"
      footer={
        <>
          <DialogCancel onClick={onClose} />
          <Button
            variant="primary"
            onClick={() => void confirm()}
            disabled={!release || !!blocker}
            aria-busy={sending || undefined}
            data-update-confirm=""
          >
            {sending && <span className="upd-spinner" aria-hidden="true" />}
            Update
          </Button>
        </>
      }
    >
      <div data-update-dialog="">
        {release ? (
          <p>
            Docket {data.running.version} → <b>{release.version}</b>.{' '}
            <a href={release.notes_url} target="_blank" rel="noreferrer">
              What’s new in {release.version}
            </a>
          </p>
        ) : (
          <p>Nothing newer is available.</p>
        )}
        {blocker && (
          <Callout tone="warn">
            <span data-update-blocker="">{blocker.text}</span>
          </Callout>
        )}
        <h3 className="upd-h3">What happens</h3>
        <ol className="upd-plan">
          {stagesFor(hasOpen && when === 'quiet').map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        {hasOpen && (
          <div data-update-census="">
            <h3 className="upd-h3">
              {census.open_total === 1
                ? '1 agent is working'
                : `${census.open_total} agents are working`}
            </h3>
            <ul className="upd-census">
              {census.open.map((r) => (
                <li key={r.run_id}>
                  <span className="mono">{r.item_id ?? r.run_id}</span>
                  {r.item_title && <span> {r.item_title}</span>}
                  <span className="src"> · {r.label ?? r.client}</span>
                </li>
              ))}
            </ul>
            {census.open_total > census.open.length && (
              <p className="src">and {census.open_total - census.open.length} more</p>
            )}
            <fieldset className="upd-when">
              <legend className="sr">When to update</legend>
              {(['quiet', 'now'] as const).map((w) => (
                <label key={w} className="upd-when-opt">
                  <input
                    type="radio"
                    name={name}
                    value={w}
                    checked={when === w}
                    onChange={() => setWhen(w)}
                  />
                  <span>
                    <span className="upd-when-name">{WHEN_TEXT[w].label}</span>
                    <span className="src upd-when-help">{WHEN_TEXT[w].help}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </div>
        )}
        {census.parked_total > 0 && (
          <p data-update-parked="">
            {plural(census.parked_total, 'parked run')} {census.parked_total === 1 ? 'is' : 'are'}{' '}
            kept.
          </p>
        )}
        <p className="src">{RESTART_NOTE}</p>
        {error && (
          <Callout tone="bad" role="alert">
            {error}
          </Callout>
        )}
      </div>
    </Dialog>
  );
}
