import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import {
  PRIORITIES,
  type EpicHeadline as HeadlineData,
  type ItemDetailResponse,
  type Priority,
} from '@docket/shared';
import { EPIC_HEADLINE_WORDS } from '../../../../server/src/domain/headline-words';
import { Button, Chip, EpicHeadline, Skeleton, StatusChip } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatDay } from '../../lib/format';
import { runOwnerMutation, showErrorToast } from '../../lib/undo';
import { PlanningDocumentLinks } from '../shared/PlanningDocumentLinks';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { EpicMenu } from './EpicMenu';
import { InlineTextEdit } from './InlineEdit';
import { askerOf } from './ItemBanners';
import { QuestionSuccessor } from './QuestionSuccessor';

/** The approved one-sentence header. The server owns every headline word. */
export function EpicHeader({
  id,
  data,
  cachedTitle,
  loadError = false,
  onRetry,
}: {
  id: string;
  data?: ItemDetailResponse;
  cachedTitle?: string;
  loadError?: boolean;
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
  const [successorOpen, setSuccessorOpen] = useState(false);
  const item = data?.item;
  const headline = data?.headline;
  const action = headline?.action;
  const question = item?.open_question;
  const rowAnswersHere = !!headline?.owner_rows.some(
    (row) => row.target === id && row.action.label.toLowerCase().startsWith('answer'),
  );
  const successorId = data?.latest_answer?.question_id ?? (question?.answer ? question.id : null);
  const successorNeeded = !!successorId && !!data?.answer_unread && !item?.lead;
  const successor = useQuery({
    queryKey: queryKeys.questionSuccessors(id, successorId ?? ''),
    queryFn: () => apiClient['questionSuccessors.list']({ params: { id: successorId! } }),
    enabled: successorNeeded,
    retry: false,
    refetchInterval: (query) => (query.state.data?.status === 'not_session_bound' ? false : 10_000),
  });
  const candidates = successor.data?.status === 'lost' ? successor.data.candidates.length : 0;
  const pickHere = successorNeeded && candidates > 0;
  const answerHere =
    !!question &&
    !question.answer &&
    (rowAnswersHere ||
      (!!action &&
        (action.label.toLowerCase().startsWith('answer') ||
          headline?.state === 'approve' ||
          headline?.state === 'planq') &&
        action.href.startsWith(`/items/${encodeURIComponent(id)}`)));
  const startHere = headline?.state === 'idea' && !!action;
  const resumeHere = headline?.state === 'projpause' && !!action;
  const localAction = answerHere || startHere || resumeHere || pickHere;
  const pickWords = EPIC_HEADLINE_WORDS.pick;
  const answeredAt = data?.latest_question_status?.answered_at;
  const [answeredClause, agentsClause] = pickWords.detail.split('. ');
  const pickDetail = [
    answeredAt ? answeredClause?.replace(/ on .+$/, ` on ${formatDay(answeredAt)}`) : '',
    agentsClause
      ?.replace(/^\S+/, String(candidates))
      .replace('agents are', candidates === 1 ? 'agent is' : 'agents are'),
  ]
    .filter(Boolean)
    .join('. ');
  const visibleHeadline: HeadlineData | undefined =
    pickHere && headline
      ? {
          ...headline,
          state: 'pick',
          verdict: pickWords.verdict,
          verdict_word: pickWords.verdict_word,
          text: pickWords.text,
          detail: pickDetail,
          action: {
            label: pickWords.action,
            href: `/items/${encodeURIComponent(id)}`,
            primary: true,
          },
        }
      : headline && ['many', 'tq'].includes(headline.state) && headline.owner_rows.length > 0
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
    setAnswerOpen(true);
  };
  const onAction = () => {
    if (pickHere) {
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
  const closeAnswer = () => {
    focusAfterAnswer.current = true;
    setAnswerOpen(false);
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
    <div className="tk-head" data-section="epic-header" ref={root}>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="row wrap">
          <span className="mono muted">{id}</span>
          {item && <Chip kind="neutral">Epic</Chip>}
        </div>
        <div style={{ marginTop: 4 }}>
          {item ? (
            <InlineTextEdit item={item} field="title" name="title" value={item.title} pencil>
              <h1 className={item.status === 'canceled' ? 'struck' : undefined}>{item.title}</h1>
            </InlineTextEdit>
          ) : cachedTitle ? (
            <h1>{cachedTitle}</h1>
          ) : (
            <>
              <h1 className="sr">{id}</h1>
              <Skeleton lines={1} label="Loading the title" />
            </>
          )}
        </div>
        {item ? (
          <div className="row wrap" style={{ marginTop: 6 }}>
            <StatusChip status={item.status} />
            {item.archived && <Chip kind="neutral">Archived</Chip>}
            <span className="src">
              {data.children.filter((child) => child.status === 'done').length} of{' '}
              {data.children.filter((child) => child.status !== 'canceled').length} tickets done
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
          </div>
        ) : (
          <Skeleton lines={1} label="Loading epic facts" />
        )}
        {visibleHeadline ? (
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
            actionBusy={busy}
            rowAction={(row) =>
              answerHere && row.target === id && row.action.label.toLowerCase().startsWith('answer')
                ? openAnswer
                : undefined
            }
          />
        ) : (
          <Skeleton lines={2} label="Loading where this epic stands" />
        )}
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
            openedAt={answerOpenedAt}
          />
        )}
        {pickHere && successorId && (
          <QuestionSuccessor
            itemId={id}
            questionId={successorId}
            hasLead={false}
            compact
            open={successorOpen}
            onOpenChange={closeSuccessor}
          />
        )}
        {loadError && (
          <div className="callout warn" role="alert">
            Couldn’t load this epic. What is shown may be old.{' '}
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
