import type { OverviewResponse } from '@docket/shared';
import { Link } from 'react-router';
import { Section } from '../../components/kit';
import { paths } from '../../lib/paths';
import { OwnerStepApproval } from './OwnerStepApproval';
import { epicHref, epicLabel, groupOwnerSteps } from './ownerEpicGroups';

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
      <div
        className="kit-scroll-region"
        role="region"
        aria-label="Upcoming owner steps"
        tabIndex={0}
      >
        {groupOwnerSteps(batch.rows).map((group) => (
          <section key={epicLabel(group.epic)} className="stack ov-step-epic-group">
            <h4>
              <Link to={epicHref(group.epic)}>{epicLabel(group.epic)}</Link>
            </h4>
            <ol>
              {group.rows.map((row) => (
                <li key={row.key}>
                  <Link to={paths.item(row.item_id)}>
                    {row.item_id} · {row.item_title}
                  </Link>
                  <div>{row.text}</div>
                  <div className="src">Waits for: {row.waits_on}</div>
                  <OwnerStepApproval row={row} />
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
      {batch.count > batch.rows.length && (
        <p className="src">
          Showing the first {batch.rows.length} of {batch.count} steps.
        </p>
      )}
    </Section>
  );
}
