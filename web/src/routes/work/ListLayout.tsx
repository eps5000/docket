import { useNavigate } from 'react-router';
import { type EpicCard, type EpicRollup, type WorkItem, type WorkResponse } from '@docket/shared';
import {
  BlockedChip,
  WaitChip,
  Priority,
  ReviewChip,
  RunLine,
  SharedFlags,
  RolloutMark,
  StatusChip,
  QuietLeadClock,
  TypeBadge,
  leadName,
  leadReason,
} from '../../components/kit';
import { ActivityDetails, GithubCiLinks, WorkActivity } from '../../components/kit/WorkActivity';
import { formatAge, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { useRenderLimit } from '../../lib/progressive';
import { Link } from 'react-router';
import { WorkflowLine } from '../../components/kit/WorkflowLine';

function attentionText(rollup: EpicRollup | undefined, epicWaits = 0): string {
  const counts = rollup?.counts;
  const rows = rollup?.rows ?? [];
  const forYou =
    (counts?.question ?? 0) +
    (counts?.packet ?? 0) +
    (counts?.known_gap ?? 0) +
    rows.filter((row) => row.kind === 'owner_step' && row.when === 'now').length;
  const problems = (counts?.problem ?? 0) + (counts?.partial_exit ?? 0);
  const waits =
    (counts?.outside_blocker ?? 0) +
    rows.filter((row) => row.kind === 'owner_step' && row.when === 'coming').length;
  const parts = [
    forYou && `${forYou} for you`,
    problems && `${problems} ${problems === 1 ? 'problem' : 'problems'}`,
    waits && `${waits} ${waits === 1 ? 'wait' : 'waits'}`,
    epicWaits && `Waits on ${epicWaits} ${epicWaits === 1 ? 'epic' : 'epics'}`,
    rollup?.stalled && 'Stalled',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing';
}

/** The owner-facing Work list is an epic table; ticket detail remains on epic pages. */
export function EpicListLayout({
  epics,
  noEpic = [],
}: {
  epics: readonly EpicCard[];
  noEpic?: WorkResponse['no_epic'];
}) {
  return (
    <div className="card" style={{ overflow: 'auto' }} data-layout="list">
      <table aria-label="Epics">
        <thead>
          <tr>
            <th scope="col">Epic</th>
            <th scope="col">Status</th>
            <th scope="col">Tickets</th>
            <th scope="col">Needs attention</th>
            <th scope="col">Waits on</th>
            <th scope="col">Producer</th>
          </tr>
        </thead>
        <tbody>
          {epics.length + noEpic.length === 0 ? (
            <tr>
              <td colSpan={6} data-empty="">
                No epics yet.
              </td>
            </tr>
          ) : (
            <>
              {noEpic.map((group) => (
                <tr key={group.project} data-row={`no-epic:${group.project}`}>
                  <th scope="row">
                    <Link to={paths.noEpic(group.project)}>No epic · {group.project}</Link>
                  </th>
                  <td>Always open</td>
                  <td>{group.count} open</td>
                  <td>{attentionText(group.rollup)}</td>
                  <td>None</td>
                  <td>Each ticket has its own lead</td>
                </tr>
              ))}
              {epics.map((epic) => (
                <tr key={epic.id} data-row={epic.id}>
                  <th scope="row">
                    <Link to={`${paths.item(epic.id)}?tab=map`}>
                      <span className="mono">{epic.id}</span> · {epic.title}
                    </Link>
                  </th>
                  <td>
                    <StatusChip status={epic.status} />
                  </td>
                  <td>
                    {epic.children.done}/{epic.children.total}
                  </td>
                  <td>{attentionText(epic.rollup, epic.waits_on?.length)}</td>
                  <td>
                    {epic.waits_on?.map((wait) => wait.epic ?? 'No epic').join(', ') || 'None'}
                  </td>
                  <td>{epic.lead ? leadName(epic.lead) : 'No producer yet'}</td>
                </tr>
              ))}
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * List (UI_SPEC §6.2.2): ID, Type (decision 67: icon and name, inferred and rollout in
 * words), Title, Status (+ Queued or Blocked), Priority, Lead · run, Human review, Last
 * activity. The whole row is clickable. Empty: "No items match."
 */
export function ListLayout({
  items,
  remaining = 0,
}: {
  items: readonly WorkItem[];
  remaining?: number;
}) {
  const navigate = useNavigate();
  // Thousands of rows render progressively: the first screenful at once (lib/progressive.ts).
  const limit = useRenderLimit(items.length);
  return (
    // position: relative makes the card the containing block of the screen-reader-only text
    // (position: absolute) in its cells, so its scroll box clips that too; otherwise a wide
    // table (long blocker chips) pushed it past the page's right edge at 1024 px (B35).
    <>
      {remaining > 0 && (
        <p className="src" role="status">
          Loading {remaining} more rows…
        </p>
      )}
      <div
        className="card"
        style={{ overflow: 'auto', position: 'relative' }}
        data-layout="list"
        aria-busy={remaining > 0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Type</th>
              <th scope="col">Title</th>
              <th scope="col">Status</th>
              <th scope="col">Priority</th>
              <th scope="col">Lead · run</th>
              <th scope="col">Human review</th>
              <th scope="col">Last activity</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={8} className="muted" data-empty="">
                  No items match.
                </td>
              </tr>
            ) : (
              items.slice(0, limit).map((i) => (
                <tr key={i.id} className="clickrow" onClick={() => navigate(paths.item(i.id))}>
                  <td>
                    <Link
                      to={paths.item(i.id)}
                      className="mono"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {i.id}
                    </Link>
                  </td>
                  <td data-col="type">
                    <div className="row wrap" style={{ gap: 4 }}>
                      <TypeBadge
                        type={i.type}
                        inferred={i.type_inferred === true}
                        original={i.type_original}
                      />
                      {i.rollout && <RolloutMark />}
                    </div>
                  </td>
                  <td>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <span className="ltitle">{i.title}</span>
                    </div>
                    {i.epic_title && <div className="ptag">◆ {i.epic_title}</div>}
                    <WorkflowLine state={i.workflow_state} assigned={!!i.lead} />
                  </td>
                  <td>
                    <div className="row wrap">
                      <StatusChip status={i.status} />
                      <QuietLeadClock quiet={i.activity?.quiet_lead} />
                      {i.wait ? (
                        <WaitChip wait={i.wait} />
                      ) : (
                        <BlockedChip blockers={i.blocked_by} />
                      )}
                      <SharedFlags flags={i.shared_flags} />
                    </div>
                  </td>
                  <td>
                    <Priority p={i.priority} />
                  </td>
                  <td>
                    {i.activity !== undefined ? (
                      <>
                        <WorkActivity activity={i.activity} github={i.github} />
                        {i.activity && (
                          <div onClick={(event) => event.stopPropagation()}>
                            <ActivityDetails activity={i.activity} subject={i.id} inline />
                          </div>
                        )}
                      </>
                    ) : i.lead ? (
                      <RunLine
                        state={i.lead.run_state}
                        reason={leadReason(i.lead_parked)}
                        agent={leadName(i.lead)}
                      />
                    ) : null}
                    {i.github && (
                      <div onClick={(event) => event.stopPropagation()}>
                        <GithubCiLinks github={i.github} />
                      </div>
                    )}
                  </td>
                  <td>
                    <ReviewChip item={i} />
                  </td>
                  <td className="muted" title={isoTitle(i.last_activity_at)}>
                    {formatAge(i.last_activity_at)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
