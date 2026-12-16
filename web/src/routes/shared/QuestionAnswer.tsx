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
import { answerQuestion } from './answerQuestion';
import { showToast } from '../../lib/undo';
import {
  ChangedNotice,
  WithdrawnNotice,
  changeOf,
  newestReplacement,
  withdrawnLine,
  type QuestionChange,
} from '../questions/ChangedNotice';
import { Agreed, Discuss } from '../questions/Discuss';
import { StepPanelSlot } from '../questions/StepPanel';
import { forgetDraft, keepFormDraft, keptFormDraft } from '../questions/drafts';
import { PICK_DROPPED } from '../questions/outcomesChanged';
import {
  afterSave,
  openQuestionWindow,
  openToChange,
  readQuestionSet,
  showsWindow,
  startOpening,
} from '../questions/openQuestions';
import { useQuestionSet } from '../questions/useQuestionSet';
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
  // DKT-656 (from DKT-667): the page shows another question while the answer to
  // the old one is on its way. Nothing opens by itself until that send ends, but
  // *Answer* opens the new one, also when the send never ends.
  const moved = sending !== null && sending !== questionId;
  const [opens, setOpens] = useState(0);
  const reopen = () => {
    setSending(null);
    setOpens((n) => n + 1);
  };
  const reopenLatest = useRef({ moved, reopen });
  useEffect(() => {
    reopenLatest.current = { moved, reopen };
  });
  // A page that controls the dialog says *Answer* was pressed with a new time.
  useEffect(() => {
    if (reopenLatest.current.moved) reopenLatest.current.reopen();
  }, [controlledOpenedAt]);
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
            if (open && !moved) return;
            if (moved) reopen();
            setOpenedAt(Date.now());
            setReading(true);
            setOpen(true);
          }}
        />
      )}
      {showing && (
        <OneQuestion key={opens} questionId={questionId} sending={sending}>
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

/**
 * DKT-656: the dialog's question was taken away under it by the page, so what
 * changed is said in a toast. A note for a question the agent asked again is
 * kept for the new one.
 */
function toastChange(
  change: QuestionChange,
  before: QuestionEntryItem,
  now: QuestionEntryItem | undefined,
  successor: QuestionEntryItem | undefined,
  typed: FormDraft,
  itemId: string,
) {
  if (change === 'replaced' && successor) {
    const note = (typed.draft.note || typed.draft.other).trim();
    if (note)
      keepFormDraft(
        { id: successor.id, form: successor.form, version: successor.version, set: itemId },
        { draft: { picked: null, note, other: typed.draft.other }, grant: undefined },
      );
    showToast(
      `The agent changed “${before.text}” while you were answering it.${note ? ' Your note is kept for the new question.' : ''}`,
    );
  } else if (change === 'withdrawn' && now) showToast(withdrawnLine(now));
  else if (change === 'answered')
    showToast(
      `“${before.text}” was answered somewhere else while you were answering it. Yours isn’t saved.`,
    );
}

/** Taken away before the dialog could say what happened: one read finds it. */
async function sayWhatChanged(itemId: string, before: QuestionEntryItem, typed: FormDraft) {
  const set = await readQuestionSet(itemId, before.id);
  if (!set) return;
  const now = set.questions.find((q) => q.id === before.id);
  const successor = newestReplacement(before.id, set.questions);
  const change = changeOf(before, now, successor);
  if (change) toastChange(change, before, now, successor, typed, set.item_id);
}

type FormDraft = ReturnType<typeof keptFormDraft>;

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
  /** Docket's read of the question; *Try again* reads it again when that failed. */
  const [loaded, setLoaded] = useState(set);
  const read: QuestionEntryItem | null = loaded?.questions.find((q) => q.id === questionId) ?? null;
  /**
   * DKT-656, with several questions on: the question as Docket has it now,
   * read again on each change, and what changed while it was open. An answer
   * names the question on screen and its version read; Docket refuses an older
   * version, and a question withdrawn, asked again or answered since.
   */
  const follows = !!read && !!loaded?.can.several;
  const [entry, setEntry] = useState(read);
  /** No read of it went: nothing is sent, as Docket would refuse it (DKT-656, as DKT-652). */
  const unread = !entry;
  const [checking, setChecking] = useState(false);
  const checkAgain = async () => {
    if (checking) return;
    setChecking(true);
    const now = await readQuestionSet(itemId, questionId);
    setChecking(false);
    const found = now?.questions.find((q) => q.id === questionId);
    if (!now || !found) return;
    setLoaded(now);
    setEntry(found);
  };
  const [change, setChange] = useState<QuestionChange | null>(null);
  const replaced = !!entry && entry.id !== questionId;
  const shownForm = replaced ? entry.form : form;
  const kept = {
    id: entry?.id ?? questionId,
    form: shownForm,
    version: entry?.version ?? null,
    set: loaded?.item_id ?? null,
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

  const latest = useRef({ entry, typed, change });
  useEffect(() => {
    latest.current = { entry, typed, change };
  });
  /** The question as the owner read it before the change the dialog said. */
  const changedFrom = useRef<QuestionEntryItem | null>(null);
  /** The owner closed it, or sent: anything after that isn't news to them. */
  const ended = useRef(false);
  const reads = useRef(0);
  const follow = async () => {
    const before = latest.current.entry;
    if (!before) return;
    const mine = ++reads.current;
    const now = await readQuestionSet(itemId, before.id);
    // A later read wins; nothing changes after the dialog went.
    if (!now || mine !== reads.current || ended.current) return;
    const after = now.questions.find((q) => q.id === before.id);
    const successor = newestReplacement(before.id, now.questions);
    const found = changeOf(before, after, successor);
    if (found === 'replaced' && successor) {
      const { draft: was } = latest.current.typed;
      const next = {
        draft: { picked: null, note: was.note || was.other, other: was.other },
        grant: successor.form?.proposed_grant?.grant,
      };
      setTyped(next);
      keepFormDraft(
        { id: successor.id, form: successor.form, version: successor.version, set: now.item_id },
        next,
      );
      setEntry(successor);
    } else if (after) setEntry(after);
    if (found) {
      changedFrom.current = before;
      setChange(found);
      // A key meant for the old question goes nowhere.
      formRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    }
  };
  useQuestionSet(itemId, () => void follow(), follows);
  useEffect(
    () => () => {
      const { entry: last, typed: wrote, change: said } = latest.current;
      if (ended.current || !follows || !last) return;
      // Said in the dialog just as the page took it away: the toast says it again.
      if (said && changedFrom.current)
        toastChange(
          said,
          changedFrom.current,
          last,
          said === 'replaced' ? last : undefined,
          wrote,
          itemId,
        );
      else if (!said) void sayWhatChanged(itemId, last, wrote);
    },
    // Once, as it goes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const close = () => {
    ended.current = true;
    onClose();
  };

  const send = async () => {
    if (busy || unread) return;
    const answer = answerFields(shownForm, draft, grant);
    if ('missing' in answer) {
      showToast(MISSING_TEXT[answer.missing]);
      if (answer.missing === 'grant') setEditingGrant(true);
      else if (answer.missing === 'answer') otherRef.current?.focus();
      else formRef.current?.querySelector<HTMLElement>('input[type="radio"]')?.focus();
      return;
    }
    setBusy(true);
    ended.current = true;
    onSending();
    // Docket refuses an older version than the one read, and a question withdrawn,
    // asked again or answered since (DKT-656); this route keeps today's Undo.
    const res = await steer(
      () =>
        answerQuestion(itemId, {
          question_id: entry?.id ?? questionId,
          expected_version: entry?.version ?? null,
          ...answer.fields,
        }),
      `Answer posted to ${itemId}. Delivery is pending.`,
    );
    setBusy(false);
    if (res) forgetDraft(entry?.id ?? questionId);
    else {
      ended.current = false;
      // Refused: read the question again, so the dialog says what happened to it,
      // such as Docket withdrawing a request whose subject changed (DKT-658).
      if (follows) void follow();
    }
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
  /** Withdrawn or answered elsewhere: there is nothing to send here. */
  const settled = !!entry && (!!entry.closed || (follows && !!entry.answer));

  return (
    <StepPanelSlot value={panel}>
      <Dialog
        title={replaced ? entry.text : question}
        className="q-dialog"
        onClose={close}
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
            {!settled && entry?.can.discuss && (
              <Discuss
                request={{ kind: 'question', id: entry.id, version: entry.version }}
                onDone={close}
              />
            )}
            {settled && entry?.answer && entry.can.answer && (
              <Button
                onClick={() => {
                  close();
                  // Once this dialog is gone: one opening at a time.
                  setTimeout(() => void openToChange(itemId, entry.id), 0);
                }}
              >
                Change
              </Button>
            )}
            <DialogCancel onClick={close}>{settled ? 'Close' : 'Cancel'}</DialogCancel>
            {!settled && !unread && (
              <Button type="submit" form={formId} variant="primary" disabled={busy}>
                Send answer
              </Button>
            )}
          </>
        }
      >
        <form id={formId} ref={formRef} onSubmit={onSubmit}>
          {unread && (
            <Callout tone="bad" role="alert" className="q-unread">
              <p>
                <b>Couldn’t check this question with Docket</b>
              </p>
              <p>Check your connection and try again. What you write here stays.</p>
              <Button
                size="sm"
                aria-disabled={checking || undefined}
                onClick={() => void checkAgain()}
              >
                Try again
              </Button>
            </Callout>
          )}
          {entry && follows && (
            <ChangedNotice question={entry} change={change} note={!!draft.note.trim()} />
          )}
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
          {entry?.closed ? (
            <WithdrawnNotice
              question={entry}
              wrote={(draft.note || draft.other).trim() || undefined}
            />
          ) : settled && entry?.answer ? (
            <p className="q-text">Your answer: {entry.answer.text}</p>
          ) : (
            <QuestionFields
              key={entry?.id ?? questionId}
              itemId={replaced ? entry.item_id : itemId}
              agent={replaced ? entry.asked_by : agent}
              askedAt={replaced ? entry.asked_at : askedAt}
              documents={replaced ? entry.documents : documents}
              linkEvidence={replaced ? undefined : linkEvidence}
              form={shownForm}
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
          )}
        </form>
        <div ref={setPanel} />
      </Dialog>
    </StepPanelSlot>
  );
}
