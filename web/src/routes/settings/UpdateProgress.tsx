import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { UpdateAttempt, UpdaterStatusResponse } from '@docket/shared';
import { Button, Callout, Chip, Dialog, Icon, type IconName } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatStamp, isoTitle, plural } from '../../lib/format';
import { errorText } from '../agent-files/install-common';
import {
  attemptNeedsAck,
  attemptRunning,
  currentStage,
  failedStage,
  isRestarting,
  OUTCOME_CHIP,
  STAGE_STATE_TEXT,
  STAGE_TEXT,
  stageRows,
  type StageView,
} from './updateModel';
import './updates.css';

const STATE_ICON: Record<StageView, IconName> = {
  waiting: 'clock',
  running: 'cycle',
  passed: 'check',
  failed: 'failed',
  skipped: 'chev',
  held: 'pause',
};

/** "The update failed at Check it’s healthy: …" — the stage name in words. */
function stageName(a: UpdateAttempt, fallback = 'an unknown stage'): string {
  const s = failedStage(a);
  return s ? STAGE_TEXT[s.stage] : fallback;
}

/** The outcome sentence (UI_SPEC §6.7f). `running` is the version Docket runs now. */
export function outcomeText(a: UpdateAttempt, running: string): string {
  const failed = failedStage(a);
  const reason = a.detail ?? failed?.detail ?? 'no reason was reported';
  switch (a.outcome) {
    case 'updated':
      return `Docket is now ${a.version}.`;
    case 'held':
      return `Nothing changed: ${trimStop(reason)}.`;
    case 'rolled_back': {
      const at = a.restore_point ? formatStamp(a.restore_point.at) : 'before the swap';
      return `The update failed at ${stageName(a)}: ${trimStop(failed?.detail ?? reason)}. Docket is back on ${running} with the backup from ${at}. Changes made after ${at} were lost.`;
    }
    case 'rollback_failed':
      return `The update failed at ${stageName(a)}: ${trimStop(failed?.detail ?? reason)}, and rolling back failed too.`;
    default:
      return '';
  }
}

/** One sentence for the notice: the outcome, short. */
export function outcomeShort(a: UpdateAttempt): string {
  switch (a.outcome) {
    case 'held':
      return `The update to ${a.version} was held. Nothing changed.`;
    case 'rolled_back':
      return `The update to ${a.version} failed and Docket rolled back.`;
    case 'rollback_failed':
      return `The update to ${a.version} failed and the rollback failed too.`;
    default:
      return `Docket updated to ${a.version}.`;
  }
}

const trimStop = (s: string) => s.replace(/[.\s]+$/, '');

