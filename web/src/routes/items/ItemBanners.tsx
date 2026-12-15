import { Link } from 'react-router';
import type { ItemDetailResponse, PlanningDocumentLink, QuestionForm } from '@docket/shared';
import { Button, Callout, Icon } from '../../components/kit';
import { useShell } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { paths } from '../../lib/paths';
import { formatClock, isoTitle, plural } from '../../lib/format';
import { QuestionAnswer, RecommendedLine } from '../shared/QuestionAnswer';
import { PlanningDocumentLinks } from '../shared/PlanningDocumentLinks';
import { HelpLink } from '../../help/HelpLink';
import { PausedBanner } from '../shared/ProjectPause';
import { ProblemBanners } from './ProblemBanners';
import { blockerClaim } from './blockerClaim';
import { QuestionSuccessor } from './QuestionSuccessor';
import { EntryAnswer, SendTheseNow, entryWords, isSeveral } from '../needs-you/QuestionEntry';

/** Packet ready: amber banner with *Open packet* (UI_SPEC §6.3), and "out of date" when a newer commit came in. */
export function PacketBanner({
  id,
  packet,
}: {
  id: string;
  packet: NonNullable<ItemDetailResponse['open_packet']>;
}) {
  return (
    <div className="banner" data-banner="packet">
      <Icon name="packet" />
      <div className="grow">
        <b>Handoff packet ready (round {packet.round}).</b> {plural(packet.to_verify, 'thing')} to
        verify{packet.estimate ? `, about ${packet.estimate}` : ''}. The ticket can’t close until
        you approve.
        {packet.stale && (
          <>
            {' '}
            <b className="bad-text">Out of date:</b>{' '}
            {packet.criteria_changed
              ? 'this ticket was split, so its acceptance criteria changed.'
              : 'a newer commit was reported after it.'}
          </>
        )}
      </div>
      <Link className="btn primary" to={paths.review(id, packet.round)}>
        Open packet
      </Link>
    </div>
  );
}

/**
 * Open question (UI_SPEC §6.3): who asked and when, the question, an answer
 * box and *Send answer*. An active lead sees the unread answer status; an
 * ended lead's successor or next claimant is named by QuestionSuccessor.
 */
export function QuestionBanner({
  itemId,
  question,
  agent,
  unread,
  hasLead = true,
  status,
  form = null,
  documents,
  links,
}: {
  itemId: string;
  question: NonNullable<ItemDetailResponse['item']['open_question']>;
  /** Who asked, for "Waiting for codex to read it". */
  agent: string;
  /** The answer hasn't been delivered yet (BUILD_SPEC §5.7). */
  unread: boolean;
  /** A released answer is addressed to the next claimant below. */
  hasLead?: boolean;
  status?: ItemDetailResponse['latest_question_status'];
  /** Decision 47: the answer dialog's content; null on an older question. */
  form?: QuestionForm | null;
  documents?: readonly PlanningDocumentLink[];
  links: ItemDetailResponse['item']['links'];
}) {
  if (question.answer) {
    return (
      <Callout tone="ok" className="mb answered">
        You answered: “{question.answer}”.{unread && hasLead ? ' Answer not yet delivered.' : ''}
        {status?.question_id === question.id && (
          <div className="src" role="group" aria-label="Answer delivery status">
            {status.coordinator
              ? `Coordinator: ${status.coordinator}. `
              : 'Coordinator not recorded. '}
            {status.relay_state === 'pending' && 'Coordinator relay pending. '}
            {status.relay_state === 'attempted' &&
              `Coordinator relay attempted ${status.relay_attempt_count} time${status.relay_attempt_count === 1 ? '' : 's'}; no acknowledgement recorded. `}
            {status.relay_state === 'acknowledged' && 'Coordinator relay acknowledged. '}
            {status.relay_state === 'withdrawn' && 'Coordinator relay withdrawn. '}
            {status.relay_state === 'none' && 'No coordinator relay recorded. '}
            {status.delivered_at ? (
              <>
                Answer delivered to the asking agent at{' '}
                <time dateTime={status.delivered_at}>{formatClock(status.delivered_at)}</time>.
              </>
            ) : null}
          </div>
        )}
        {unread && (
          <div className="src">
            If a successor is offered below, choose one; otherwise no action is needed while the
            answer awaits delivery.
          </div>
        )}
        {unread && <QuestionSuccessor itemId={itemId} questionId={question.id} hasLead={hasLead} />}
      </Callout>
    );
  }
  return (
    <div className="banner q" data-banner="question">
      <Icon name="question" />
      <div className="grow">
        <b>
          {agent} asked at{' '}
          <span title={isoTitle(question.asked_at)}>{formatClock(question.asked_at)}</span>:
        </b>{' '}
        “{question.text}”
        <PlanningDocumentLinks itemId={itemId} documents={documents} />
        {blockerClaim(question.text, itemId, links).map((evidence) => (
          <div className="src" data-blocker-evidence="" key={evidence}>
            Link check: {evidence}
          </div>
        ))}
        <div className="q-banner-action">
          {form && <RecommendedLine form={form} />}
          <QuestionAnswer
            key={question.id}
            itemId={itemId}
            questionId={question.id}
            question={question.text}
            form={form}
            agent={agent}
            askedAt={question.asked_at}
            documents={documents}
            linkEvidence={blockerClaim(question.text, itemId, links)}
            buttonLabel={`Answer ${agent} on ${itemId}`}
          />
        </div>
        {/* An older answer that no agent has yet still needs its successor (DKT-659). */}
        {status && status.question_id !== question.id && !status.read_by_agent_at && (
          <QuestionSuccessor itemId={itemId} questionId={status.question_id} hasLead={hasLead} />
        )}
      </div>
      <HelpLink anchor="item.question" />
    </div>
  );
}

