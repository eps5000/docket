import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { STATUS_LABELS, type EpicCard as EpicCardData, type WorkResponse } from '@docket/shared';
import { Button, EpicCard } from '../../components/kit';
import { rollupDescription } from '../../components/kit/Cards';
import { paths } from '../../lib/paths';

type NoEpic = NonNullable<WorkResponse['no_epic']>[number];
const columns = ['inbox', 'planning', 'ready', 'progress', 'review', 'done'] as const;

export function NoEpicGroups({ groups }: { groups: readonly NoEpic[] }) {
  if (!groups.length) return null;
  return (
    <section className="work-loose" aria-label="Work with no epic">
      {groups.map((group) => {
        const detail = rollupDescription(group.rollup);
        return (
          <Fragment key={group.project}>
            <Link
              className="epiccard work-loose-tile"
              data-loose-epic={group.project}
              to={paths.noEpic(group.project)}
              title={`No epic · ${group.project}\n${detail}`}
              aria-describedby={`no-epic-${group.project}-detail`}
            >
              <span className="epiccard-line epiccard-title" data-epic-line="title">
                No epic · {group.project}
              </span>
              <span className="epiccard-line epiccard-progress src" data-epic-line="progress">
                {group.count} open tickets
              </span>
              <span className="epiccard-line epiccard-attention src" data-epic-line="attention">
                {group.rollup.rows.length
                  ? `${group.rollup.rows.length} oversight items`
                  : 'Nothing for you'}
              </span>
            </Link>
            <span id={`no-epic-${group.project}-detail`} hidden>
              {detail}
            </span>
          </Fragment>
        );
      })}
    </section>
  );
}

export function EpicBoard({
  epics,
  busy = false,
}: {
  epics: readonly EpicCardData[];
  busy?: boolean;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <div className="board epic-board" data-layout="board" aria-busy={busy}>
      {columns.map((status) => {
        const cards = epics.filter((epic) => epic.status === status);
        const cap = 2;
        return (
          <section className="col" key={status} aria-label={STATUS_LABELS[status]}>
            <i className={`colrule sb-${status}`} data-colrule={status} aria-hidden="true" />
            <div className="colh">
              <h3 className="colname">{STATUS_LABELS[status]}</h3>
              <span>{cards.length}</span>
            </div>
            {(expanded[status] ? cards : cards.slice(0, cap)).map((epic) => (
              <EpicCard key={epic.id} epic={epic} />
            ))}
            {cards.length > cap && (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={!!expanded[status]}
                onClick={() =>
                  setExpanded((previous) => ({ ...previous, [status]: !previous[status] }))
                }
              >
                {expanded[status] ? 'Show fewer' : `Show all ${cards.length}`}
              </Button>
            )}
          </section>
        );
      })}
    </div>
  );
}
