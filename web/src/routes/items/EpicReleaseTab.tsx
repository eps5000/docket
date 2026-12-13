import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ITEM_ID_RE, type ItemDetailResponse, type ReleaseGateState } from '@docket/shared';
import { Card, EmptyState, HumanReviewChip, Section } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatStamp, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { DocumentList } from './details/DocumentsSection';
import { EpicPostmortem } from './EpicPostmortem';

type Item = ItemDetailResponse['item'];
const CHECK_STATE_LABELS = {
  todo: 'Not run',
  pass: 'Passed',
  fail: 'Failed',
  skipped: 'Skipped',
} satisfies Record<Item['checklist']['checks'][number]['state'], string>;
const WORK_STATE_LABELS = {
  todo: 'To do',
  current: 'Current',
  done: 'Done',
  blocked: 'Blocked',
  skipped: 'Skipped',
} satisfies Record<Item['checklist']['work'][number]['state'], string>;

/** The epic owns release work unless it still has a legacy Release ticket. */
export function EpicReleaseTab({ data }: { data: ItemDetailResponse }) {
  const legacyId =
    data.epic_release?.on === 'ticket'
      ? data.epic_release.release
      : data.epic_release
        ? null
        : (data.release?.id ?? null);
  const legacy = useQuery({
    queryKey: queryKeys.item(legacyId ?? ''),
    queryFn: () => apiClient['items.get']({ params: { id: legacyId! } }),
    enabled: legacyId !== null,
  });
  const source = legacyId ? legacy.data : data;
  const sourceId = legacyId ?? data.item.id;
  const state = data.epic_release;
  const bugs = data.release?.open_bugs ?? [];
  const bugIds = new Set(bugs.map((bug) => bug.id));
  const tickets = (data.release?.left ?? []).filter((id) => !bugIds.has(id));
  const listed = new Set([...tickets, ...bugIds]);

  return (
    <div className="stack1" data-section="release-tab">
      <Card padded>
        {legacyId ? (
          <div>
            Release ticket <Link to={paths.item(legacyId)}>{legacyId}</Link>
          </div>
        ) : (
          <div>
            {data.item.status === 'done'
              ? 'Epic release · Done'
              : data.item.status === 'canceled'
                ? 'Epic release · Canceled'
                : 'This epic releases on itself'}
          </div>
        )}
      </Card>
      {(tickets.length > 0 || bugs.length > 0) && (
        <Section sectionKey="release-tickets" title="Tickets and bugs">
          {tickets.length > 0 && (
            <div>
              <h4>Tickets to finish</h4>
              <ul>
                {tickets.map((id) => (
                  <li key={id}>
                    <Link to={paths.item(id)}>{id}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {bugs.length > 0 && (
            <div>
              <h4>Open bugs</h4>
              <ul>
                {bugs.map((bug) => (
                  <li key={bug.id}>
                    <p>
                      <Link to={paths.item(bug.id)}>{bug.id}</Link> {bug.title}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Section>
      )}
      <Section sectionKey="release-gates" title="Release gates">
        {state ? (
          <ul className="release-gates">
            {state.gates.map((gate) => (
              <GateRow key={gate.gate} gate={gate} listed={listed} />
            ))}
          </ul>
        ) : data.item.status === 'done' ? (
          <div>Release closed · Done</div>
        ) : (
          <EmptyState text="Release gates are unavailable." />
        )}
      </Section>
      {legacyId && legacy.isPending ? (
        <Card padded>Loading {legacyId} checks and review.</Card>
      ) : legacyId && legacy.isError ? (
        <Card padded>Could not load {legacyId} checks and review.</Card>
      ) : source ? (
        <>
          <ReleaseChecks item={source.item} sourceId={sourceId} />
          <ReleaseReview data={source} sourceId={sourceId} />
        </>
      ) : null}
      <EpicPostmortem data={data} />
    </div>
  );
}

function GateRow({ gate, listed }: { gate: ReleaseGateState; listed: ReadonlySet<string> }) {
  const extra = gate.items.filter((item) => !listed.has(item));
  return (
    <li data-release-gate={gate.gate}>
      <div className="lrow">
        <span className="grow">{gate.label}</span>
        <b>{gate.passed ? 'Passed' : 'Holding'}</b>
      </div>
      {!gate.passed && extra.length > 0 && (
        <ul>
          {extra.map((item, index) => (
            <li key={`${item}-${index}`}>
              {ITEM_ID_RE.test(item) ? <Link to={paths.item(item)}>{item}</Link> : item}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function CheckRow({ row }: { row: Item['checklist']['checks'][number] }) {
  return (
    <div className="release-checkrow" data-release-check={row.id}>
      <span data-check-text>
        {row.text}
        {row.after_review && <span className="src"> · after your review</span>}
      </span>
      <span data-check-state>{CHECK_STATE_LABELS[row.state]}</span>
      {row.evidence && (
        <span className="src release-evidence" data-check-evidence>
          {row.evidence}
        </span>
      )}
    </div>
  );
}

function ReleaseChecks({ item, sourceId }: { item: Item; sourceId: string }) {
  const checks = item.checklist.checks;
  const steps = item.checklist.work;
  const journeys = checks.filter((c) => /journey|end.to.end|smoke|integrat/i.test(c.text));
  const journeySteps = steps.filter((s) => /journey|end.to.end|smoke|integrat/i.test(s.text));
  const coverage = checks.filter((c) => /coverage/i.test(c.text));
  const coverageDocs = item.documents.filter((d) => /coverage/i.test(d.name));
  return (
    <Section
      sectionKey="epic-release-checks"
      title="Coverage and integrated journeys"
      extraHead={<Link to={paths.item(sourceId, 'checklist')}>Checklist</Link>}
    >
      <h4>Coverage</h4>
      {coverage.map((c) => (
        <CheckRow key={c.id} row={c} />
      ))}
      {coverageDocs.length > 0 && <DocumentList docs={coverageDocs} />}
      {coverage.length === 0 && coverageDocs.length === 0 && (
        <EmptyState text="No coverage result recorded." />
      )}
      <h4>Integrated journeys</h4>
      {journeys.map((c) => (
        <CheckRow key={c.id} row={c} />
      ))}
      {journeySteps.map((s) => (
        <div className="release-checkrow" key={s.id} data-release-step={s.id}>
          <span>{s.text}</span>
          <span>{WORK_STATE_LABELS[s.state]}</span>
        </div>
      ))}
      {journeys.length === 0 && journeySteps.length === 0 && (
        <EmptyState text="No integrated journey check recorded." />
      )}
    </Section>
  );
}

function ReleaseReview({ data, sourceId }: { data: ItemDetailResponse; sourceId: string }) {
  const items = data.item.checklist.human_review;
  const packet = data.open_packet;
  const decidedRound = data.item.packets
    .filter((p) => p.state === 'decided')
    .reduce((latest, p) => Math.max(latest, p.round), 0);
  const decided = useQuery({
    queryKey: queryKeys.review(sourceId, decidedRound),
    queryFn: () =>
      apiClient['review.get']({ params: { id: sourceId }, query: { round: decidedRound } }),
    enabled: decidedRound > 0,
  });
  const decision = decided.data?.rounds.find((round) => round.round === decidedRound)?.outcome;
  const decidedAt = decided.data?.packet.items
    .map((item) => item.decision?.decided_at)
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);
  const decisionLabel = decided.isPending
    ? 'Loading decision…'
    : decision === 'approved'
      ? 'Approved'
      : decision === 'sent_back'
        ? 'Sent back'
        : decision === 'closed_with_deferred'
          ? 'Closed with deferred checks'
          : 'Decision unavailable';
  return (
    <Section
      sectionKey="epic-release-review"
      title="Owner review"
      summary={
        packet
          ? `Packet ready · round ${packet.round}`
          : decidedRound
            ? `Latest decision · round ${decidedRound}`
            : items.length
              ? `${items.length} items`
              : 'None declared'
      }
      extraHead={packet ? <Link to={paths.review(sourceId)}>Open packet</Link> : undefined}
    >
      {items.length > 0 ? (
        items.map((item) => (
          <div className="lrow" key={item.id} data-release-review={item.id}>
            <span className="grow">{item.text}</span>
            <HumanReviewChip state={item.state} />
          </div>
        ))
      ) : (
        <EmptyState text="No owner review declared." />
      )}
      {packet && (
        <div className="lrow" data-release-packet={packet.packet_id}>
          <span className="grow">
            Open packet · round {packet.round} · {packet.to_verify} to verify
          </span>
          <span>Verify target: {packet.verify_target ?? 'Not recorded'}</span>
        </div>
      )}
      {decidedRound > 0 && (
        <div data-release-decided-packet={decidedRound}>
          <div>
            Decided packet · round {decidedRound} · {decisionLabel}
          </div>
          <div className="src">
            {/* Packet decisions are owner-only; the review response supplies the exact round and time. */}
            Decided by you
            {decidedAt && (
              <>
                {' · '}
                <time dateTime={decidedAt} title={isoTitle(decidedAt)}>
                  {formatStamp(decidedAt)}
                </time>
              </>
            )}
            {' · '}
            <Link to={paths.review(sourceId, decidedRound)}>View packet</Link>
          </div>
        </div>
      )}
    </Section>
  );
}
