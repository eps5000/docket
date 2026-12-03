import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { RouteResult } from '@docket/shared';
import { Button, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatClock, isoTitle } from '../../lib/format';
import { showToast, toastSuccess } from '../../lib/undo';

type Candidate = RouteResult<'questionSuccessors.list'>['candidates'][number];

const candidateName = (candidate: Candidate) =>
  `${candidate.label} · ${candidate.client} · ${candidate.item_id} · ${candidate.run_id} · ${candidate.location}`;

/** Owner's recovery control for an answered no-claim question. */
export function QuestionSuccessor({ itemId, questionId }: { itemId: string; questionId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: queryKeys.questionSuccessors(itemId, questionId),
    queryFn: () => apiClient['questionSuccessors.list']({ params: { id: questionId } }),
    refetchInterval: (query) =>
      query.state.data?.status === 'not_session_bound' ||
      query.state.data?.status === 'routed_to_lead'
        ? false
        : 10_000,
    retry: false,
  });
  const view = query.data;
  if (view?.status === 'routed_to_lead') return <span className="src">{view.note}</span>;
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
      showToast(err instanceof Error ? err.message : 'Could not confirm this successor.');
    } finally {
      setBusy(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.item(itemId) }),
        qc.invalidateQueries({ queryKey: queryKeys.family('needsYou') }),
        qc.invalidateQueries({ queryKey: queryKeys.bootstrap() }),
      ]);
    }
  };
  return (
    <>
      <span className="src">
        {' '}
        Asking session lost: {view.question.client} · {view.question.label}, asked since{' '}
        <time title={isoTitle(view.question.since)}>{formatClock(view.question.since)}</time>.
      </span>{' '}
      {view.candidates.length ? (
        <Button size="sm" onClick={() => setOpen(true)}>
          Choose successor
        </Button>
      ) : (
        <span className="src">
          No live successor session is available. The coordinator can arrange one.
        </span>
      )}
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
