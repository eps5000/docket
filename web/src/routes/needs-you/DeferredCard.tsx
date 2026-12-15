import { Link } from 'react-router';
import { STATUS_LABELS, type DeferredRow } from '@docket/shared';
import { Card, CardHeader, EmptyState } from '../../components/kit';
import { paths } from '../../lib/paths';

/** Rows shown before *View all N →* (UI_SPEC §6.1). */
export const LOWER_CARD_ROWS = 3;

/**
 * Deferred, not verified · N (UI_SPEC §6.1): item, review text and its named
 * home, or a link to place an older bare deferral.
 */
export function DeferredCard({ rows }: { rows: readonly DeferredRow[] }) {
  return (
    <Card data-card="deferred">
      <CardHeader title={`Deferred, not verified · ${rows.length}`} />
      {rows.length === 0 ? (
        <EmptyState text="Nothing deferred." />
      ) : (
        rows.slice(0, LOWER_CARD_ROWS).map((r) => (
          <div className="mrow noico" key={r.hr_item_id}>
            <div style={{ minWidth: 0 }}>
              <div className="row" style={{ minWidth: 0 }}>
                <Link to={paths.item(r.item_id)} className="mono">
                  {r.item_id}
                </Link>
                <span className="tt">{r.title}</span>
              </div>
              <div className="src one" title={r.text}>
                {r.text}
              </div>
              <div className="src one">
                {r.moved_to ? (
                  <>
                    Not verified here · moved to{' '}
                    <Link to={paths.item(r.moved_to.item_id)} className="mono">
                      {r.moved_to.item_id}
                    </Link>{' '}
                    · {r.moved_to.reason}
                  </>
                ) : r.follow_up ? (
                  <>
                    Test ticket{' '}
                    <Link to={paths.item(r.follow_up.id)} className="mono">
                      {r.follow_up.id}
                    </Link>{' '}
                    · {STATUS_LABELS[r.follow_up.status].toLowerCase()}
                  </>
                ) : (
                  'Needs a home for later work'
                )}
              </div>
              {!r.follow_up && (
                <Link to={paths.item(r.item_id, 'checklist')}>
                  Move to later work on {r.item_id}
                </Link>
              )}
            </div>
          </div>
        ))
      )}
      {rows.length > 0 && (
        <div className="cardfoot">
          <span />
          <Link to={paths.work({ has: 'deferred_review', show: 'done' })}>
            View all {rows.length} →
          </Link>
        </div>
      )}
    </Card>
  );
}
