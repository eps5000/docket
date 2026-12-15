import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { ItemDetailResponse } from '@docket/shared';
import { Button, Dialog, DialogCancel, Section } from '../../../components/kit';
import { apiClient } from '../../../app/queryClient';
import { queryKeys } from '../../../lib/api';
import { paths } from '../../../lib/paths';
import { runOwnerMutation, showErrorToast } from '../../../lib/undo';
import { openToChange } from '../../questions/openQuestions';

/** Opens the questions window on this answer, to change it (DKT-668). */
async function change(itemId: string, questionId: string) {
  if (!(await openToChange(itemId, questionId)))
    showErrorToast('That answer can’t be opened now. Reload the page and try again.');
}

/**
 * The item's answers, newest first, each with *Change* while it can still be
 * changed (DKT-668). The newest stays visible after an agent reads it, with what
 * happens next; older answers also remain in Decisions.
 */
export function YourAnswersSection({ data }: { data: ItemDetailResponse }) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // Older servers still return the unanswered item record.
  const latest = data.latest_answer;
  const old = data.item.open_question;
  const answer =
    latest ??
    (old?.answer ? { question_id: old.id, question: old.text, answer: old.answer } : null);
  const answers = data.questions?.answers ?? [];
  if (!answer && answers.length === 0) return null;
  const status =
    answer && data.latest_question_status?.question_id === answer.question_id
      ? data.latest_question_status
      : null;
  const delivered = !!status?.read_by_agent_at;
  const canWithdraw = !delivered && !data.item.lead;
  const next = delivered
    ? 'An agent has your answer.'
    : data.item.lead
      ? 'The agent on this epic can read your answer.'
      : 'The next agent on this epic gets your answer.';
  const dismiss = async () => {
    if (!answer || !reason.trim() || busy) return;
    setBusy(true);
    try {
      const result = await runOwnerMutation(
        () =>
          apiClient['questions.dismiss']({
            params: { id: answer.question_id },
            body: { reason: reason.trim() },
          }),
        {
          success: 'Withdrew this answer.',
          refetch: [queryKeys.item(data.item.id), queryKeys.all],
        },
      );
      if (result) {
        setConfirm(false);
        setReason('');
        await queryClient.invalidateQueries({ queryKey: queryKeys.all });
      }
    } catch (error) {
      showErrorToast(error, 'Could not withdraw this answer.');
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) {
      setConfirm(false);
      setReason('');
    }
  };
  return (
    <Section sectionKey="your-answers" title="Your answers">
      {answers.length > 0 ? (
        <div className="stack1">
          {answers.map((a) => {
            const newest = a.question_id === answer?.question_id;
            return (
              <div key={a.question_id} className="stack1" data-answer={a.question_id}>
                <div className="src">{a.question}</div>
                <div>“{a.answer.text}”</div>
                {newest && <p className="src">{next}</p>}
                <div className="row wrap">
                  {a.can_change && (
                    <Button
                      size="sm"
                      aria-label={`Change: ${a.question}`}
                      onClick={() => void change(a.item_id, a.question_id)}
                    >
                      Change
                    </Button>
                  )}
                  {newest && canWithdraw && (
                    <Button size="sm" onClick={() => setConfirm(true)}>
                      Withdraw this answer
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          <Link to={`${paths.item(data.item.id, 'details')}#decisions`}>
            Older answers in Decisions
          </Link>
        </div>
      ) : (
        answer && (
          <div className="stack1">
            <div>“{answer.answer}”</div>
            <p className="src">{next}</p>
            <div className="row wrap">
              {canWithdraw && (
                <Button size="sm" onClick={() => setConfirm(true)}>
                  Withdraw this answer
                </Button>
              )}
              <Link to={`${paths.item(data.item.id, 'details')}#decisions`}>
                Older answers in Decisions
              </Link>
            </div>
          </div>
        )
      )}
      {confirm && answer && (
        <Dialog
          title="Withdraw this answer?"
          onClose={close}
          destructive
          footer={
            <>
              <DialogCancel disabled={busy} onClick={close} />
              <Button
                variant="primary"
                disabled={busy || !reason.trim()}
                onClick={() => void dismiss()}
              >
                Withdraw this answer
              </Button>
            </>
          }
        >
          <p>This removes the answer before an agent reads it. You can undo the change.</p>
          <label htmlFor={`withdraw-answer-${answer.question_id}`}>Reason</label>
          <textarea
            id={`withdraw-answer-${answer.question_id}`}
            className="input"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Dialog>
      )}
    </Section>
  );
}
