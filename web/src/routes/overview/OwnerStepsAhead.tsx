import type { OverviewResponse } from '@docket/shared';
import { Link } from 'react-router';
import { Section } from '../../components/kit';
import { paths } from '../../lib/paths';

type Batch = OverviewResponse['owner_steps_ahead'];

export function OwnerStepsAhead({ batch }: { batch: Batch | undefined }) {
  if (!batch?.count) return null;
  const where =
    batch.queued && batch.in_progress
      ? 'queued and in-progress work'
      : batch.queued
        ? 'queued work'
        : 'in-progress work';
  const summary = `${batch.count} owner ${batch.count === 1 ? 'step' : 'steps'} in ${where}`;
  return (
    <Section
      sectionKey="owner-steps-ahead"
      title="Coming up for you"
      summary={summary}
      defaultCollapsed
    >
      <ol>
        {batch.rows.map((row) => (
          <li key={`${row.item_id}:${row.kind}:${row.target}:${row.source}`}>
            <Link to={paths.item(row.item_id)}>
              {row.item_id} · {row.item_title}
            </Link>
            <div>{row.text}</div>
            <div className="src">Waits for: {row.waits_on}</div>
          </li>
        ))}
      </ol>
      {batch.count > batch.rows.length && (
        <p className="src">
          Showing the first {batch.rows.length} of {batch.count} steps.
        </p>
      )}
    </Section>
  );
}