/**
 * The questions of this item's epic, as Needs you shows them (DKT-659; FR-032):
 * how many are left, each one in full, *Send these now* and *Answer* or
 * *Continue*, which open the same window.
 */
export function QuestionEntryBanner({
  group,
  itemId,
}: {
  group: NonNullable<NonNullable<ItemDetailResponse['questions']>['group']>;
  itemId: string;
}) {
  const words = entryWords(group);
  return (
    <div className="banner q" data-banner="question-entry" data-count={group.needed.length}>
      <Icon name="question" />
      <div className="grow">
        <b>{words.head}</b>
        {words.answered && `, ${words.answered}`}
        {group.item_id !== itemId && (
          <>
            {' '}
            on{' '}
            <Link to={paths.item(group.item_id)}>
              {group.item_id} {group.title}
            </Link>
          </>
        )}
        <ul className="q-entry-list">
          {group.needed.map((q) => (
            <li key={q.id}>
              {q.item_id !== group.item_id && <span className="mono muted">{q.item_id} </span>}
              {q.text}
            </li>
          ))}
        </ul>
        {words.saved && <div className="src">{words.saved}</div>}
        <div className="row q-banner-action">
          {group.unsent > 0 && <SendTheseNow itemId={group.item_id} />}
          <EntryAnswer group={group} row={null} />
        </div>
      </div>
      <HelpLink anchor="item.question" />
    </div>
  );
}

/** Who asked the open question: the latest `question.asked` in the activity, else the lead. */
export function askerOf(data: ItemDetailResponse): string {
  const asked = data.activity.find((a) => a.type === 'question.asked');
  return asked?.actor ?? data.item.lead?.client ?? data.item.runs[0]?.client ?? 'the agent';
}

/** Out of scope: "RCP-21 belongs to Recipe App, outside the project you're viewing." */
export function OutOfScopeBanner({
  id,
  project,
  inDetails = false,
}: {
  id: string;
  project: string;
  inDetails?: boolean;
}) {
  const { setScope } = useShell();
  const boot = useBootstrap();
  const name = boot.data?.projects.find((p) => p.key === project)?.short_name ?? project;
  return (
    <Callout className={inDetails ? undefined : 'mb'}>
      <div className="row wrap">
        <span className="grow">
          {id} belongs to <b>{name}</b>, outside the project you’re viewing.
        </span>
        <Button size="sm" onClick={() => setScope(project)}>
          Switch to {name}
        </Button>
      </div>
    </Callout>
  );
}

/** From review: "Created from your human review of RCP-12 (…)" (UI_SPEC §6.3). */
export function FromReviewBanner({
  from,
}: {
  from: NonNullable<ItemDetailResponse['from_review']>;
}) {
  return (
    <Callout className="mb">
      Created from your human review of{' '}
      <Link to={paths.review(from.item_id, from.round)}>{from.item_id}</Link>
      {from.text ? ` (“${from.text}”)` : ''}.
    </Callout>
  );
}

/**
 * The banners above the tabs, visible on every tab (UI_SPEC §6.3).
 * Epics keep their problems and project notice in Details, Status details.
 */
export function ItemBanners({ data }: { data: ItemDetailResponse }) {
  const { scope } = useShell();
  const item = data.item;
  const several = isSeveral(data.questions?.group);
  return (
    <>
      <PausedBanner project={item.project} />
      {item.type !== 'Epic' && <ProblemBanners data={data} />}
      {item.type !== 'Epic' && scope !== 'all' && item.project !== scope && (
        <OutOfScopeBanner id={item.id} project={item.project} />
      )}
      {data.open_packet && <PacketBanner id={item.id} packet={data.open_packet} />}
      {several && <QuestionEntryBanner group={data.questions!.group!} itemId={item.id} />}
      {/* With an entry of several, this item's own answer still shows how it is delivered. */}
      {item.open_question && (!several || item.open_question.answer) && (
        <QuestionBanner
          itemId={item.id}
          question={item.open_question}
          agent={askerOf(data)}
          unread={data.answer_unread}
          hasLead={item.lead !== null}
          status={data.latest_question_status}
          form={data.question_form ?? null}
          documents={data.documents}
          links={item.links}
        />
      )}
      {data.from_review && <FromReviewBanner from={data.from_review} />}
    </>
  );
}