function StageList({ attempt }: { attempt: UpdateAttempt }) {
  const rows = stageRows(attempt);
  return (
    <ol className="upd-stages" data-update-stages="">
      {rows.map((r) => (
        <li key={r.stage} data-stage={r.stage} data-state={r.state}>
          <span className={`upd-stage-icon upd-${r.state}`}>
            <Icon name={STATE_ICON[r.state]} small />
          </span>
          <span className="upd-stage-name">{STAGE_TEXT[r.stage]}</span>
          <span className="upd-stage-state">{STAGE_STATE_TEXT[r.state]}</span>
          {r.detail && <span className="src upd-stage-detail">{r.detail}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Runs the restart ended and whether the parked runs were kept (FR-029). */
function RunsAfter({ attempt }: { attempt: UpdateAttempt }) {
  const swapped = attempt.stages.some((s) => s.stage === 'swap');
  if (!swapped && attempt.runs_ended.length === 0 && attempt.parked_kept === null) return null;
  return (
    <div className="upd-runs" data-update-runs="">
      {attempt.runs_ended.length === 0 ? (
        <p>No run was ended by the restart.</p>
      ) : (
        <>
          <p>The restart ended {plural(attempt.runs_ended.length, 'run')}:</p>
          <ul className="upd-runlist">
            {attempt.runs_ended.map((r) => (
              <li key={r} className="mono">
                {r}
              </li>
            ))}
          </ul>
        </>
      )}
      {attempt.parked_kept === true && <p data-parked-kept="yes">Parked runs were kept.</p>}
      {attempt.parked_kept === false && (
        <p data-parked-kept="no">Some parked runs were not kept.</p>
      )}
    </div>
  );
}

function Outcome({ attempt, running }: { attempt: UpdateAttempt; running: string }) {
  if (!attempt.outcome) return null;
  const chip = OUTCOME_CHIP[attempt.outcome];
  const tone = attempt.outcome === 'updated' ? 'ok' : attempt.outcome === 'held' ? 'warn' : 'bad';
  return (
    <div className="upd-outcome" data-outcome={attempt.outcome}>
      <h3 className="upd-h3">
        Outcome <Chip kind={chip.kind}>{chip.label}</Chip>
      </h3>
      <Callout tone={tone}>
        <p>{outcomeText(attempt, running)}</p>
        {attempt.outcome === 'rollback_failed' && attempt.detail && (
          <p className="upd-recovery" data-update-recovery="">
            From the updater’s report: {attempt.detail}
          </p>
        )}
      </Callout>
      {attempt.restore_point && attempt.outcome !== 'updated' && (
        <p className="src">
          Restore point: {attempt.restore_point.backup}, taken{' '}
          <span title={isoTitle(attempt.restore_point.at)}>
            {formatStamp(attempt.restore_point.at)}
          </span>
          .
        </p>
      )}
      <RunsAfter attempt={attempt} />
    </div>
  );
}

/**
 * The progress view (UI_SPEC §6.7f, `data-view="update-progress"`): the
 * stages with live state, "Docket is restarting" during the swap and the
 * health check, and the outcome with the runs the restart ended and the
 * parked runs kept. *Acknowledge* dismisses a failed outcome (FR-026).
 */
export function UpdateProgressDialog({
  data,
  unreachable,
  onClose,
}: {
  data: UpdaterStatusResponse;
  /** The last `GET /api/updater` failed: Docket may be restarting. */
  unreachable: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { request, attempt } = data;

  const act = async (what: 'cancel' | 'acknowledge') => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      if (what === 'cancel') await apiClient['updater.cancel']({});
      else await apiClient['updater.acknowledge']({});
      await qc.invalidateQueries({ queryKey: queryKeys.updater() });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  // A waiting request comes first: it is newer than any attempt shown.
  const version = request?.version ?? attempt?.version ?? data.newest?.version ?? '';
  const restarting = isRestarting(attempt, unreachable);
  const now = attempt && attemptRunning(attempt) ? currentStage(attempt) : null;
  const needsAck = !request && attemptNeedsAck(attempt);

  return (
    <Dialog
      title={version ? `Updating Docket to ${version}` : 'Updating Docket'}
      onClose={onClose}
      className="upd-dlg"
      // Close first: the action buttons come and go as the attempt moves on (B34).
      initialFocus={() => closeRef.current}
      footer={
        <>
          {request?.state === 'pending' && (
            <Button onClick={() => void act('cancel')} aria-busy={sending || undefined}>
              Cancel request
            </Button>
          )}
          {request?.state === 'expired' && (
            <Button onClick={() => void act('cancel')} aria-busy={sending || undefined}>
              Dismiss
            </Button>
          )}
          {needsAck && (
            <Button
              variant="primary"
              onClick={() => void act('acknowledge')}
              aria-busy={sending || undefined}
            >
              Acknowledge
            </Button>
          )}
          <Button ref={closeRef} onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div data-view="update-progress" data-attempt={attempt?.id}>
        {request?.state === 'pending' && (
          <p data-update-request="pending">
            Waiting for the updater to start the update to {request.version}.
          </p>
        )}
        {request?.state === 'expired' && (
          <p data-update-request="expired">
            The updater didn’t start the update to {request.version} within 10 minutes. Nothing
            changed.
          </p>
        )}
        {!request && attempt && (
          <>
            {restarting && (
              <Callout className="upd-restarting">
                <span data-update-restarting="">
                  Docket is restarting. This page reconnects when it’s back.
                </span>
              </Callout>
            )}
            {attempt.stalled && attempt.outcome === null && (
              <Callout tone="warn">
                The updater hasn’t reported on this update for an hour. Check the updater on this
                computer.
              </Callout>
            )}
            <StageList attempt={attempt} />
            <Outcome attempt={attempt} running={data.running.version} />
          </>
        )}
        {!request && !attempt && <p>No update has run yet.</p>}
        {/* The running stage, announced politely (UI_SPEC §6.7f). */}
        <p className="sr" aria-live="polite" data-update-live="">
          {now
            ? `${STAGE_TEXT[now]}: running`
            : attempt?.outcome
              ? OUTCOME_CHIP[attempt.outcome].label
              : ''}
        </p>
        {error && (
          <Callout tone="bad" role="alert">
            {error}
          </Callout>
        )}
      </div>
    </Dialog>
  );
}
