import { useEffect, useId, useReducer, useRef, useState, type MouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QuestionEntryItem, QuestionSet } from '@docket/shared';
import { Button, Callout, Dialog } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { isConflict, queryKeys } from '../../lib/api';
import {
  showErrorToast,
  showToast,
  toastSuccess,
  toasts,
  undoMutation,
  withWarnings,
} from '../../lib/undo';
import { MISSING_TEXT } from '../shared/QuestionFields';
import { AnswerLater } from './AnswerLater';
import { Discuss } from './Discuss';
import { LastPage } from './LastPage';
import { QuestionList, QuestionMenu } from './QuestionList';
import { QuestionStep, type StepError } from './QuestionStep';
import { StepPanelSlot } from './StepPanel';
import { forgetDraft, keepStepDraft, textSoFar, typedSince } from './drafts';
import {
  mayShow,
  readAnswered,
  readQuestionSet,
  saveRuns,
  type FreshAnswer,
} from './openQuestions';
import { initialDraft, stepAnswer } from './stepDraft';
import { newestReplacement } from './ChangedNotice';
import { useQuestionSet } from './useQuestionSet';
import { openEntries, openWindow, unseenFailures, windowReducer } from './windowState';
import './questions.css';

type Saved = { mutation_id: string; warnings?: string[]; set: QuestionSet };

const OFFLINE: StepError = {
  title: 'Docket can’t be reached, so this answer isn’t saved',
  text: 'What you picked and wrote is still here. Try again in a moment.',
};
const CHANGED: StepError = {
  title: 'This question changed after you opened it, so your answer isn’t saved',
  text: 'This is the question as it is now. Please choose again. What you wrote is still here.',
};
/** An answer was saved or changed elsewhere since it was opened (DKT-668). */
const ANSWER_CHANGED: StepError = {
  title: 'An answer was saved elsewhere after you opened this, so yours isn’t saved',
  text: 'This is the answer as it is now. To change it, choose again. What you wrote is still here.',
};

/** What `saving` holds while a write of the last page runs. */
const LAST_PAGE = 'last-page';

/** The second press of a double click must not answer or skip the next question too. */
const isRepeat = (event: MouseEvent) => event.detail > 1;

/**
 * Every open question of an epic in one window, one at a time (DKT-306,
 * UI_SPEC §6.3). Each answer is saved by itself, so closing the window loses
 * none that was saved. What isn't saved yet stays in the browser (`drafts.ts`).
 */
