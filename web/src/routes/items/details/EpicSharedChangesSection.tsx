import { Link } from 'react-router';
import type { ItemDetailResponse } from '@docket/shared';
import { Card } from '../../../components/kit';
import { paths } from '../../../lib/paths';

/** One epic's declared ticket parts, including declarations still in Planning. */
export function EpicSharedChangesSection({ data }: { data: ItemDetailResponse }) {
  const rollup = data.epic_shared_changes;
  if (!rollup) return null;
  return (
    <Card padded data-section="epic-shared-changes">
      <h3>Shared changes</h3>
      {rollup.parts.length > 0 ? (
        <ul>
          {rollup.parts.map((part) => (
            <li className="md" key={part.part}>
              <span className="mono">{part.part}</span> ·{' '}
              {part.tickets.map((id, index) => (
                <span key={id}>
                  {index > 0 ? ', ' : ''}
                  <Link to={paths.item(id)}>{id}</Link>
                </span>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        <p className="src">No ticket parts declared.</p>
      )}
      <p className="src">
        Undeclared tickets: {rollup.undeclared.count}
        {rollup.undeclared.tickets.length > 0 && (
          <>
            {' · '}
            {rollup.undeclared.tickets.map((id, index) => (
              <span key={id}>
                {index > 0 ? ', ' : ''}
                <Link to={paths.item(id)}>{id}</Link>
              </span>
            ))}
          </>
        )}
      </p>
    </Card>
  );
}
