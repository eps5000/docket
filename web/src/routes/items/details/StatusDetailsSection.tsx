import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { ReactNode } from 'react';
import { midflightReasonWords, type ItemDetailResponse } from '@docket/shared';
import { useShell } from '../../../app/ShellState';
import { apiClient } from '../../../app/queryClient';
import { Label, Section, latestPartialExit } from '../../../components/kit';
import { formatStamp, isoTitle } from '../../../lib/format';
import { paths } from '../../../lib/paths';
import { queryKeys } from '../../../lib/api';
import { AcknowledgeSelfReady } from '../../needs-you/SelfReadyCards';
import { OutOfScopeBanner } from '../ItemBanners';
import { ProblemBanners } from '../ProblemBanners';

type Row = { key: string; content: ReactNode };

function Facts({ title, rows }: { title: string; rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <h4 style={{ margin: 0 }}>{title}</h4>
      <ul style={{ margin: 0 }}>
        {rows.map(({ key, content }) => (
          <li key={key}>
            <p>{content}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The epic facts and actions that leave its header. */
export function StatusDetailsSection({ data }: { data: ItemDetailResponse }) {
  const { item } = data;
  const { scope } = useShell();
  const shared = useQuery({
    queryKey: queryKeys.itemShared(item.id),
    queryFn: () => apiClient['itemShared.get']({ params: { id: item.id } }),
  });
  const hasProblems =
    !!data.problems?.length ||
    !!data.resolutions?.length ||
    !!shared.data?.overlaps?.some((row) => row.state === 'open') ||
    !!shared.data?.holds?.some((row) => row.state === 'open') ||
    !!shared.data?.design_reviews?.some((row) => row.state === 'open');
  const outsideScope = scope !== 'all' && item.project !== scope;
  const waits = data.epic_waits ?? [];
  const waiting = item.links.blocks.filter((link) => !link.cleared && link.status !== 'canceled');
  const unshaped = data.epic_readiness?.unshaped ?? [];
  const added = data.epic_midflight?.added ?? [];
  const partial = latestPartialExit(item.runs);
  const unfinished = partial && !partial.exit.settled ? partial.exit.left : [];
  const packet = data.open_packet;
  const closed = item.status === 'done' && item.closed_by;
  const closedEvent = closed
    ? data.activity?.find(
        (row) => row.type === 'item.status_changed' && /\bdone\b/i.test(row.summary),
      )
    : null;
  const disagrees = item.workflow_state?.flags.disagrees;
  const origins =
    item.labels.length +
    Number(!!item.jira_key) +
    Number(!!item.split_from) +
    (item.split_into?.length ?? 0) +
    Number(!!data.from_review);
  if (
    !waits.length &&
    !waiting.length &&
    !unshaped.length &&
    !added.length &&
    !unfinished.length &&
    !packet &&
    !closed &&
    !disagrees &&
    !origins &&
    !hasProblems &&
    !outsideScope
  )
    return null;

  return (
    <Section sectionKey="status-details" title="Status details">
      <div className="stack1">
        {hasProblems && <ProblemBanners data={data} inDetails />}
        {outsideScope && <OutOfScopeBanner id={item.id} project={item.project} inDetails />}
        <Facts
          title="What it waits for"
          rows={waits.map((wait, index) => ({
            key: wait.epic ?? `loose-${index}`,
            content: (
              <>
                {wait.epic ? (
                  <>
                    <Link to={paths.item(wait.epic)}>{wait.epic}</Link> {wait.title}
                  </>
                ) : (
                  'Tickets with no epic'
                )}
                {' · '}
                {('reason' in wait && typeof wait.reason === 'string' && wait.reason) ||
                  `${wait.tickets} open ticket${wait.tickets === 1 ? '' : 's'}`}
              </>
            ),
          }))}
        />
        <Facts
          title="Epics waiting for this"
          rows={waiting.map((link) => ({
            key: link.link_id,
            content: (
              <>
                <Link to={paths.item(link.id)}>{link.id}</Link> {link.title}
              </>
            ),
          }))}
        />
        <Facts
          title="Tickets that need finishing"
          rows={unshaped.map((ticket) => ({
            key: ticket.id,
            content: (
              <>
                <Link to={paths.item(ticket.id)}>{ticket.id}</Link> {ticket.title} · Still needs its
                details.
              </>
            ),
          }))}
        />
        <Facts
          title="Added since it started"
          rows={added.map((ticket) => ({
            key: ticket.id,
            content: (
              <>
                <Link to={paths.item(ticket.id)}>{ticket.id}</Link> {ticket.title} ·{' '}
                {ticket.reason ? midflightReasonWords(ticket.reason) : 'No reason recorded'}
                {ticket.note && ` · ${ticket.note}`}
                {ticket.self_readied && (
                  <>
                    {' '}
                    · readied by its creator <AcknowledgeSelfReady id={ticket.id} />
                  </>
                )}
              </>
            ),
          }))}
        />
        <Facts
          title="Unfinished work"
          rows={unfinished.map((left, index) => ({
            key: `${index}-${left.text}`,
            content: (
              <>
                {left.text} · {left.why} · Needs: {left.needs}
                {left.item && (
                  <>
                    {' '}
                    · <Link to={paths.item(left.item)}>{left.item}</Link>
                  </>
                )}
              </>
            ),
          }))}
        />
        {packet && (
          <div>
            <h4 style={{ margin: 0 }}>Review waiting</h4>
            <p style={{ margin: 0 }}>
              Round {packet.round}
              {packet.estimate && ` · about ${packet.estimate}`}
              {packet.stale &&
                ` · Out of date: ${packet.criteria_changed ? 'what needs checking changed' : 'the work changed since this packet was made'}.`}
              {' · '}
              <Link to={paths.review(item.id)}>Open packet</Link>
            </p>
          </div>
        )}
        {closed && (
          <div>
            <h4 style={{ margin: 0 }}>Closed</h4>
            <p style={{ margin: 0 }}>
              Closed by {item.closed_by}
              {closedEvent && (
                <>
                  {' '}
                  on{' '}
                  <time dateTime={closedEvent.at} title={isoTitle(closedEvent.at)}>
                    {formatStamp(closedEvent.at)}
                  </time>
                </>
              )}
            </p>
          </div>
        )}
        {disagrees && <p>This status does not match what Docket has recorded.</p>}
        {origins > 0 && (
          <div>
            <h4 style={{ margin: 0 }}>Where it came from</h4>
            <ul style={{ margin: 0 }}>
              {item.labels.map((name) => (
                <li key={name}>
                  Label <Label project={item.project} name={name} />
                </li>
              ))}
              {item.jira_key && <li>Imported from Jira · {item.jira_key}</li>}
              {item.split_from && (
                <li>
                  Split from <Link to={paths.item(item.split_from)}>{item.split_from}</Link>
                </li>
              )}
              {item.split_into?.map((id) => (
                <li key={id}>
                  Split into <Link to={paths.item(id)}>{id}</Link>
                </li>
              ))}
              {data.from_review && (
                <li>
                  Created from your review of{' '}
                  <Link to={paths.review(data.from_review.item_id, data.from_review.round)}>
                    {data.from_review.item_id}
                  </Link>
                  {data.from_review.text && ` · ${data.from_review.text}`}
                </li>
              )}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}
