/**
 * TicketCard and EpicCard (UI_SPEC §4, §6.2.1).
 */
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  STATUS_LABELS,
  type EpicCard as EpicCardData,
  type EpicRollup,
  type LeadParked,
  type WorkItem,
} from '@docket/shared';
import { formatAge, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { Button } from './Button';
import { BlockedChip, Chip, WaitChip } from './Chip';
import { Priority, RolloutMark, RunLine, TypeIcon, parkedReason } from './Badges';
import { Label } from './Label';
import { StatusBar } from './StatusBar';
import { epicDepsNames, epicDepsText } from './EpicDeps';
import { EpicHeadline } from './EpicHeadline';
import { FinishedPartlyNote } from './FinishedPartly';
import { ActivityDetails, GithubCiLinks, WorkActivity } from './WorkActivity';
import { WorkflowLine } from './WorkflowLine';
import { releaseWaitSummary } from './ReleaseWait';
import { QuietLeadClock } from './QuietLead';
import { StatusChip } from './Chip';

/** `codex · orca-w1`. */
export function leadName(lead: { client: string; label: string | null }): string {
  return lead.label ? `${lead.client} · ${lead.label}` : lead.client;
}

/**
 * The reason on a lead's run line (UI_SPEC §5): a parked lead says what it
 * waits on, or "ready to resume" once that has cleared. Other states need none.
 */
export function leadReason(parked: LeadParked | null | undefined): string | undefined {
  if (!parked) return undefined;
  if (parked.resume_ready) return 'ready to resume';
  // Decision 42: newer activity says the park may be out of date.
  if (parked.activity) return 'activity since parked';
  return parkedReason(parked.waiting_on);
}

/** "For you" on a list row: a packet is ready or a question is open (UI_SPEC §5). */
export function ForYouChip() {
  return (
    <Chip kind="warn" icon="attention" title="A packet is ready or an agent asked you something">
      For you
    </Chip>
  );
}

/** The human review chip on a card (UI_SPEC §5): packet ready, later, or deferred. */
export function ReviewChip({
  item,
}: {
  item: Pick<WorkItem, 'packet_ready' | 'human_review' | 'status'>;
}) {
  if (item.packet_ready)
    return (
      <Chip kind="warn" icon="packet">
        Packet ready
      </Chip>
    );
  const open = item.status !== 'done' && item.status !== 'canceled';
  if (open && item.human_review.declared > 0)
    return (
      <Chip
        kind="neutral"
        icon="person"
        title="You'll get a handoff packet when this reaches Review"
      >
        Human review later
      </Chip>
    );
  if (!open && item.human_review.deferred > 0)
    return (
      <Chip kind="info" icon="pause">
        Review deferred
      </Chip>
    );
  return null;
}

/**
 * A board card. Variants follow the item: Blocked (red left edge; decision
 * 57: only when the wait needs attention), for you (amber left edge), Queued
 * (calm dashed edge), done (+ *Archive*, outside the card link). Unclaimed
 * cards show no run line. Review cards with a ready packet open the packet.
 */
export function TicketCard({
  item,
  now,
  onArchive,
  onUnarchive,
}: {
  item: WorkItem;
  now?: Date;
  onArchive?: () => void;
  onUnarchive?: () => void;
}) {
  const toPacket = item.status === 'review' && item.packet_ready;
  const kind = item.wait?.kind ?? (item.blocked ? 'blocked' : null);
  const edge =
    kind === 'blocked' ? 'isblocked' : item.for_you ? 'owed' : kind === 'queued' ? 'isqueued' : '';
  const card = (
    <Link
      to={toPacket ? paths.review(item.id) : paths.item(item.id)}
      className={['tcard', edge, item.archived && 'archived'].filter(Boolean).join(' ')}
      title={toPacket ? 'Open the handoff packet' : item.title}
      data-item={item.id}
    >
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="row">
          <span className="mono muted">{item.id}</span>
          <TypeIcon
            type={item.type}
            inferred={item.type_inferred === true}
            original={item.type_original}
          />
          {item.rollout && <RolloutMark />}
        </span>
        <Priority p={item.priority} />
      </div>
      <div className="t">{item.title}</div>
      <WorkflowLine state={item.workflow_state} assigned={!!item.lead} />
      {item.activity?.quiet_lead && (
        <div className="meta">
          <StatusChip status={item.status} />
          <QuietLeadClock quiet={item.activity.quiet_lead} withinControl />
        </div>
      )}
      {(item.epic || item.labels.length > 0) && (
        <div className="meta">
          {item.epic && item.epic_title && (
            <span className="ptag" title={item.epic_title}>
              <span style={{ color: 'var(--t-epic)' }} aria-hidden="true">
                ◆
              </span>{' '}
              {item.epic_title}
            </span>
          )}
          {item.labels.map((l) => (
            <Label key={l} project={item.project} name={l} asLink={false} />
          ))}
        </div>
      )}
      {(item.blocked ||
        item.packet_ready ||
        item.human_review.declared > 0 ||
        item.shared_flags) && (
        <div className="meta">
          {item.wait ? <WaitChip wait={item.wait} /> : <BlockedChip blockers={item.blocked_by} />}
          <ReviewChip item={item} />
          <SharedFlags flags={item.shared_flags} />
        </div>
      )}
      {/* Decision 48: a blocked card's chip already names its blockers. */}
      {!item.blocked && item.ready_state?.waiting_on && (
        <div className="meta src" data-card-waiting="">
          Waits on {item.ready_state.waiting_on}
        </div>
      )}
      {/* Decision 61: a partial exit leads, ahead of the run line. */}
      {item.finished_partly && <FinishedPartlyNote partly={item.finished_partly} />}
      {item.activity !== undefined ? (
        <WorkActivity activity={item.activity} github={item.github} />
      ) : item.lead ? (
        <RunLine
          state={item.lead.run_state}
          reason={leadReason(item.lead_parked)}
          agent={leadName(item.lead)}
          age={formatAge(item.last_activity_at, now)}
          ageTitle={`Last activity ${isoTitle(item.last_activity_at)}`}
        />
      ) : null}
      {item.producer && item.activity === undefined && (
        <div className="meta src" data-card-producer={item.producer.name}>
          {item.producer.between_workers
            ? `Between workers · ${item.producer.name}`
            : `Producer ${item.producer.name}`}
        </div>
      )}
    </Link>
  );
  // DKT-135: the evidence disclosure sits beside the card link, never inside it.
  const details = item.activity ? (
    <ActivityDetails activity={item.activity} subject={item.id} />
  ) : null;
  if (item.status !== 'done') {
    return (
      <div className={details ? 'tcw has-details' : 'tcw'}>
        {card}
        {details}
        <GithubCiLinks github={item.github} />
      </div>
    );
  }
  return (
    <div className={item.github ? 'tcw done has-ci' : 'tcw done'}>
      {card}
      <GithubCiLinks github={item.github} />
      {item.archived
        ? onUnarchive && (
            <Button size="sm" className="archbtn" onClick={onUnarchive}>
              Unarchive
            </Button>
          )
        : onArchive && (
            <Button
              size="sm"
              className="archbtn"
              onClick={onArchive}
              title="Hide it from your views. It stays in the tracker and in search."
            >
              Archive
            </Button>
          )}
    </div>
  );
}

/**
 * Decision 36 (UI_SPEC §6.3.6): "overlap" while an overlap question waits for
 * the owner, "conflict ahead" while the radar has an open finding.
 */
export function SharedFlags({ flags }: { flags: WorkItem['shared_flags'] }) {
  if (!flags) return null;
  return (
    <>
      {flags.overlap && (
        <Chip kind="warn" title="Another in-flight item changes the same shared part">
          overlap
        </Chip>
      )}
      {flags.conflict && (
        <Chip kind="bad" icon="git" title="The conflict radar sees a merge conflict ahead">
          conflict ahead
        </Chip>
      )}
    </>
  );
}

/** An epic with no tickets (B35), on its page. */
export function epicEmptyText(status: EpicCardData['status']): string {
  return `No tickets yet · ${STATUS_LABELS[status]}`;
}

/**
 * Keep complete signals in priority order. The line never clips a word: trailing
 * signals become +N, while the tooltip and description retain every signal.
 */
export function fitEpicSignals(
  widths: number[],
  available: number,
  plusWidth: number,
  gap: number,
) {
  const total =
    widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * gap;
  if (total <= available) return { visible: widths.length, hidden: 0 };
  for (let visible = widths.length - 1; visible >= 0; visible--) {
    const used = widths.slice(0, visible).reduce((sum, width) => sum + width, 0);
    if (used + visible * gap + plusWidth <= available) {
      return { visible, hidden: widths.length - visible };
    }
  }
  return { visible: 0, hidden: widths.length };
}

type EpicSignal = { key: string; text: string; detail?: string; tone?: string };

/** The same complete words serve the tile's tooltip and accessible description. */
export function rollupDescription(rollup: EpicRollup): string {
  const { counts, rows } = rollup;
  const forYou =
    counts.question +
    counts.packet +
    rows.filter((r) => r.kind === 'owner_step' && r.when === 'now').length;
  const problems = counts.problem + counts.partial_exit;
  const waits =
    counts.outside_blocker +
    rows.filter((r) => r.kind === 'owner_step' && r.when === 'coming').length;
  const parts = [
    `${forYou} for you`,
    `${problems} ${problems === 1 ? 'problem' : 'problems'}`,
    `${waits} ${waits === 1 ? 'wait' : 'waits'}`,
    `${counts.known_gap} not ready`,
  ];
  if (rows.length) parts.push(...rows.map((row) => `${row.item_id}: ${row.text}`));
  if (rollup.stalled) parts.push(rollup.stalled);
  return parts.join('; ');
}

function epicSignals(epic: EpicCardData, forYou: number): EpicSignal[] {
  const signals: EpicSignal[] = [];
  const add = (key: string, text: string, detail?: string, tone?: string) =>
    signals.push({ key, text, detail, tone });
  const { queued = 0, blocked = 0 } = epic.children;
  if (epic.rollup) {
    const { counts, rows } = epic.rollup;
    const asks =
      counts.question +
      counts.packet +
      rows.filter((r) => r.kind === 'owner_step' && r.when === 'now').length;
    const problems = counts.problem + counts.partial_exit;
    const waits =
      counts.outside_blocker +
      rows.filter((r) => r.kind === 'owner_step' && r.when === 'coming').length;
    if (asks) add('for-you', `${asks} for you`, undefined, 'warn');
    if (problems)
      add('problems', `${problems} ${problems === 1 ? 'problem' : 'problems'}`, undefined, 'bad');
    if (waits) add('waits', `${waits} ${waits === 1 ? 'wait' : 'waits'}`);
    if (counts.known_gap) add('not-ready', `${counts.known_gap} not ready`);
  } else if (forYou > 0) add('for-you', `${forYou} for you`, undefined, 'warn');
  if (epic.child_activity?.live || epic.activity?.live) add('live', 'Live', undefined, 'ok');
  else if (epic.activity && epic.activity.kind === 'on_hold')
    add('on-hold', 'On hold', epic.activity.line1.text, 'warn');
  if (blocked > 0) add('blocked', `Blocked ${blocked}`, undefined, 'bad');
  if (epic.release?.open_bugs)
    add(
      'release',
      `Release waits on ${epic.release.open_bugs} bug${epic.release.open_bugs === 1 ? '' : 's'}`,
      epic.release.id ? `Release ${epic.release.id}` : undefined,
      'bad',
    );
  const releaseWait = releaseWaitSummary(epic.workflow_state, epic.lead?.label ?? null);
  if (releaseWait)
    add(
      'waiting',
      releaseWait,
      epic.workflow_state?.pending_steps?.map((step) => step.satisfied_by).join('; '),
      'info',
    );
  if (epic.midflight?.untriaged)
    add(
      'untriaged',
      `${epic.midflight.untriaged} untriaged`,
      epic.midflight.added
        .filter((ticket) => ticket.untriaged)
        .map((ticket) => `${ticket.id} ${ticket.title}`)
        .join(', '),
      'warn',
    );
  if (epic.readiness?.state === 'not_ready')
    add(
      'readiness',
      `Not ready: ${epic.readiness.unshaped.length} unshaped`,
      epic.readiness.unshaped.map((ticket) => `${ticket.id} ${ticket.title}`).join(', '),
    );
  if (epic.waits_on?.length) add('deps', epicDepsText(epic.waits_on), epicDepsNames(epic.waits_on));
  if (epic.github?.checks_status === 'failed')
    add('pr-checks', 'PR checks failed', undefined, 'bad');
  if (queued > 0) add('queued', `Queued ${queued}`);
  return signals;
}

/** 4px epic edge and the approved three-line tile (DKT-375 Option A). */
export function EpicCard({
  epic,
  forYou = epic.children.for_you,
  current = false,
  matched,
}: {
  epic: EpicCardData;
  forYou?: number;
  current?: boolean;
  matched?: { count: number; word: string };
}) {
  const { total, done, by_status } = epic.children;
  const releaseWait = releaseWaitSummary(epic.workflow_state, epic.lead?.label ?? null);
  const descriptionId = useId();
  const lineRef = useRef<HTMLSpanElement>(null);
  const plusRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState<number>(Number.MAX_SAFE_INTEGER);
  const matchingKey = matched?.word.toLowerCase().replace(/\s+/g, '-');
  const signals = epic.headline
    ? []
    : epicSignals(epic, forYou).filter(
        (signal) =>
          !(['for-you', 'blocked', 'queued'].includes(signal.key) && signal.key === matchingKey),
      );
  if (matched && !epic.headline)
    signals.unshift({ key: 'matched', text: `${matched.count} ${matched.word}`, tone: 'info' });
  const describedSignals = epic.rollup
    ? signals.filter(
        (signal) => !['for-you', 'problems', 'waits', 'not-ready'].includes(signal.key),
      )
    : signals;
  const description = epic.headline
    ? ''
    : [
        ...(epic.rollup ? [rollupDescription(epic.rollup)] : []),
        ...describedSignals.map(
          (signal) => `${signal.text}${signal.detail ? ` (${signal.detail})` : ''}`,
        ),
      ].join('; ');

  useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line) return;
    const fit = () => {
      const parts = [...line.querySelectorAll<HTMLElement>('[data-epic-signal]')];
      const widths = parts.map((part) => part.getBoundingClientRect().width);
      const gap = Number.parseFloat(getComputedStyle(line).columnGap) || 0;
      const plusWidth = plusRef.current?.getBoundingClientRect().width ?? 0;
      setVisible(fitEpicSignals(widths, line.clientWidth, plusWidth, gap).visible);
    };
    fit();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    resize?.observe(line);
    return () => resize?.disconnect();
  }, [epic, forYou, matched?.count, matched?.word]);

  return (
    <div className="epiccard-wrap">
      <Link
        className={`epiccard${total === 0 ? ' empty' : ''}${epic.headline ? ' headline' : epic.rollup?.stalled ? ' stalled' : ''}`}
        to={paths.item(epic.id, 'map')}
        aria-current={current || undefined}
        aria-describedby={description ? descriptionId : undefined}
        title={[epic.title, epic.headline?.text, description].filter(Boolean).join('\n')}
      >
        <span className="epiccard-line epiccard-title" data-epic-line="title">
          <TypeIcon type="Epic" />
          <span className="et">{epic.title}</span>
        </span>
        <span className="epiccard-line epiccard-progress src" data-epic-line="progress">
          <span className="mono muted">{epic.id}</span>
          {total > 0 && <StatusBar counts={by_status} label={`${done} of ${total} done`} mini />}
          <span>
            {total > 0 ? `${done}/${total}` : 'No tickets'}
            {!epic.headline && (
              <>
                {' · '}
                {releaseWait && total > 0 && done === total ? 'Built' : STATUS_LABELS[epic.status]}
              </>
            )}
          </span>
        </span>
        {epic.headline ? (
          <>
            {matched && (
              <span className="epiccard-match src" data-epic-match="">
                {matched.count} {matched.word}
              </span>
            )}
            <EpicHeadline size="tile" headline={epic.headline} />
          </>
        ) : (
          <span
            className="epiccard-line epiccard-attention src"
            data-epic-line="attention"
            ref={lineRef}
            aria-hidden="true"
          >
            {signals.map((signal, index) => (
              <span
                key={`${signal.key}-${index}`}
                className={`epiccard-signal${signal.tone ? ` ${signal.tone}` : ''}`}
                data-epic-signal={signal.key}
                data-fit-hidden={index >= visible || undefined}
              >
                {signal.text}
              </span>
            ))}
            {signals.length > visible && (
              <span className="epiccard-plus" data-has-visible={visible > 0 || undefined}>
                +{signals.length - visible}
              </span>
            )}
            <span
              className="epiccard-plus-measure"
              data-has-visible="true"
              ref={plusRef}
              aria-hidden="true"
            >
              +{signals.length}
            </span>
          </span>
        )}
        {!epic.headline && epic.rollup?.stalled && (
          <span className="epiccard-stalled" data-epic-stalled="">
            {epic.rollup.stalled}
          </span>
        )}
      </Link>
      {description && (
        <span id={descriptionId} hidden>
          {description}
        </span>
      )}
    </div>
  );
}
