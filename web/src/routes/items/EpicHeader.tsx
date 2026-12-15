import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  PRIORITIES,
  type EpicHeadline as HeadlineData,
  type ItemDetailResponse,
  type Priority,
} from '@docket/shared';
import {
  Button,
  Chip,
  EpicHeadline,
  Skeleton,
  StatusBar,
  StatusChip,
  TypeBadge,
} from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { runOwnerMutation, showErrorToast } from '../../lib/undo';
import { PlanningDocumentLinks } from '../shared/PlanningDocumentLinks';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { EpicMenu } from './EpicMenu';
import { InlineTextEdit } from './InlineEdit';
import { askerOf } from './ItemBanners';
import { QuestionSuccessor } from './QuestionSuccessor';
import { isSeveral, openQuestionOf } from '../needs-you/QuestionEntry';

/** The approved one-sentence header. The server owns every headline word. */
export function EpicHeader({
  id,
  data,
  cachedTitle,
  loadError = false,
  loading = true,
  onRetry,
}: {
  id: string;
  data?: ItemDetailResponse;
  cachedTitle?: string;
  loadError?: boolean;
  loading?: boolean;
  onRetry?: () => void;
}) {
  const priorityId = useId();
  const qc = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const focusAfterAnswer = useRef(false);
  const answerOpener = useRef<HTMLElement | null>(null);
  const focusAfterSuccessor = useRef(false);
  const [busy, setBusy] = useState(false);
  const [answerOpen, setAnswerOpen] = useState(false);
  const [answerOpenedAt, setAnswerOpenedAt] = useState(0);
  const [answerRead, setAnswerRead] = useState(false);
  const [successorOpen, setSuccessorOpen] = useState(false);
  const item = data?.item;
  const children = data?.children.filter((child) => child.status !== 'canceled') ?? [];
  const done = children.filter((child) => child.status === 'done').length;
  const progressCounts = children.reduce<Record<string, number>>((counts, child) => {
    counts[child.status] = (counts[child.status] ?? 0) + 1;
    return counts;
  }, {});
  const headline = data?.headline;
  const heldPlanning =
    item?.status === 'planning' &&
    (item.workflow_state?.flags.pinned ||
      children.some((child) => child.status === 'planning' && child.workflow_state?.flags.pinned));
  const action = headline?.action;
  const question = item?.open_question;
  const rowAnswersHere = !!headline?.owner_rows.some(
    (row) => row.target === id && row.action.label.toLowerCase().startsWith('answer'),
  );
  const pick = data?.answer_pick;
  const pickHere = headline?.state === 'pick' && !!pick;
  // DKT-659: with several questions on (the item carries its entry), *Answer* or
  // *Continue* for the epic's questions opens the questions window, wherever
  // the question is: the same window as Needs you and the item page. Today's
  // dialog stays for the one question needed now, when it is the epic's own,
  // and *Review the plan* opens the approval it names.
  const several = data?.questions !== undefined;
  const entry = data?.questions?.group;
  const answerHere =
    !!question &&
    !question.answer &&
    (!several ||
      headline?.state === 'approve' ||
      (!!entry?.needed.some((q) => q.id === question.id) && !isSeveral(entry))) &&
    (rowAnswersHere ||
      (!!action &&
        (action.label.toLowerCase().startsWith('answer') ||
          headline?.state === 'approve' ||
          headline?.state === 'planq') &&
        action.href.startsWith(`/items/${encodeURIComponent(id)}`)));
  /** *Answer* was pressed and Docket reads which questions are open. */
  const answerOpening = answerHere && answerOpen && !answerRead;
  // Only while the entry has a question needed now; otherwise the action stays a link.
  const opensWindow = (label: string, href: string) =>
    !!entry?.needed.length && /^(answer|continue)\b/i.test(label) && href.startsWith('/items/');
  const windowHere = !!action && !answerHere && !pickHere && opensWindow(action.label, action.href);
  const startHere = headline?.state === 'idea' && !!action;
  const resumeHere = headline?.state === 'projpause' && !!action;
  const localAction = answerHere || startHere || resumeHere || pickHere || windowHere;
  const visibleHeadline: HeadlineData | undefined =
    headline && ['many', 'tq'].includes(headline.state) && headline.owner_rows.length > 0
      ? { ...headline, action: undefined }
      : headline;

  useEffect(() => {
    if (!answerOpen && focusAfterAnswer.current && !answerOpener.current?.isConnected) {
      root.current?.querySelector<HTMLElement>('[data-epic-headline]')?.focus();
      focusAfterAnswer.current = false;
    }
  }, [answerOpen, headline, pickHere]);

  useEffect(() => {
    if (!successorOpen && !pickHere && focusAfterSuccessor.current) {
      root.current?.querySelector<HTMLElement>('[data-epic-headline]')?.focus();
      focusAfterSuccessor.current = false;
    }
  }, [pickHere, successorOpen]);

  const mutate = async <T extends { mutation_id: string }>(
    fn: () => Promise<T>,
    success: string,
  ) => {
    setBusy(true);
    try {
      const result = await runOwnerMutation(fn, {
        success,
        refetch: [queryKeys.item(id)],
      });
      if (result) await qc.invalidateQueries({ queryKey: queryKeys.all });
    } catch (error) {
      showErrorToast(error, 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const changePriority = (priority: Priority) => {
    if (!item) return;
    void mutate(
      () =>
        apiClient['items.patch']({
          params: { id },
          body: { expected_version: item.version, priority },
        }),
      `Priority set to P${priority}.`,
    );
  };
  const move = (status: 'planning' | 'ready') => {
    if (!item) return;
    const gapsToApprove =
      !!item.known_gaps && item.known_gaps.open > 0 && item.known_gaps.approved === null;
    void mutate(
      () =>
        apiClient['items.patch']({
          params: { id },
          body: {
            expected_version: item.version,
            status,
            ...(status === 'ready' && gapsToApprove ? { approve_gaps: true as const } : {}),
          },
        }),
      status === 'ready' && gapsToApprove
        ? `Approved ${id}'s known gaps and moved it to Ready.`
        : `Moved ${id} to ${status === 'ready' ? 'Ready' : 'Planning'}.`,
    );
  };
  const openAnswer = () => {
    answerOpener.current = root.current?.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    setAnswerOpenedAt(Date.now());
    setAnswerRead(false);
    setAnswerOpen(true);
  };
  const navigate = useNavigate();
  /**
   * The window for the epic's questions, on the first one needed now; the
   * linked item when Docket can't say which are open.
   */
  const openWindow = (href: string) => {
    void openQuestionOf(id, entry?.needed[0]?.id).then((opened) => {
      if (!opened) void navigate(href);
    });
  };
  const onAction = () => {
    if (windowHere && action) {
      openWindow(action.href);
    } else if (pickHere) {
      setSuccessorOpen(true);
    } else if (answerHere) {
      openAnswer();
    } else if (startHere && item) {
      void mutate(
        () =>
          apiClient['items.planningRequest']({
            params: { id },
            body: { expected_version: item.version },
          }),
        `Planning requested for ${id}. A producer picks it up.`,
      );
    } else if (resumeHere && item) {
      void mutate(
        () => apiClient['projects.resume']({ params: { key: item.project }, body: {} }),
        `Resumed ${item.project}. Agents can start work there again.`,
      );
    }
  };
  const closeAnswer = (_open: boolean, handedOver = false) => {
    setAnswerOpen(false);
    // The questions window has the focus now, and gives it back itself.
    if (handedOver) return;
    focusAfterAnswer.current = true;
    requestAnimationFrame(() => {
      const opener = answerOpener.current;
      (opener?.isConnected
        ? opener
        : root.current?.querySelector<HTMLElement>('[data-epic-headline]')
      )?.focus();
    });
  };
  const closeSuccessor = () => {
    focusAfterSuccessor.current = true;
    setSuccessorOpen(false);
    requestAnimationFrame(() => {
      const button = root.current?.querySelector<HTMLButtonElement>(
        '.epic-headline-actions button',
      );
      (button ?? root.current?.querySelector<HTMLElement>('[data-epic-headline]'))?.focus();
    });
  };

  return (
    <div
      className="tk-head"
      data-section="epic-header"
      data-opening={answerOpening || undefined}
      ref={root}
    >
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row wrap">
              <span className="mono muted">{id}</span>
              <TypeBadge type="Epic" />
            </div>
            <div style={{ marginTop: 4 }}>
              {item ? (
                <InlineTextEdit item={item} field="title" name="title" value={item.title} pencil>
                  <h1 className={item.status === 'canceled' ? 'struck' : undefined}>
                    {item.title}
                  </h1>
                </InlineTextEdit>
              ) : cachedTitle ? (
                <h1>{cachedTitle}</h1>
              ) : loading && !loadError ? (
                <>
                  <h1 className="sr">{id}</h1>
                  <Skeleton lines={1} label="Loading the title" />
                </>
              ) : (
                <h1 className="sr">{id}</h1>
              )}
            </div>
          </div>
          {item && (
            <EpicMenu
              data={data}
              busy={busy}
              gapsToApprove={
                !!item.known_gaps && item.known_gaps.open > 0 && item.known_gaps.approved === null
              }
              onMove={move}
              onArchive={() =>
                void mutate(
                  () => apiClient['items.archive']({ params: { id } }),
                  `${id} archived. It’s still in the tracker; find it with search or the Archived filter.`,
                )
              }
              onUnarchive={() =>
                void mutate(
                  () => apiClient['items.unarchive']({ params: { id } }),
                  `${id} is back in your views.`,
                )
              }
              onClearPin={() =>
                void mutate(
                  () => apiClient['items.clearStatusPin']({ params: { id } }),
                  `Cleared ${id}'s status pin.`,
                )
              }
            />
          )}
        </div>
        {item ? (
          <div className="row wrap" style={{ marginTop: 6 }}>
            <StatusChip status={item.status} />
            {item.archived && <Chip kind="neutral">Archived</Chip>}
            <span className="row" style={{ gap: 8 }}>
              {children.length > 0 && (
                <span style={{ width: 120 }}>
                  <StatusBar
                    counts={progressCounts}
                    label={`${done} of ${children.length} tickets done`}
                    mini
                    doneOnly
                  />
                </span>
              )}
              <span className="src">
                {done} of {children.length} tickets done
              </span>
            </span>
            <span className="row" style={{ gap: 4 }}>
              <label className="src" htmlFor={priorityId}>
                Priority
              </label>
              <select
                id={priorityId}
                value={item.priority}
                disabled={busy || item.status === 'done' || item.status === 'canceled'}
                onChange={(event) => changePriority(Number(event.target.value) as Priority)}
              >
                {PRIORITIES.map((priority) => (
                  <option value={priority} key={priority}>
                    P{priority}
                  </option>
                ))}
              </select>
            </span>
          </div>
        ) : (
          loading &&
          !loadError && (
            <div style={{ width: 190, marginTop: 10 }}>
              <Skeleton lines={1} label="Loading epic facts" />
            </div>
          )
        )}
        <div style={{ marginTop: 10 }}>
          {loadError ? (
            <div className="epic-headline epic-headline-page">
              <section
                className="epic-headline-strip"
                data-verdict="stuck"
                role="alert"
                aria-label="Where this epic stands"
              >
                <Chip kind="bad" icon="warning" className="epic-headline-verdict">
                  No connection
                </Chip>
                <div className="epic-headline-copy">
                  <div className="epic-headline-sentence">Couldn't load this epic.</div>
                  {data && (
                    <div className="epic-headline-detail">
                      Docket isn’t answering. What you see below may be old.
                    </div>
                  )}
                </div>
                <Button onClick={onRetry}>Try again</Button>
              </section>
            </div>
          ) : visibleHeadline ? (
            <EpicHeadline
              size="page"
              headline={visibleHeadline}
              epicId={id}
              documents={
                question && !question.answer ? (
                  <PlanningDocumentLinks itemId={id} documents={data?.documents} />
                ) : undefined
              }
              onAction={localAction ? onAction : undefined}
              actionBusy={busy || answerOpening}
              rowAction={(row) =>
                answerHere &&
                row.target === id &&
                row.action.label.toLowerCase().startsWith('answer')
                  ? openAnswer
                  : row.target === id && opensWindow(row.action.label, row.action.href)
                    ? () => openWindow(row.action.href)
                    : undefined
              }
            />
          ) : loading ? (
            <Skeleton tall={1} lines={0} label="Loading where this epic stands" />
          ) : null}
          {heldPlanning && item.workflow_state?.next_action && (
            <p className="src" role="status">
              {item.workflow_state.next_action}
            </p>
          )}
        </div>
        {answerHere && question && (
          <QuestionAnswer
            itemId={id}
            questionId={question.id}
            question={question.text}
            form={data?.question_form ?? null}
            agent={data ? askerOf(data) : 'the agent'}
            askedAt={question.asked_at}
            documents={data?.documents}
            buttonLabel={action?.label ?? 'Answer'}
            open={answerOpen}
            onOpenChange={closeAnswer}
            onRead={() => setAnswerRead(true)}
            openedAt={answerOpenedAt}
          />
        )}
        {pickHere && pick && (
          <QuestionSuccessor
            itemId={pick.item_id}
            epicId={id}
            questionId={pick.question_id}
            hasLead={false}
            compact
            open={successorOpen}
            onOpenChange={closeSuccessor}
          />
        )}
      </div>
    </div>
  );
}
