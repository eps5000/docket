import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type {
  PlanningDocumentLink,
  QuestionEntryItem,
  QuestionForm,
  QuestionSet,
} from '@docket/shared';
import { Button, Callout, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { showToast } from '../../lib/undo';
import { Agreed, Discuss } from '../questions/Discuss';
import { StepPanelSlot } from '../questions/StepPanel';
import { forgetDraft, keepFormDraft, keptFormDraft } from '../questions/drafts';
import { PICK_DROPPED } from '../questions/outcomesChanged';
import {
  afterSave,
  openQuestionWindow,
  readQuestionSet,
  showsWindow,
  startOpening,
} from '../questions/openQuestions';
import { MISSING_TEXT, QuestionFields, answerFields, recommendedOption } from './QuestionFields';
import { useSteer } from './steer';
import './question-answer.css';

/** How long *Answer* shows no sign of work while the questions are read. */
const OPENING_DELAY_MS = 200;

/**
 * The plain question's action (decision 47; UI_SPEC §6.1, §6.3): the
 * recommended option and *Answer*. It first reads what is open on the epic
 * (DKT-306): several questions open the questions window, one opens the answer
 * dialog. What the owner types is kept (`drafts.ts`), so closing either by
 * accident doesn't lose it.
 */
export function QuestionAnswer({
  itemId,
  questionId,
  question,
  form,
  agent,
  askedAt,
  documents,
  linkEvidence,
  buttonLabel,
  open: controlledOpen,
  onOpenChange,
  onRead,
  openedAt: controlledOpenedAt,
}: {
  itemId: string;
  questionId: string;
  question: string;
  form: QuestionForm | null;
  agent: string;
  askedAt?: string;
  documents?: readonly PlanningDocumentLink[];
  linkEvidence?: readonly string[];
  /** The button's accessible name; it must contain "Answer". */
  buttonLabel: string;
  /** A page header may supply the trigger and control the same dialog. */
  open?: boolean;
  /**
   * `handedOver`: nothing opened here, because the questions window did or
   * another *Answer* button was pressed. The focus belongs there now.
   */
  onOpenChange?: (open: boolean, handedOver?: boolean) => void;
  /** The questions are read: the trigger no longer has to show that it is working. */
  onRead?: () => void;
  openedAt?: number;
}) {
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  // The question whose answer is on its way. A page can show the next question
  // before the answer is confirmed here, and that one must not open by itself.
  const [sending, setSending] = useState<string | null>(null);
  const latest = useRef({ questionId, sending });
  useEffect(() => {
    latest.current = { questionId, sending };
  });
  const showing = controlledOpen ?? open;
  const close = (handedOver = false) => {
    setSending(null);
    if (controlledOpen === undefined) setOpen(false);
    else if (handedOver) onOpenChange?.(false, true);
    else onOpenChange?.(false);
  };
  const sent = (id: string, saved: boolean) => {
    const now = latest.current;
    if (now.sending === id) setSending(null);
    // Closed meanwhile and opened again for another question: that one stays.
    if (saved && (now.sending === id || now.questionId === id)) close();
  };
  return (
    <>
      {controlledOpen === undefined && (
        <AnswerButton
          label={buttonLabel}
          reading={reading}
          onClick={() => {
            if (open) return;
            setOpenedAt(Date.now());
            setReading(true);
            setOpen(true);
          }}
        />
      )}
      {showing && (
        <OneQuestion questionId={questionId} sending={sending}>
          {(swapped) => (
            <ReadFirst
              // Another question starts again from its own read, with its own text.
              // Until then nothing of the old one is there to be sent to it.
              key={questionId}
              itemId={itemId}
              questionId={questionId}
              onRead={() => {
                setReading(false);
                onRead?.();
              }}
              onElsewhere={() => close(true)}
            >
              {(set) => (
                <QuestionDialog
                  itemId={itemId}
                  questionId={questionId}
                  question={question}
                  form={form}
                  set={set}
                  agent={agent}
                  askedAt={askedAt}
                  documents={documents}
                  linkEvidence={linkEvidence}
                  openedAt={controlledOpenedAt ?? openedAt}
                  swapped={swapped}
                  onSending={() => setSending(questionId)}
                  onSent={(saved) => sent(questionId, saved)}
                  onClose={() => close()}
                />
              )}
            </ReadFirst>
          )}
        </OneQuestion>
      )}
    </>
  );
}

/**
 * Mounted while something is open. The page can change the question under it:
 * then the next one shows, but not while the answer to the old one is sent.
 */
function OneQuestion({
  questionId,
  sending,
  children,
}: {
  questionId: string;
  sending: string | null;
  /** `swapped`: the owner didn't open this question, it took another one's place. */
  children: (swapped: boolean) => ReactNode;
}) {
  const [first] = useState(questionId);
  if (sending !== null && sending !== questionId) return null;
  return children(questionId !== first);
}

/** It keeps the focus and its name while it works; a second press does nothing. */
function AnswerButton({
  label,
  reading,
  onClick,
}: {
  label: string;
  reading: boolean;
  onClick: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => setSlow(true), OPENING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [reading]);
  return (
    <Button
      size="sm"
      variant="primary"
      aria-label={slow ? `Opening… ${label}` : label}
      aria-busy={reading || undefined}
      aria-disabled={reading || undefined}
      onClick={onClick}
    >
      {slow ? 'Opening…' : 'Answer'}
    </Button>
  );
}

/**
 * Reads the questions once and decides what opens. The server refuses the read
 * while several questions are switched off, so the page needs no field for the
 * switch; then, and when Docket can't be reached, today's dialog opens. When
 * another *Answer* button is pressed first, that one opens and this one doesn't.
 */
function ReadFirst({
  itemId,
  questionId,
  onRead,
  onElsewhere,
  children,
}: {
  itemId: string;
  questionId: string;
  onRead: () => void;
  /** Nothing opens here: the questions window did, or another button was pressed. */
  onElsewhere: () => void;
  /** What was read; null when it couldn't be. */
  children: (set: QuestionSet | null) => ReactNode;
}) {
  const [dialog, setDialog] = useState<{ set: QuestionSet | null } | null>(null);
  const latest = useRef({ onRead, onElsewhere });
  useEffect(() => {
    latest.current = { onRead, onElsewhere };
  });
  useEffect(() => {
    const giveWay = () => {
      latest.current.onRead();
      latest.current.onElsewhere();
    };
    const opening = startOpening(giveWay);
    if (!opening) {
      giveWay();
      return;
    }
    const read = async () => {
      const save = afterSave();
      if (save) await save;
      if (!opening.isCurrent()) return;
      const set = await readQuestionSet(itemId, questionId);
      if (!opening.isCurrent()) return;
      if (set && showsWindow(set)) {
        openQuestionWindow(set, questionId);
        giveWay();
        return;
      }
      opening.showed();
      latest.current.onRead();
      setDialog({ set });
    };
    void read();
    return opening.end;
  }, [itemId, questionId]);
  return dialog && children(dialog.set);
}

/** "Recommended: Per serving", under the question on the row and the banner. */
export function RecommendedLine({ form }: { form: QuestionForm }) {
  return (
    <div className="q-rec">
      {form.gap?.kind === 'action' && (
        <div data-question-boundary="action">
          Uncovered field: {form.gap.uncovered_field}. Boundary: {form.gap.operation} on{' '}
          {form.gap.target} in {form.gap.environment} as {form.gap.role}.
        </div>
      )}
      {form.gap?.kind === 'non_action' && (
        <div data-question-boundary="non-action">
          Uncovered choice: {form.gap.choice}. Boundary: {form.gap.boundary}.
        </div>
      )}
      <span className="q-rec-tag">Recommended</span> {recommendedOption(form).label}
      {form.gap && (
        <ul aria-label="Option effects and downsides">
          {form.options.map((option) => (
            <li key={option.label}>
              {option.label}: {option.consequences}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QuestionDialog({
  itemId,
  questionId,
  question,
  form,
  set,
  agent,
  askedAt,
  documents,
  linkEvidence,
  openedAt,
  swapped,
  onSending,
  onSent,
  onClose,
}: {
  itemId: string;
  questionId: string;
  question: string;
  form: QuestionForm | null;
  set: QuestionSet | null;
  agent: string;
  askedAt?: string;
  documents?: readonly PlanningDocumentLink[];
  linkEvidence?: readonly string[];
  openedAt: number;
  /** It took the place of another question while the owner was answering that one. */
  swapped: boolean;
  onSending: () => void;
  /** The answer is saved, or not. The page can show another question by now. */
  onSent: (saved: boolean) => void;
  onClose: () => void;
}) {
  const entry: QuestionEntryItem | null = set?.questions.find((q) => q.id === questionId) ?? null;
  const kept = {
    id: questionId,
    form,
    version: entry?.version ?? null,
    set: set?.item_id ?? null,
  };
  const [opened] = useState(() => keptFormDraft(kept));
  const [typed, setTyped] = useState(opened);
  const { draft, grant } = typed;
  const [busy, setBusy] = useState(false);
  /** While the answer is sent its fields are read only, so nothing typed then is lost (DKT-648). */
  const type = (next: typeof typed) => {
    if (busy) return;
    setTyped(next);
    keepFormDraft(kept, next);
  };
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const otherRef = useRef<HTMLTextAreaElement>(null);
  const checkedRef = useRef<HTMLInputElement>(null);
  const [editingGrant, setEditingGrant] = useState(false);
  /** Where *Let's discuss* opens its fields: under the question. */
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const steer = useSteer(itemId);

  const send = async () => {
    if (busy) return;
    const answer = answerFields(form, draft, grant);
    if ('missing' in answer) {
      showToast(MISSING_TEXT[answer.missing]);
      if (answer.missing === 'grant') setEditingGrant(true);
      else if (answer.missing === 'answer') otherRef.current?.focus();
      else formRef.current?.querySelector<HTMLElement>('input[type="radio"]')?.focus();
      return;
    }
    setBusy(true);
    onSending();
    const res = await steer(
      () =>
        apiClient['items.answer']({
          params: { id: itemId },
          body: { question_id: questionId, ...answer.fields },
        }),
      `Answer posted to ${itemId}. Delivery is pending.`,
    );
    setBusy(false);
    if (res) forgetDraft(questionId);
    onSent(res !== null);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };
  const sendOnCtrlEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <StepPanelSlot value={panel}>
      <Dialog
        title={question}
        className="q-dialog"
        onClose={onClose}
        initialFocus={() =>
          // A key that was meant for the question before must not answer this one.
          swapped
            ? (formRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null)
            : (checkedRef.current ?? otherRef.current)
        }
        footer={
          <>
            <span className="src q-foot">
              After sending, check this item for delivery. The coordinator handles the relay.
            </span>
            {entry?.can.discuss && (
              <Discuss
                request={{ kind: 'question', id: entry.id, version: entry.version }}
                onDone={onClose}
              />
            )}
            <DialogCancel onClick={onClose}>Cancel</DialogCancel>
            <Button type="submit" form={formId} variant="primary" disabled={busy}>
              Send answer
            </Button>
          </>
        }
      >
        <form id={formId} ref={formRef} onSubmit={onSubmit}>
          {/* DKT-648: a kept Confirm outcomes was dropped, as the outcomes changed since. */}
          {opened.dropped && (
            <Callout tone="warn" role="status" className="q-dropped">
              <p>
                <b>{PICK_DROPPED.title}</b>
              </p>
              <p>{PICK_DROPPED.text}</p>
            </Callout>
          )}
          {entry && <Agreed question={entry} />}
          <QuestionFields
            itemId={itemId}
            agent={agent}
            askedAt={askedAt}
            documents={documents}
            linkEvidence={linkEvidence}
            form={form}
            entry={entry}
            draft={draft}
            locked={busy}
            onDraft={(next) => type({ draft: next, grant })}
            grant={grant}
            onGrant={(next) => type({ draft, grant: next })}
            openedAt={openedAt}
            editingGrant={editingGrant}
            onEditingGrant={setEditingGrant}
            checkedRef={checkedRef}
            otherRef={otherRef}
            onKeyDown={sendOnCtrlEnter}
          />
        </form>
        <div ref={setPanel} />
      </Dialog>
    </StepPanelSlot>
  );
}
