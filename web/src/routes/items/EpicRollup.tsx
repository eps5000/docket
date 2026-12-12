import { Link } from 'react-router';
import type { EpicRollup as EpicRollupData, EpicRollupRow } from '@docket/shared';
import { Card } from '../../components/kit';

const groups: { title: string; accept: (row: EpicRollupRow) => boolean }[] = [
  {
    title: 'For you now',
    accept: (row) =>
      row.kind === 'question' ||
      row.kind === 'packet' ||
      row.kind === 'known_gap' ||
      (row.kind === 'owner_step' && row.when === 'now'),
  },
  {
    title: 'Coming up for you',
    accept: (row) => row.kind === 'owner_step' && row.when === 'coming',
  },
  { title: 'Problems agents are handling', accept: (row) => row.kind === 'problem' },
  { title: 'Held up by other epics', accept: (row) => row.kind === 'outside_blocker' },
  { title: 'Partial exits', accept: (row) => row.kind === 'partial_exit' },
];

/** One ticket action per row; the action itself remains on the ticket page. */
export function EpicRollup({
  rollup,
  unreadReplies = 0,
  epicId,
}: {
  rollup: Pick<EpicRollupData, 'rows' | 'stalled'> | undefined;
  unreadReplies?: number;
  epicId?: string;
}) {
  if (!rollup?.rows.length && !rollup?.stalled && !unreadReplies) return null;
  return (
    <section aria-label="Across its tickets" id="across-tickets" className="epic-rollup">
      <Card padded>
        <h2>Across its tickets</h2>
        {rollup?.stalled && (
          <p className="chip c-bad" data-epic-stalled="">
            {rollup.stalled}
          </p>
        )}
        <div className="kit-scroll-region" role="region" aria-label="Ticket oversight" tabIndex={0}>
          {!!unreadReplies && epicId && (
            <p className="epic-rollup-chat-line">
              <Link to={`/items/${encodeURIComponent(epicId)}?tab=chat`}>
                Chat · {unreadReplies} new {unreadReplies === 1 ? 'reply' : 'replies'}
              </Link>
            </p>
          )}
          {groups.map((group) => {
            const rows = rollup?.rows.filter(group.accept) ?? [];
            if (!rows.length) return null;
            return (
              <div className="epic-rollup-group" key={group.title}>
                <h3>
                  {group.title} · {rows.length}
                </h3>
                <ul>
                  {rows.map((row, index) => (
                    <li key={`${row.kind}/${row.item_id}/${index}`}>
                      <Link to={`/items/${encodeURIComponent(row.item_id)}`} className="mono">
                        {row.item_id}
                      </Link>{' '}
                      {row.item_title}: {row.text}{' '}
                      {row.resolver && <span className="src">· handled by {row.resolver}</span>}{' '}
                      <Link to={row.action_href}>{row.action_label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </Card>
    </section>
  );
}
