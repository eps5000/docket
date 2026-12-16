import { useEffect, useId, useRef, useState } from 'react';
import type { QuestionEntryItem, QuestionSet } from '@docket/shared';
import { Button } from '../../components/kit';
import { StepPanel } from './StepPanel';
import './answerLater.css';

/** Shown when an older server sends no reason and no ticket is left. */
const NO_TICKET =
  'Answer later isn’t possible: no ticket of this epic that hasn’t started can wait for it.';

/**
 * *Answer later…* (DKT-655; UI_SPEC §6.3): the owner picks the ticket that
 * needs the answer, and Docket asks again when that ticket is next. It stands
 * in the window's footer; its fields open under the question (`StepPanel`).
 * Docket says whether it is offered (`can.later`), why it isn't possible
 * (`can.later_refusal`) and which tickets can be picked (`QuestionSet.tickets`:
 * of this epic, not started, not next yet); the ticket that asked is left out,
 * because it needs the answer now. Nothing here decides when a ticket is next.
 */
export function AnswerLater({
  question,
  tickets,
  onPick,
}: {
  question: QuestionEntryItem;
  tickets: QuestionSet['tickets'];
  /** The window puts the question off until this ticket and goes on. */
  onPick: (ticketId: string) => void;
}) {
  const fieldId = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const offered = tickets.filter((t) => t.item_id !== question.item_id);
  const [picked, setPicked] = useState(offered[0]?.item_id ?? '');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLSelectElement>(null);
  /** With nothing to pick, the focus goes to *Cancel*, inside the fields, so Esc closes only them. */
  const cancelRef = useRef<HTMLButtonElement>(null);
  const refusal = question.can.later_refusal ?? (offered.length === 0 ? NO_TICKET : null);
  const ticket = offered.some((t) => t.item_id === picked) ? picked : (offered[0]?.item_id ?? '');

  // The fields open under the question: the focus goes there, and back to the button after.
  useEffect(() => {
    if (!open) return;
    const target = fieldRef.current ?? cancelRef.current;
    target?.scrollIntoView?.({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, [open]);

  const cancel = () => {
    setOpen(false);
    buttonRef.current?.focus();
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
        Answer later…
      </Button>
      {open && (
        <StepPanel>
          {/* `data-inline-editor`: Esc here closes these fields, not the window (focus.ts). */}
          <div
            className="answer-later"
            id={panelId}
            role="group"
            {...(refusal ? { 'aria-label': 'Answer later' } : { 'aria-labelledby': fieldId })}
            data-inline-editor=""
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              cancel();
            }}
          >
            {refusal ? (
              <>
                <p className="answer-later-why">{refusal}</p>
                <div className="answer-later-acts">
                  <Button ref={cancelRef} variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <>
                <label className="f" id={fieldId} htmlFor={`${fieldId}-ticket`}>
                  Ask me again when this ticket is next
                </label>
                <div className="answer-later-acts">
                  <select
                    id={`${fieldId}-ticket`}
                    ref={fieldRef}
                    value={ticket}
                    onChange={(event) => setPicked(event.target.value)}
                  >
                    {offered.map((t) => (
                      <option key={t.item_id} value={t.item_id}>
                        {`${t.item_id} ${t.title}`}
                      </option>
                    ))}
                  </select>
                  <Button
                    onClick={() => {
                      if (ticket) onPick(ticket);
                    }}
                  >
                    Ask me then
                  </Button>
                  <Button variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                </div>
                <p className="src">
                  That ticket can’t start without your answer. Everything else goes on.
                </p>
              </>
            )}
          </div>
        </StepPanel>
      )}
    </>
  );
}