export function QuestionWindow({
  set: initialSet,
  openOn,
  fresh,
  onClose,
}: {
  set: QuestionSet;
  openOn?: string;
  /** `openOn` is answered and was just read again (`readAnswered`). */
  fresh?: FreshAnswer;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const formId = useId();
  const [state, dispatch] = useReducer(
    windowReducer,
    { set: initialSet, openOn, fresh },
    openWindow,
  );
  const [openedAt] = useState(() => Date.now());
  /** The question whose save runs. Its fields can't be changed until it ends. */
  const [saving, setSaving] = useState<string | null>(null);
  const [editingGrant, setEditingGrant] = useState<string | null>(null);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const inFlight = useRef(false);
  /** The questions whose answer this window is saving: a read that finds it isn't news (DKT-656). */
  const own = useRef<readonly string[]>([]);
  /** DKT-652: an answered step couldn't be read again, so the owner stays where they are. */
  const [notRead, setNotRead] = useState<{ id: string; busy: boolean } | null>(null);
  /**
   * Moves (*Change*, *Back*, the list, the menu, *Next*, *Skip*, a save): only
   * the latest one asked for goes ahead, so a read for an earlier one that
   * lands late moves nothing.
   */
  const moves = useRef(0);
  const move = () => {
    const mine = ++moves.current;
    return () => !closed.current && mine === moves.current;
  };
  /**
   * Reads and saves are numbered as they start (a save's reply as it lands):
   * an entry keeps what a later one stored (`windowState.ts`). No read draws
   * the step: it only updates entries, and the step is worked out from them.
   */
  const reads = useRef(0);
  /** A read or save starts: its number, and DKT-667's mark of what is written so far. */
  const begin = () => ({ seq: ++reads.current, asOf: textSoFar() });
  /** What it may change: a question the owner wrote in since it began keeps what they wrote. */
  const landed = ({ seq, asOf }: { seq: number; asOf: number }, now: QuestionSet) => ({
    seq,
    typed: now.questions.map((q) => q.id).filter((id) => typedSince(id, asOf)),
  });
  /** A failure is never lost on close: it goes out as a toast, naming the question. */
  const notSaved = (text: string) =>
    showToast(`Your change to “${text}” wasn’t saved.`, { tone: 'error' });
  const shownState = useRef(state);
  useEffect(() => {
    shownState.current = state;
  });
  const closed = useRef(false);
  const sent = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const { set, entries, current, skipped, drafts } = state;
  const index = entries.findIndex((e) => e.question.id === current);
  const shown = entries[index]?.question ?? null;
  // An answered step shows only once it was read again (`goTo`); else the last page.
  const question = shown && mayShow(shown, state.fresh) ? shown : null;
  /** Why the last save of the question on screen didn't go, stored on its entry. */
  const notice = (question && entries[index]?.notice) ?? null;
  const one = entries.length === 1;
  const needed = entries.filter((e) => !e.wait && !e.question.closed);
  const answered = entries.filter((e) => e.question.answer && !e.question.closed).length;
  const left = openEntries(state);
  /** Asked while the window was open (FR-008). */
  const joined = entries.filter((e) => e.change === 'joined').length;

  // Each step starts at its question: a screen reader says it and the keyboard goes on from it.
  const latestQuestion = useRef(current);
  /** Except while the arrow keys go through the menu: the focus stays there for the next one. */
  const browsing = useRef(false);
  useEffect(() => {
    latestQuestion.current = current;
    if (!browsing.current) headingRef.current?.focus({ preventScroll: true });
    browsing.current = false;
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }, [current, state.visit]);
  // A narrower page hides the list, a wider one the menu: the focus must not disappear with it.
  useEffect(() => {
    const onResize = () =>
      requestAnimationFrame(() => {
        const at = document.activeElement;
        // The browser takes the focus from a hidden element only later.
        if (!at || at === document.body || at.getClientRects().length === 0)
          headingRef.current?.focus({ preventScroll: true });
      });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // What is picked and typed outlives the window, until the answer is saved or the question closes.
  useEffect(() => {
    for (const { question: q } of entries) {
      const typed = drafts[q.id];
      if (typed && !q.closed) keepStepDraft(set.item_id, q, typed);
      else if (q.answer || q.closed) forgetDraft(q.id);
    }
  }, [set.item_id, entries, drafts]);
  // What went wrong stands above the question.
  useEffect(() => {
    if (notice && pageRef.current) pageRef.current.scrollTop = 0;
  }, [notice]);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      // What failed on a question the owner isn't on, and so hasn't seen.
      for (const text of unseenFailures(shownState.current)) notSaved(text);
    };
  }, []);

  const close = () => {
    // A save that is still on its way says itself how it ended.
    if (!inFlight.current) {
      if (sent.current > 0) showToast('Your answers are saved.');
      else if (left.length > 0) showToast('Nothing was sent.');
    }
    onClose();
  };

  const refresh = (itemId: string) =>
    Promise.all(
      [
        queryKeys.item(itemId),
        queryKeys.item(set.item_id),
        queryKeys.family('needsYou'),
        queryKeys.bootstrap(),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );

  const undo = async (mutationId: string, id: string) => {
    if (!(await undoMutation(mutationId))) return;
    sent.current = Math.max(0, sent.current - 1);
    if (closed.current) return;
    const at = begin();
    const now = await readAnswered(set.item_id, id);
    if (now && !closed.current)
      dispatch({
        type: 'set',
        set: now.set,
        about: [id],
        ...landed(at, now.set),
        fresh: now.fresh,
        // Undo of *Answer later* puts it back among those needed now (DKT-655).
        regroup: [id],
      });
    // The toast took the focus with it; without one in the window, Esc and Tab do nothing.
    if (document.activeElement === document.body) headingRef.current?.focus();
  };

  /**
   * An older version, or no longer open: the question's entry as it is now,
   * with why the save didn't go. Wherever the owner is meanwhile, the notice
   * waits on that question until they have seen it there.
   */
  const recover = async (before: QuestionEntryItem, refusal: string) => {
    const at = begin();
    const now = await readAnswered(set.item_id, before.id);
    // Closed meanwhile: nowhere left to show it, so a toast.
    if (closed.current) return notSaved(before.text);
    const after = now?.set.questions.find((q) => q.id === before.id);
    // Withdrawn or asked again: the read says it (DKT-656), with no word of a save.
    const gone = !!after?.closed || (!!now && !!newestReplacement(before.id, now.set.questions));
    if (!now || !after || (after.version === before.version && !gone)) {
      // DKT-648: the same version reads differently when an outcome's reach changed since.
      if (now && after && JSON.stringify(after.form) !== JSON.stringify(before.form))
        dispatch({
          type: 'set',
          set: now.set,
          about: [before.id],
          ...landed(at, now.set),
          fresh: now.fresh,
        });
      dispatch({ type: 'notice', id: before.id, notice: { title: refusal, failed: before.text } });
      return;
    }
    const answerMoved = after.answer?.answered_at !== before.answer?.answered_at;
    dispatch({
      type: 'set',
      set: now.set,
      about: [before.id],
      ...landed(at, now.set),
      fresh: now.fresh,
      ...(after.can.answer && !gone
        ? {
            notice: {
              id: before.id,
              notice: { ...(answerMoved ? ANSWER_CHANGED : CHANGED), failed: before.text },
            },
          }
        : {}),
    });
  };

  /** Run one save about `about`. What fails stays on screen, with what was picked and written. */
  const send = async (
    about: QuestionEntryItem,
    save: () => Promise<Saved>,
    success: string,
    counts = false,
  ) => {
    inFlight.current = true;
    own.current = [about.id];
    setSaving(about.id);
    // The owner asks to stay here: a move asked for before it goes no further.
    move();
    const asOf = textSoFar();
    dispatch({ type: 'notice', id: about.id, notice: null });
    try {
      const result = await save();
      if (counts) {
        sent.current += 1;
        forgetDraft(about.id, asOf);
      }
      toasts.show(withWarnings(success, result.warnings), {
        onUndo: () => void undo(result.mutation_id, about.id),
      });
      if (closed.current) return;
      if (one) onClose();
      else {
        dispatch({
          type: 'done',
          set: result.set,
          about: about.id,
          ...landed({ seq: ++reads.current, asOf }, result.set),
        });
        // A changed answer goes back to the page with every answer (DKT-652).
        if (counts && about.answer && latestQuestion.current === about.id)
          dispatch({ type: 'go', to: null });
      }
    } catch (err) {
      const away = closed.current || latestQuestion.current !== about.id;
      if (away) {
        if (err instanceof TypeError) showToast(`${OFFLINE.title}.`, { tone: 'error' });
        else showErrorToast(err, 'Couldn’t save your answer. Try again.');
      }
      if (closed.current) return;
      // A refusal for an older version is stored on its question, wherever the owner is.
      if (isConflict(err)) await recover(about, err.message);
      else if (away) return;
      // `fetch` throws a TypeError when there is no reply at all.
      else if (err instanceof TypeError)
        dispatch({ type: 'notice', id: about.id, notice: { ...OFFLINE, failed: about.text } });
      else
        dispatch({
          type: 'notice',
          id: about.id,
          notice: {
            title: err instanceof Error && err.message ? err.message : 'Couldn’t save. Try again.',
            failed: about.text,
          },
        });
    } finally {
      inFlight.current = false;
      own.current = [];
      setSaving(null);
      void refresh(about.item_id);
    }
  };

  const run = (...args: Parameters<typeof send>) => {
    if (!inFlight.current) saveRuns(send(...args));
  };

  /** A write of the last page: what fails is said in a toast, and the page shows Docket's set. */
  const lastPageWrite = (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(LAST_PAGE);
    const done = (async () => {
      try {
        await work();
      } catch (err) {
        if (err instanceof TypeError) showToast(`${OFFLINE.title}.`, { tone: 'error' });
        else showErrorToast(err, 'Couldn’t save. Try again.');
        // Something changed under the page: every entry as it is now.
        if (isConflict(err) && !closed.current) {
          const at = begin();
          const now = await readQuestionSet(set.item_id);
          if (now && !closed.current)
            dispatch({
              type: 'set',
              set: now,
              about: now.questions.map((q) => q.id),
              ...landed(at, now),
            });
        }
      } finally {
        inFlight.current = false;
        own.current = [];
        setSaving(null);
        void refresh(set.item_id);
      }
    })();
    saveRuns(done);
  };

  /** *Take the recommendation* for exactly the plain questions the page names (FR-012). */
  const takeRecommendation = (questions: QuestionEntryItem[]) =>
    lastPageWrite(async () => {
      const asOf = textSoFar();
      own.current = questions.map((q) => q.id);
      const result = await apiClient['questions.recommend']({
        params: { id: set.item_id },
        body: { questions: questions.map((q) => ({ id: q.id, expected_version: q.version })) },
      });
      sent.current += questions.length;
      for (const q of questions) forgetDraft(q.id, asOf);
      toasts.show(
        withWarnings(
          'Saved the recommended answers. You can change any of them here.',
          result.warnings,
        ),
        {
          onUndo: () =>
            void (async () => {
              if (!(await undoMutation(result.mutation_id))) return;
              sent.current = Math.max(0, sent.current - questions.length);
              if (closed.current) return;
              // Each of those answers is gone: their entries, also of the step on screen.
              const at = begin();
              const now = await readQuestionSet(set.item_id);
              if (now && !closed.current)
                dispatch({
                  type: 'set',
                  set: now,
                  about: questions.map((q) => q.id),
                  ...landed(at, now),
                });
              if (document.activeElement === document.body) headingRef.current?.focus();
            })(),
        },
      );
      if (!closed.current)
        dispatch({
          type: 'set',
          set: result.set,
          about: questions.map((q) => q.id),
          saved: questions.map((q) => q.id),
          ...landed({ seq: ++reads.current, asOf }, result.set),
        });
    });

  /** *Send* and *Send these now*: the agent gets every saved answer at once (FR-015). */
  const sendAnswers = () =>
    lastPageWrite(async () => {
      const result = await apiClient['questions.sendNow']({
        params: { id: set.item_id },
        body: {},
      });
      toastSuccess('Sent. The agent has your answers.', result.mutation_id);
      if (!closed.current) onClose();
    });

  const draft = question && (drafts[question.id] ?? initialDraft(question));
  const save = () => {
    if (!question || !draft || inFlight.current) return;
    const answer = stepAnswer(question, draft);
    if ('missing' in answer) {
      showToast(MISSING_TEXT[answer.missing]);
      if (answer.missing === 'grant') setEditingGrant(question.id);
      else
        pageRef.current
          ?.querySelector<HTMLElement>(
            answer.missing === 'choice' ? 'input[type="radio"]' : 'textarea',
          )
          ?.focus();
      return;
    }
    run(
      question,
      () =>
        apiClient['questions.answer']({
          params: { id: question.id },
          body: { expected_version: question.version, ...answer.body },
        }),
      question.answer
        ? question.answer.given
          ? 'Changed. The agent is told.'
          : 'Answer changed.'
        : one
          ? 'Answer sent.'
          : 'Answer saved.',
      true,
    );
  };

  /**
   * The one way to another step, whatever the trigger: *Change*, *Answer*,
   * *Back*, the list, the menu, or a window opened on an answered question. An
   * answered step is read again first (`readAnswered`): the agent may have got
   * it since, and the step says so before a change (DKT-668). When the read
   * fails the owner stays where they are, told so with *Try again*. `stay`
   * keeps the focus in the menu.
   */
  const goTo = (to: string | null, stay = false) => {
    const latest = move();
    const target = entries.find((e) => e.question.id === to)?.question;
    if (!to || !target?.answer) {
      setNotRead(null);
      browsing.current = stay;
      dispatch({ type: 'go', to });
      return;
    }
    setNotRead((was) => (was?.id === to ? { id: to, busy: true } : was));
    const at = begin();
    void readAnswered(set.item_id, to).then((now) => {
      if (closed.current) return;
      if (now)
        dispatch({
          type: 'set',
          set: now.set,
          about: [to],
          ...landed(at, now.set),
          fresh: now.fresh,
        });
      if (!latest()) return;
      if (!now) return setNotRead({ id: to, busy: false });
      setNotRead(null);
      browsing.current = stay;
      dispatch({ type: 'go', to, fresh: now.fresh });
    });
  };
  // Opened on an answered question without that read: read it now.
  const wants = useRef(state.wants);
  useEffect(() => {
    if (wants.current) goTo(wants.current);
    // Once, for how the window opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /**
   * DKT-656: Docket says a question changed. One read for every entry, with the
   * question on screen read again (`readAnswered`), so its step can show an
   * answer saved elsewhere; then each open question that is no longer listed,
   * to learn why. Each only updates the stored entries; a read that lands
   * after the window closed changes nothing.
   */
  const follow = async () => {
    if (closed.current) return;
    const at = begin();
    const on = shownState.current.current;
    const got = on ? await readAnswered(set.item_id, on) : null;
    const now = got?.set ?? (await readQuestionSet(set.item_id));
    if (!now || closed.current) return;
    const ids = now.questions.map((q) => q.id);
    const after = now.questions.find((q) => q.id === on);
    // An answer shows on screen only with the proof of a read for it: when that
    // read failed, the step stays as it is until the next change.
    const keep = !got && !!after?.answer && !after.closed;
    dispatch({
      type: 'set',
      set: now,
      about: keep ? ids.filter((id) => id !== on) : ids,
      ...landed(at, now),
      own: own.current,
      ...(got ? { fresh: got.fresh } : {}),
    });
    const missing = shownState.current.entries.filter(
      ({ question: q }) =>
        !q.answer &&
        !q.closed &&
        !ids.includes(q.id) &&
        !now.questions.some((other) => other.replaces === q.id),
    );
    for (const { question: q } of missing) {
      const again = begin();
      // Answered elsewhere, it shows with the proof of this read.
      const read = await readAnswered(set.item_id, q.id);
      if (!read || closed.current) return;
      dispatch({
        type: 'set',
        set: read.set,
        about: [q.id],
        ...landed(again, read.set),
        own: own.current,
        fresh: read.fresh,
      });
    }
  };
  useQuestionSet(set.item_id, () => void follow());
  const unread = notRead && entries.find((e) => e.question.id === notRead.id)?.question;
  const next = () => {
    move();
    dispatch({ type: 'next' });
  };
  const position = question ? `Question ${index + 1} of ${entries.length}` : 'Your answers';
  const asks = !!question?.can.answer;
  /** It is answered or withdrawn, so there is nothing to skip. */
  const settled = !!question && (!!question.answer || !!question.closed);

  const footer = (
    <>
      {joined > 0 ? (
        <p className="qw-saved">
          {joined === 1
            ? 'The agent added a question. It is at the end of the list.'
            : `The agent added ${joined} questions. They are at the end of the list.`}
        </p>
      ) : (
        !one &&
        question &&
        answered > 0 && (
          <p className="qw-saved">
            {answered === 1
              ? '1 answer saved. The agent gets it when you finish.'
              : `${answered} answers saved. The agent gets them when you finish.`}
          </p>
        )
      )}
      {!one && (
        <Button
          disabled={index === 0}
          onClick={() => goTo(entries[(question ? index : entries.length) - 1]!.question.id)}
        >
          Back
        </Button>
      )}
      {question?.can.discuss && (
        <Discuss
          key={`discuss-${question.id}`}
          request={{ kind: 'question', id: question.id, version: question.version }}
          onDone={(now) =>
            one
              ? onClose()
              : dispatch({
                  type: 'done',
                  set: now,
                  about: question.id,
                  seq: ++reads.current,
                })
          }
        />
      )}
      {question?.can.later && (
        <AnswerLater
          key={`later-${question.id}`}
          question={question}
          tickets={set.tickets}
          onPick={(ticketId) =>
            run(
              question,
              () =>
                apiClient['questions.later']({
                  params: { id: question.id },
                  body: { expected_version: question.version, ticket_id: ticketId },
                }),
              `Docket asks you again when ${[ticketId, set.tickets.find((t) => t.item_id === ticketId)?.title].filter(Boolean).join(' ')} is next.`,
            )
          }
        />
      )}
      <span className="qw-space" />
      {!question && <Button onClick={close}>Close</Button>}
      {!question && set.unsent > 0 && (
        <Button
          variant="primary"
          aria-disabled={saving !== null || undefined}
          onClick={() => {
            if (saving === null) sendAnswers();
          }}
        >
          {left.some((e) => !e.wait) ? 'Send these now' : 'Send to the agent'}
        </Button>
      )}
      {question && one && <Button onClick={close}>{asks ? 'Cancel' : 'Close'}</Button>}
      {question && !one && (
        <Button
          variant={asks ? 'default' : 'primary'}
          onClick={(event) => {
            if (isRepeat(event)) return;
            if (settled) next();
            else {
              move();
              dispatch({ type: 'skip' });
            }
          }}
        >
          {settled ? 'Next question' : 'Skip for now'}
        </Button>
      )}
      {asks && (
        <Button
          variant="primary"
          type="submit"
          form={formId}
          aria-disabled={saving !== null || undefined}
          onClick={(event) => {
            if (isRepeat(event)) event.preventDefault();
          }}
        >
          {question?.answer ? 'Change my answer' : one ? 'Send answer' : 'Save and next'}
        </Button>
      )}
    </>
  );

  return (
    <StepPanelSlot value={panel}>
      <Dialog
        title={`${one ? 'Question' : 'Questions'} on ${set.item_id} ${set.title}`}
        onClose={close}
        className={one ? 'qw one' : 'qw'}
        initialFocus={() => headingRef.current}
        footer={footer}
      >
        {!one && (
          <p className="qw-progress">
            {position}
            {needed.length > 0 &&
              ` · ${needed.filter((e) => e.question.answer).length} of ${needed.length} needed now answered`}
          </p>
        )}
        {!one && <QuestionMenu entries={entries} current={current} skipped={skipped} onGo={goTo} />}
        <div className="qw-main">
          {!one && (
            <QuestionList entries={entries} current={current} skipped={skipped} onGo={goTo} />
          )}
          <div
            className="qw-page"
            ref={pageRef}
            role="region"
            aria-label={question ? 'Question' : 'Your answers'}
            tabIndex={0}
          >
            {unread && (
              <Callout tone="bad" role="alert" className="qw-notice">
                <p>
                  Couldn’t check your answer to “{unread.text}” with Docket, so it can’t be changed
                  yet. Check your connection and try again.
                </p>
                <Button
                  size="sm"
                  aria-disabled={notRead.busy || undefined}
                  onClick={() => {
                    if (!notRead.busy) goTo(unread.id);
                  }}
                >
                  Try again
                </Button>
              </Callout>
            )}
            {question && draft ? (
              <QuestionStep
                fresh={state.fresh}
                key={question.id}
                question={question}
                draft={draft}
                onDraft={(value) => {
                  if (saving !== question.id)
                    dispatch({ type: 'draft', id: question.id, draft: value });
                }}
                locked={saving === question.id}
                error={notice}
                change={entries[index]?.change ?? null}
                openedAt={openedAt}
                formId={formId}
                onSubmit={save}
                editingGrant={editingGrant === question.id}
                onEditingGrant={(editing) => setEditingGrant(editing ? question.id : null)}
                headingRef={headingRef}
                panelRef={setPanel}
              />
            ) : (
              <LastPage
                entries={entries}
                unsent={set.unsent}
                busy={saving !== null}
                headingRef={headingRef}
                onOpen={goTo}
                onRecommend={takeRecommendation}
              />
            )}
          </div>
        </div>
        {!one && (
          <span className="sr" role="status" aria-live="polite">
            {position}
          </span>
        )}
      </Dialog>
    </StepPanelSlot>
  );
}
