import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { UpdaterStatusResponse } from '@docket/shared';
import { Link } from 'react-router';
import { Button, Chip, Icon } from '../components/kit';
import { useFocusTrap } from '../components/kit/focus';
import { formatAgo, isoTitle } from '../lib/format';
import { paths } from '../lib/paths';
import { outcomeShort } from '../routes/settings/UpdateProgress';
import { updateBlocker, updaterState, UPDATER_STEPS } from '../routes/settings/UpdatesCard';
import {
  attemptNeedsAck,
  attemptRunning,
  OUTCOME_CHIP,
  setUpdateDialog,
  useUpdater,
} from '../routes/settings/updateModel';
import { useBootstrap } from './useBootstrap';
import '../routes/settings/updates.css';

type IndicatorState = 'current' | 'available' | 'waiting' | 'running' | 'failed';

export function indicatorState(d: UpdaterStatusResponse): IndicatorState {
  if (!d.request && attemptNeedsAck(d.attempt)) return 'failed';
  if (!d.request && attemptRunning(d.attempt)) return 'running';
  if (d.request?.state === 'pending') return 'waiting';
  if (d.newest) return 'available';
  return 'current';
}

function indicatorMessage(d: UpdaterStatusResponse, state: IndicatorState): string {
  switch (state) {
    case 'failed':
      return outcomeShort(d.attempt!);
    case 'running':
      return `Updating to ${d.attempt!.version}…`;
    case 'waiting':
      return `Waiting to update to ${d.request!.version}`;
    case 'available':
      return `Update to ${d.newest!.version}`;
    default:
      return 'Up to date';
  }
}

function VersionPopup({
  d,
  onClose,
  anchor,
}: {
  d: UpdaterStatusResponse;
  onClose: () => void;
  anchor: RefObject<HTMLButtonElement | null>;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const state = updaterState(d);
  const blocker = updateBlocker(d);
  useFocusTrap(popup, { onEscape: onClose });

  useLayoutEffect(() => {
    const place = () => {
      if (!popup.current || !anchor.current) return;
      const rect = anchor.current.getBoundingClientRect();
      popup.current.style.left = `${Math.max(12, Math.min(rect.right + 12, innerWidth - popup.current.offsetWidth - 12))}px`;
      popup.current.style.bottom = `${Math.max(12, innerHeight - rect.bottom)}px`;
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchor]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!popup.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [anchor, onClose]);

  const openDialog = (kind: 'confirm' | 'progress') => {
    onClose();
    setUpdateDialog(kind);
  };

  const node = (
    <div
      ref={popup}
      className="version-popup"
      role="dialog"
      aria-label="Docket installation and updates"
      data-version-popup=""
      tabIndex={-1}
      style={{ position: 'fixed' }}
    >
      <div className="version-popup-head">
        <strong>Installation and updates</strong>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <dl className="version-popup-facts">
        <dt>Running</dt>
        <dd>Docket {d.running.version}</dd>
        <dt>Newest release</dt>
        <dd>
          {d.newest ? (
            <>
              Docket {d.newest.version} ·{' '}
              <a href={d.newest.notes_url} target="_blank" rel="noreferrer">
                What’s new
              </a>
            </>
          ) : (
            'Up to date'
          )}
        </dd>
        <dt>Updater</dt>
        <dd>
          {state === 'connected' && d.updater ? (
            <>
              <Chip kind="ok">Connected</Chip> · last seen{' '}
              <span title={isoTitle(d.updater.last_seen_at)}>
                {formatAgo(d.updater.last_seen_at)}
              </span>
            </>
          ) : (
            <Chip kind={state === 'not_installed' ? 'neutral' : 'warn'}>
              {state === 'not_installed' ? 'Not installed' : 'Not connected'}
            </Chip>
          )}
        </dd>
        <dt>Last attempt</dt>
        <dd>
          {d.attempt ? (
            <>
              Docket {d.attempt.version} ·{' '}
              {d.attempt.outcome ? (
                <Chip kind={OUTCOME_CHIP[d.attempt.outcome].kind}>
                  {OUTCOME_CHIP[d.attempt.outcome].label}
                </Chip>
              ) : (
                <Chip kind="info">{d.attempt.stalled ? 'Stalled' : 'Running'}</Chip>
              )}
            </>
          ) : (
            'None yet'
          )}
        </dd>
      </dl>
      {attemptNeedsAck(d.attempt) && (
        <p className="version-popup-failure" role="status">
          {outcomeShort(d.attempt)} Acknowledge it in Details.
        </p>
      )}
      {d.request?.state === 'pending' && (
        <p>Waiting for the updater to start the update to {d.request.version}.</p>
      )}
      {state !== 'connected' && (
        <div className="version-popup-steps">
          <strong>{state === 'not_installed' ? 'Install the updater' : 'Start the updater'}</strong>
          <ol>
            {UPDATER_STEPS.map((step) => (
              <li key={step.code}>
                {step.text}
                <code>{step.code}</code>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="version-popup-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={!!blocker}
          aria-describedby={blocker ? 'version-update-blocker' : undefined}
          onClick={() => openDialog('confirm')}
        >
          Update…
        </Button>
        {(d.attempt || d.request) && (
          <Button size="sm" onClick={() => openDialog('progress')}>
            {attemptNeedsAck(d.attempt) ? 'Details and acknowledge' : 'Show progress'}
          </Button>
        )}
        <Link to={paths.settings()} onClick={onClose}>
          Settings → Updates
        </Link>
      </div>
      {blocker && (
        <p className="version-popup-blocker" id="version-update-blocker">
          {blocker.text}
        </p>
      )}
    </div>
  );
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}

/** Always visible below Health, including when no update is available. */
export function VersionIndicator({ enabled }: { enabled: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const boot = useBootstrap();
  const noProjects = boot.isSuccess && boot.data.projects.length === 0;
  const query = useUpdater(enabled && !noProjects);
  const { data } = query;
  const [open, setOpen] = useState(false);
  const running = data?.running.version ?? boot.data?.server_version;
  if (!enabled || noProjects || !running) return null;
  const state = data ? indicatorState(data) : query.isError ? 'unavailable' : 'loading';
  return (
    <div className="version-wrap" data-version-indicator="" data-state={state}>
      <button
        ref={button}
        type="button"
        className={`version-indicator version-${state}`}
        aria-haspopup={data ? 'dialog' : undefined}
        aria-expanded={data ? open : undefined}
        disabled={!data}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="cycle" small />
        <span className="version-label">
          <span>Docket {running}</span>{' '}
          <span className="version-message">
            {data
              ? indicatorMessage(data, indicatorState(data))
              : query.isError
                ? 'Update status unavailable'
                : 'Checking updates'}
          </span>
        </span>
        {data && state !== 'current' && <span className="version-dot" aria-hidden="true" />}
      </button>
      {open && data && <VersionPopup d={data} onClose={() => setOpen(false)} anchor={button} />}
    </div>
  );
}
