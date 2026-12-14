import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { RouteResult } from '@docket/shared';
import { Button, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatClock, isoTitle } from '../../lib/format';
import { showErrorToast, toastSuccess } from '../../lib/undo';

type Candidate = RouteResult<'questionSuccessors.list'>['candidates'][number];

const candidateName = (candidate: Candidate) =>
  `${candidate.label} · ${candidate.client} · ${candidate.item_id} · ${candidate.run_id} · ${candidate.location}`;

/** Owner's recovery control for an answered no-claim or no-lead question. */
export function QuestionSuccessor({
  itemId,
  epicId,
  questionId,
  hasLead = true,
  compact = false,
  open: controlledOpen,
  onOpenChange,
}: {
  itemId: string;
  /** Refresh the epic headline too when its chosen question came from a ticket. */
  epicId?: string;
  questionId: string;
  hasLead?: boolean;
  /** The epic header keeps the delivery explanation under Details. */
  compact?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    else onOpenChange?.(next);
  };
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mootOpen, setMootOpen] = useState(false);
  const [mootReason, setMootReason] = useState('');
  const query = useQuery({
    queryKey: queryKeys.questionSuccessors(itemId, questionId),
    queryFn: () => apiClient['questionSuccessors.list']({ params: { id: questionId } }),
    refetchInterval: (query) => (query.state.data?.status === 'not_session_bound' ? false : 10_000),
    retry: false,
  });
  const view = query.data;
  const awaitingClaimant =
    !!view?.note && (view.status === 'not_session_bound' || view.status === 'lost');
  const canMarkMoot =
    !hasLead && !!view && !['unanswered', 'delivered', 'withdrawn'].includes(view.status);
  const markMoot = async () => {
    if (!mootReason.trim() || busy) return;
    setBusy(true);
    try {
      const result = await apiClient['questions.dismiss']({
        params: { id: questionId },
        body: { reason: mootReason.trim() },
      });
      toastSuccess('Marked this answer moot.', result.mutation_id);
      setMootOpen(false);
      setMootReason('');
    } catch (err) {
      showErrorToast(err, 'Could not mark this answer moot.');
    } finally {
      setBusy(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.item(itemId) }),
        ...(epicId && epicId !== itemId
          ? [qc.invalidateQueries({ queryKey: queryKeys.item(epicId) })]
          : []),
        qc.invalidateQueries({ queryKey: queryKeys.questionSuccessors(itemId, questionId) }),
        qc.invalidateQueries({ queryKey: queryKeys.family('needsYou') }),
        qc.invalidateQueries({ queryKey: queryKeys.bootstrap() }),
      ]);
    }
  };
  const mootControl =
    canMarkMoot && !compact ? (
      <>
        <Button size="sm" onClick={() => setMootOpen(true)}>
          Mark answer moot
        </Button>
        {mootOpen && (
          <Dialog
            title="Mark answer moot"
            onClose={() => setMootOpen(false)}
            footer={
              <>
                <DialogCancel onClick={() => setMootOpen(false)}>Cancel</DialogCancel>
                <Button
                  variant="primary"
                  disabled={!mootReason.trim() || busy}
                  onClick={() => void markMoot()}
                >
                  Mark moot
                </Button>
              </>
            }
          >
            <label htmlFor={`moot-reason-${questionId}`}>Reason</label>
            <textarea
              id={`moot-reason-${questionId}`}
              value={mootReason}
              onChange={(event) => setMootReason(event.target.value)}
              maxLength={500}
              rows={3}
            />
          </Dialog>
        )}
      </>
    ) : null;
  const nextClaimant =
    awaitingClaimant && !compact ? (
      <span className="src" role="status">
        {view.note}
      </span>
    ) : null;
  if (compact && view?.status !== 'lost') return null;
  if (view?.status === 'routed_to_lead')
    return (
      <>
        <span className="src" role="status">
          {view.note}
        </span>{' '}
        {mootControl}
      </>
    );
  if (view?.status === 'asker_live')
    return (
      <>
        <span className="src" role="status">
          Answer not yet delivered. The asking agent can read it.
        </span>{' '}
        {mootControl}
      </>
    );
  if (view?.status === 'successor_live')
    return (
      <>
        <span className="src" role="status">
          Answer available to the chosen successor.
        </span>{' '}
        {mootControl}
      </>
    );
  if (view?.status === 'not_session_bound')
    return (
      <>
        {nextClaimant} {mootControl}
      </>
    );
  if (!view || view.status !== 'lost') return null;
  const candidate = view.candidates.find((c) => c.handle === selected) ?? null;
  const submit = async () => {
    if (!candidate || busy) return;
    setBusy(true);
    try {
      const result = await apiClient['questionSuccessors.review']({
        params: { id: questionId },
        body: { handle: candidate.handle },
      });
      toastSuccess(
        `Confirmed ${candidateName(candidate)} as the answer's successor.`,
        result.mutation_id,
      );
      setOpen(false);
      setSelected(null);
    } catch (err) {
      showErrorToast(err, 'Could not confirm this successor.');
    } finally {
      setBusy(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.item(itemId) }),
        ...(epicId && epicId !== itemId
          ? [qc.invalidateQueries({ queryKey: queryKeys.item(epicId) })]
          : []),
        qc.invalidateQueries({ queryKey: queryKeys.questionSuccessors(itemId, questionId) }),
        qc.invalidateQueries({ queryKey: queryKeys.family('needsYou') }),
        qc.invalidateQueries({ queryKey: queryKeys.bootstrap() }),
      ]);
    }
  };
  return (
    <>
      {nextClaimant}
      {mootControl}
      {!compact && (
        <span className="src">
          {' '}
          Asking session lost: {view.question.client} · {view.question.label}, asked since{' '}
          <time title={isoTitle(view.question.since)}>{formatClock(view.question.since)}</time>.
        </span>
      )}{' '}
      {view.candidates.length > 0 && controlledOpen === undefined ? (
        <Button size="sm" onClick={() => setOpen(true)}>
          Choose successor
        </Button>
      ) : !awaitingClaimant && !compact ? (
        <span className="src">
          No live successor session is available. The coordinator can arrange one.
        </span>
      ) : null}
      {open && (
        <Dialog
          title="Choose a successor session"
          onClose={() => setOpen(false)}
          footer={
            <>
              <DialogCancel onClick={() => setOpen(false)}>Cancel</DialogCancel>
              <Button variant="primary" disabled={!candidate || busy} onClick={() => void submit()}>
                {candidate
                  ? `Confirm ${candidate.label} · ${candidate.run_id}`
                  : 'Select a session'}
              </Button>
            </>
          }
        >
          <p>The selected session will receive this answer once through get_item.</p>
          <fieldset>
            <legend>Live sessions</legend>
            {view.candidates.map((c) => (
              <label key={c.handle} className="row">
                <input
                  type="radio"
                  name={`successor-${questionId}`}
                  value={c.handle}
                  checked={selected === c.handle}
                  onChange={() => setSelected(c.handle)}
                />
                <span>
                  {c.recommended && <strong>Recommended · </strong>}
                  {candidateName(c)} · connected{' '}
                  <time title={isoTitle(c.connected_since)}>{formatClock(c.connected_since)}</time>
                </span>
              </label>
            ))}
          </fieldset>
        </Dialog>
      )}
    </>
  );
}
