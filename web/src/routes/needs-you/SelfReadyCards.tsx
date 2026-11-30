import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { STATUS_LABELS, type SelfReadiedRow, type Status } from '@docket/shared';
import { Button, Card, CardHeader } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { HelpLink } from '../../help/HelpLink';
import { queryKeys } from '../../lib/api';
import { formatDay, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { errorText } from '../agent-files/install-common';

/**
 * Self-readied tickets (DKT-60 FR-306; UI_SPEC §6.1): a ticket added to its
 * epic after the epic started and moved to Ready by the label that created
 * it is a card each, counted as for you, until you acknowledge it. Actions:
 * *Acknowledge* (the card leaves; Undo), *Back to Planning* (moves it as you;
 * Undo) and *Cancel…* (the usual confirm with an optional reason). It never
 * blocks a claim, so the ticket may already be In progress.
 */
export function SelfReadyCards({ rows }: { rows: readonly SelfReadiedRow[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="mb shared-qs" data-card="self-readied">
      {rows.map((r) => (
        <SelfReadyCard key={r.item_id} row={r} />
      ))}
    </div>
  );
}

function SelfReadyCard({ row: r }: { row: SelfReadiedRow }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const run = async <T extends { mutation_id: string }>(fn: () => Promise<T>, success: string) => {
    setBusy(true);
    try {
      return await runOwnerMutation(fn, { success, refetch: [queryKeys.all] });
    } catch (err) {
      showToast(errorText(err));
      return null;
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: queryKeys.all });
    }
  };
  const status = r.status ? (STATUS_LABELS[r.status as Status] ?? r.status) : null;
  return (
    <Card className="sq-card selfready-card" data-self-ready-card={r.item_id}>
      <CardHeader
        title={<span id={titleId}>Added mid-flight and readied by its creator</span>}
        extra={<HelpLink anchor="needs-you.for-you" />}
      />
      <div className="pad" style={{ paddingTop: 0 }}>
        <p className="row" style={{ margin: '0 0 6px', minWidth: 0 }}>
          <Link to={paths.item(r.item_id)} className="mono">
            {r.item_id}
          </Link>
          <span className="tt">{r.title}</span>
          {status && <span className="src">· {status}</span>}
        </p>
        <p className="src" style={{ margin: '0 0 4px' }}>
          Epic{' '}
          <Link to={paths.item(r.epic)} className="mono">
            {r.epic}
          </Link>
          {r.lead ? ` · ${r.lead} is working on it` : ''}
        </p>
        <p className="src" style={{ margin: '0 0 8px' }} title={isoTitle(r.readied_at)}>
          Created and readied by {r.label} · {formatDay(r.readied_at)}
        </p>
        {confirm ? (
          <CancelConfirm
            row={r}
            busy={busy}
            onCancel={(reason) =>
              void run(
                () =>
                  apiClient['items.cancel']({
                    params: { id: r.item_id },
                    body: { expected_version: r.version, ...(reason ? { reason } : {}) },
                  }),
                `Canceled ${r.item_id}.`,
              )
            }
            onKeep={() => {
              setConfirm(false);
              cancelRef.current?.focus();
            }}
          />
        ) : (
          <div className="row wrap" style={{ gap: 6 }}>
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              aria-describedby={titleId}
              onClick={() =>
                void run(
                  () =>
                    apiClient['items.acknowledgeSelfReady']({
                      params: { id: r.item_id },
                      body: { expected_version: r.version },
                    }),
                  `Acknowledged ${r.item_id}.`,
                )
              }
            >
              Acknowledge
            </Button>
            {r.status === 'ready' && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-describedby={titleId}
                onClick={() =>
                  void run(
                    () =>
                      apiClient['items.patch']({
                        params: { id: r.item_id },
                        body: { expected_version: r.version, status: 'planning' },
                      }),
                    `Moved ${r.item_id} back to Planning.`,
                  )
                }
              >
                Back to Planning
              </Button>
            )}
            <Button
              ref={cancelRef}
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-describedby={titleId}
              onClick={() => setConfirm(true)}
            >
              Cancel…
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function CancelConfirm({
  row,
  busy,
  onCancel,
  onKeep,
}: {
  row: SelfReadiedRow;
  busy: boolean;
  onCancel: (reason: string) => void;
  onKeep: () => void;
}) {
  const [reason, setReason] = useState('');
  const keep = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  useEffect(() => keep.current?.focus(), []);
  return (
    <div
      role="group"
      aria-label={`Cancel ${row.item_id}`}
      data-cancel-confirm=""
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onKeep();
        }
      }}
    >
      <label htmlFor={reasonId}>
        <b>Cancel {row.item_id}?</b> Optional reason
      </label>
      {row.lead && (
        <div className="src">{row.lead} is working on this; its run will be interrupted.</div>
      )}
      <input
        id={reasonId}
        className="input"
        value={reason}
        maxLength={4000}
        onChange={(e) => setReason(e.target.value)}
        autoComplete="off"
      />
      <div className="row" style={{ gap: 6, marginTop: 6 }}>
        <Button ref={keep} size="sm" onClick={onKeep}>
          Keep item
        </Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={() => onCancel(reason.trim())}>
          Cancel item
        </Button>
      </div>
    </div>
  );
}

/** The epic page's *Acknowledge* beside a self-readied ticket (UI_SPEC §6.3; Undo in the toast). */
export function AcknowledgeSelfReady({ id }: { id: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const acknowledge = async () => {
    setBusy(true);
    try {
      await runOwnerMutation(
        () => apiClient['items.acknowledgeSelfReady']({ params: { id }, body: {} }),
        { success: `Acknowledged ${id}.`, refetch: [queryKeys.all] },
      );
    } catch (err) {
      showToast(errorText(err));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: queryKeys.all });
    }
  };
  return (
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void acknowledge()}>
      Acknowledge {id}
    </Button>
  );
}
