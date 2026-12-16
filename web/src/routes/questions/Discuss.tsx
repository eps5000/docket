import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  TEXT_LIMITS,
  type DiscussRequest,
  type QuestionEntryItem,
  type QuestionSet,
} from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { Button, Callout } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { showToast } from '../../lib/undo';
import { StepPanel } from './StepPanel';
import './discuss.css';

/**
 * *Let's discuss*, with an optional text (DKT-608; UI_SPEC §6.3). Its button
 * stands where it is put, in the window's footer or a page's actions; its
 * fields open under the question (`StepPanel`), or right after the button on a
 * page without one. The request takes any discussable request, so a review page
 * (DKT-657) and the document page (DKT-439) use it too.
 */
export function Discuss({
  request,
  onDone,
}: {
  /** `version`: the one the owner read. */
  request: DiscussRequest & { version: number };
  /** The discussion started: the new set, from the reply. */
  onDone: (set: QuestionSet) => void;
}) {
  const queryClient = useQueryClient();
  const fieldId = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const packet = request.kind === 'packet';
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  // The fields open under the question: the focus goes there, and back to the button after.
  useEffect(() => {
    if (!open) return;
    fieldRef.current?.scrollIntoView?.({ block: 'center' });
    fieldRef.current?.focus({ preventScroll: true });
  }, [open]);

  const cancel = () => {
    setOpen(false);
    setError(null);
    buttonRef.current?.focus();
  };

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const words = text.trim();
    try {
      const { set } = await apiClient['questions.discuss']({
        body: {
          request: { kind: request.kind, id: request.id },
          expected_version: request.version,
          ...(words ? { text: words } : {}),
        },
      });
      const discussed = set.questions.find((q) => q.id === request.id);
      // Only a lead in the epic's Docket chat talks there; any other agent reads it.
      showToast(
        packet
          ? 'In discussion. The agent will see your words with the review.'
          : discussed?.discussion?.chat
            ? 'In discussion. The talk is in the epic’s chat.'
            : 'In discussion. The agent will see your words on the question.',
      );
      const itemId = discussed?.item_id;
      void Promise.all(
        // A review (DKT-657) changes its page, its queue and the item's banners: read all again.
        (packet
          ? [queryKeys.all]
          : [
              queryKeys.family('needsYou'),
              queryKeys.bootstrap(),
              queryKeys.item(set.item_id),
              ...(itemId ? [queryKeys.item(itemId)] : []),
            ]
        ).map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      setOpen(false);
      onDone(set);
    } catch (err) {
      setError(
        err instanceof TypeError
          ? 'Docket can’t be reached, so nothing was changed. Try again in a moment.'
          : err instanceof Error && err.message
            ? err.message
            : 'Couldn’t start the talk. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        ref={buttonRef}
        variant="ghost"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? cancel() : setOpen(true))}
      >
        Let’s discuss
      </Button>
      {open && (
        <StepPanel>
          {/* `data-inline-editor`: Esc here closes these fields, not the window (focus.ts). */}
          <div
            className="discuss"
            id={panelId}
            role="group"
            aria-labelledby={fieldId}
            data-inline-editor=""
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              cancel();
            }}
          >
            {error && (
              <Callout tone="bad" role="alert">
                {error}
              </Callout>
            )}
            <label className="f" id={fieldId} htmlFor={`${fieldId}-text`}>
              What do you want to talk about? (optional)
            </label>
            <textarea
              id={`${fieldId}-text`}
              ref={fieldRef}
              className="input"
              value={text}
              maxLength={TEXT_LIMITS.question}
              readOnly={busy}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void start();
                }
              }}
            />
            <div className="discuss-acts">
              <Button
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) void start();
                }}
              >
                Start talking
              </Button>
              <Button variant="ghost" onClick={cancel}>
                Cancel
              </Button>
            </div>
            <p className="src">
              {packet
                ? 'The review stays open and the ticket stays in Review, but it stops counting in Needs you. The agent sends it again with what you agreed, or withdraws it. You can still decide it here.'
                : 'The question stays open but stops counting in Needs you. The agent asks again or withdraws it.'}
            </p>
          </div>
        </StepPanel>
      )}
    </>
  );
}

/**
 * A question the agent asked again after a talk: what was agreed comes first
 * (DKT-608), and only the answer here counts.
 */
export function Agreed({ question }: { question: Pick<QuestionEntryItem, 'agreed' | 'closed'> }) {
  if (question.agreed.length === 0 || question.closed) return null;
  return (
    <Callout className="qw-notice discuss-agreed">
      <b>Asked again after your talk</b>
      <p>What you agreed on:</p>
      <ul>
        {question.agreed.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      <p>Your answer here is what counts, not the talk.</p>
    </Callout>
  );
}
