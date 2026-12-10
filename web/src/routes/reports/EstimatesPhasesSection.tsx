import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { TREND_RULE, type EstimateTrendsResponse, type TrendMeasures } from '@docket/shared';
import { Card } from '../../components/kit';
import { paths } from '../../lib/paths';
import { gf538InScope, type Gf538Baseline } from './gf538Baseline';

type Aggregate = EstimateTrendsResponse['projects'][number];
type Measure = TrendMeasures['build'];
type Share = TrendMeasures['on_estimate'];
type Ticket = EstimateTrendsResponse['ticket_rows'][number];
const MAX_WINDOW_MS = TREND_RULE.max_window_weeks * 7 * 86_400_000;
const BASELINE_START = Date.parse(TREND_RULE.baseline_start);
const baselineDate = new Date(BASELINE_START);
baselineDate.setUTCDate(baselineDate.getUTCDate() - ((baselineDate.getUTCDay() + 6) % 7));
const BASELINE_WEEK = baselineDate.toISOString().slice(0, 10);

/** The trends route accepts at most 26 weeks and no future end. */
export function trendsWindow(startDay: string, endDay: string, now = Date.now()) {
  const start = Date.parse(`${startDay}T00:00:00.000Z`);
  const requestedEnd = Date.parse(`${endDay}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(requestedEnd) || requestedEnd <= start)
    return { query: null, note: null };
  const end = Math.min(requestedEnd, now);
  if (end <= start) return { query: null, note: 'The estimates window has not begun yet.' };
  const effectiveStart = Math.max(start, end - MAX_WINDOW_MS);
  const notes = [];
  if (effectiveStart !== start)
    notes.push(
      `Estimates are limited to the latest ${TREND_RULE.max_window_weeks} weeks of this window.`,
    );
  if (end !== requestedEnd) notes.push('Future time is excluded from estimates.');
  return {
    query: { start: new Date(effectiveStart).toISOString(), end: new Date(end).toISOString() },
    note: notes.join(' ') || null,
  };
}

const decimal = (n: number) => Number(n.toFixed(2)).toLocaleString();
const hours = (n: number) => `${decimal(n)} h`;
const money = (n: number) => `$${decimal(n)}`;
const percent = (n: number) => `${Math.round(n * 100)}%`;
const reasons = (items: { reason: string; count: number }[]) =>
  items.map((item) => `${item.count} excluded: ${item.reason}`).join('; ');

function Metric({
  measure,
  unit,
}: {
  measure: Measure;
  unit: 'hours' | 'money' | 'ratio' | 'count';
}) {
  const format =
    unit === 'hours'
      ? hours
      : unit === 'money'
        ? money
        : unit === 'ratio'
          ? (n: number) => `${decimal(n)}×`
          : decimal;
  const excluded = reasons(measure.excluded);
  if (measure.source === 'unavailable' || measure.p50 === null || measure.p90 === null) {
    return (
      <span>
        unknown ({measure.count} measured; {excluded || 'source unavailable'})
      </span>
    );
  }
  return (
    <span>
      {format(measure.p50)} / {format(measure.p90)}
      <small>
        {measure.source} · {measure.count} measured{excluded ? `; ${excluded}` : ''}
      </small>
    </span>
  );
}

function ShareMetric({ measure }: { measure: Share }) {
  const excluded = reasons(measure.excluded);
  if (measure.source === 'unavailable' || measure.share === null)
    return (
      <span>
        unknown ({measure.count} measured; {excluded || 'source unavailable'})
      </span>
    );
  return (
    <span>
      {percent(measure.share)}
      <small>
        {measure.source} · {measure.count} measured{excluded ? `; ${excluded}` : ''}
      </small>
    </span>
  );
}

function Scalar({
  value,
  source,
  reason,
  excluded,
  unit,
}: {
  value: number | null;
  source: 'available' | 'partial' | 'unavailable';
  reason?: string | null;
  excluded?: { reason: string; count: number }[];
  unit: 'hours' | 'money';
}) {
  const detail = [reason, reasons(excluded ?? [])].filter(Boolean).join('; ');
  if (value === null || source === 'unavailable')
    return <span>unknown ({detail || 'source unavailable'})</span>;
  return (
    <span>
      {unit === 'hours' ? hours(value) : money(value)}
      <small>
        {source}
        {detail ? ` · ${detail}` : ''}
      </small>
    </span>
  );
}

function phase(ticket: Ticket, name: 'build' | 'review' | 'land') {
  const estimated = ticket.estimate?.[name];
  const actual = ticket.actuals.phases[name];
  const left = estimated === undefined ? 'not estimated' : hours(estimated);
  if (actual.hours === null)
    return `${left} / ${actual.state === 'skipped' ? 'no queue' : 'unknown'} (${actual.reason || (actual.state === 'skipped' ? 'no merge queue' : 'source unavailable')})`;
  return `${left} / ${hours(actual.hours)}${actual.band ? ` (${actual.band === 'not_estimated' ? 'not estimated' : actual.band})` : ''}`;
}
const count = (value: number | null, reason: string | null) =>
  value === null ? `unknown (${reason || 'source unavailable'})` : decimal(value);

function TicketTable({ rows, label }: { rows: Ticket[]; label: string }) {
  return (
    <div className="estimates-scroll" tabIndex={0} role="region" aria-label={`${label} tickets`}>
      <table>
        <caption>
          Tickets behind {label} · {rows.length}
        </caption>
        <thead>
          <tr>
            <th scope="col">Ticket</th>
            <th scope="col">Build est / actual</th>
            <th scope="col">Review est / actual</th>
            <th scope="col">Land est / actual</th>
            <th scope="col">Rounds</th>
            <th scope="col">Dequeues</th>
            <th scope="col">Lines</th>
            <th scope="col">Cost</th>
            <th scope="col">Size</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((ticket) => (
            <tr key={ticket.id}>
              <th scope="row">
                <Link to={paths.item(ticket.id, 'activity')}>{ticket.id}</Link>
                <small>{ticket.title}</small>
              </th>
              <td>{phase(ticket, 'build')}</td>
              <td>{phase(ticket, 'review')}</td>
              <td>{phase(ticket, 'land')}</td>
              <td>
                {count(ticket.actuals.review_rounds.value, ticket.actuals.review_rounds.reason)}
              </td>
              <td>{count(ticket.actuals.dequeues.value, ticket.actuals.dequeues.reason)}</td>
              <td>
                {count(ticket.actuals.changed_lines.value, ticket.actuals.changed_lines.reason)}
              </td>
              <td>
                {ticket.actuals.cost.usd === null
                  ? `unknown (${ticket.actuals.cost.reason ?? 'unpriced'})`
                  : money(ticket.actuals.cost.usd)}
              </td>
              <td>
                {ticket.actuals.bigger_than_intended.flag
                  ? `Bigger than intended (${ticket.actuals.bigger_than_intended.reasons.join(', ')})`
                  : 'No size flag'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Expandable({
  id,
  label,
  rows,
  children,
  colSpan,
}: {
  id: string;
  label: string;
  rows: Ticket[];
  children: ReactNode;
  colSpan: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr>
        {children}
        <td>
          <button
            type="button"
            aria-label={`${open ? 'Hide' : 'Show'} tickets for ${label}`}
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide tickets' : 'Show tickets'}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={colSpan}>
            <div id={id}>
              <TicketTable rows={rows} label={label} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function AggregateCells({ row }: { row: Aggregate }) {
  return (
    <>
      <td>{row.tickets} tickets</td>
      <td>
        <Metric measure={row.measures.build} unit="hours" />
      </td>
      <td>
        <Metric measure={row.measures.review} unit="hours" />
      </td>
      <td>
        <Metric measure={row.measures.land} unit="hours" />
      </td>
      <td>
        <Metric measure={row.measures.review_rounds} unit="count" />
      </td>
      <td>
        <Metric measure={row.measures.dequeues} unit="count" />
      </td>
      <td>
        <Metric measure={row.measures.cost_per_ticket} unit="money" />
      </td>
      <td>
        <ShareMetric measure={row.measures.on_estimate} />
      </td>
      <td>
        <Metric measure={row.measures.actual_over_estimate} unit="ratio" />
      </td>
      <td>
        <ShareMetric measure={row.measures.bigger_than_intended} />
      </td>
      <td>
        {row.excluded_count} excluded
        {row.excluded.length > 0 && <small>{reasons(row.excluded)}</small>}
        <small>{row.source} source</small>
      </td>
    </>
  );
}

const aggregateHead = (
  <>
    <th scope="col">Tickets</th>
    <th scope="col">Build p50 / p90</th>
    <th scope="col">Review p50 / p90</th>
    <th scope="col">Land p50 / p90</th>
    <th scope="col">Rounds p50 / p90</th>
    <th scope="col">Dequeues p50 / p90</th>
    <th scope="col">Cost/ticket p50 / p90</th>
    <th scope="col">On estimate</th>
    <th scope="col">Actual / estimate p50 / p90</th>
    <th scope="col">Bigger than intended</th>
    <th scope="col">Excluded</th>
    <th scope="col">Details</th>
  </>
);

export function EstimatesPhasesSection({
  data,
  gf538 = { state: 'loading' },
}: {
  data: EstimateTrendsResponse;
  gf538?: Gf538Baseline;
}) {
  const ticketRows = (ids: string[]) =>
    data.ticket_rows.filter((ticket) => ids.includes(ticket.id));
  const gfBaseline = gf538InScope(data.project, data.start, data.end);
  return (
    <Card padded className="estimates-card">
      <h2>Estimates and phases</h2>
      <p className="src">
        Closed tickets in the selected UTC window. Each measure comes from the estimates route; p50
        / p90 use only measured tickets. Unknown and excluded counts name missing sources.
      </p>
      {data.weeks.length === 0 &&
        data.projects.every((project) => project.tickets === 0) &&
        data.epics.length === 0 &&
        !gfBaseline && <p>No closed tickets yet in this estimates window.</p>}
      <div className="estimates-scroll" tabIndex={0} role="region" aria-label="Estimates by week">
        <table>
          <caption>By week · UTC</caption>
          <thead>
            <tr>
              <th scope="col">Week</th>
              {aggregateHead}
            </tr>
          </thead>
          <tbody>
            {data.weeks.map((week) => {
              const label = new Date(`${week.week.slice(0, 10)}T00:00:00Z`).toLocaleDateString(
                undefined,
                { month: 'short', day: 'numeric', timeZone: 'UTC' },
              );
              const baseline = week.week.startsWith(BASELINE_WEEK);
              return (
                <Expandable
                  key={week.week}
                  id={`est-week-${week.week.slice(0, 10)}`}
                  label={label}
                  rows={ticketRows(week.ticket_ids)}
                  colSpan={13}
                >
                  <th scope="row">
                    {label}
                    {baseline && <small>baseline 12-09/10</small>}
                  </th>
                  <AggregateCells row={week} />
                </Expandable>
              );
            })}
          </tbody>
        </table>
      </div>
      <div
        className="estimates-scroll"
        tabIndex={0}
        role="region"
        aria-label="Estimates by project"
      >
        <table>
          <caption>By project</caption>
          <thead>
            <tr>
              <th scope="col">Project</th>
              {aggregateHead}
            </tr>
          </thead>
          <tbody>
            {data.projects.map((project) => (
              <Expandable
                key={project.project}
                id={`est-project-${project.project}`}
                label={project.project}
                rows={ticketRows(project.ticket_ids)}
                colSpan={13}
              >
                <th scope="row">{project.project}</th>
                <AggregateCells row={project} />
              </Expandable>
            ))}
          </tbody>
        </table>
      </div>
      <div className="estimates-scroll" tabIndex={0} role="region" aria-label="Estimates by epic">
        <table>
          <caption>By epic</caption>
          <thead>
            <tr>
              <th scope="col">Epic</th>
              <th scope="col">Build hours</th>
              <th scope="col">Tickets</th>
              <th scope="col">Estimate total</th>
              <th scope="col">Actual total</th>
              <th scope="col">Cost</th>
              <th scope="col">On estimate</th>
              <th scope="col">Excluded</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {gfBaseline && (
              <Expandable
                id="est-epic-gf538-baseline"
                label="GF-538 baseline"
                rows={data.ticket_rows.filter((ticket) => ticket.epic_id === 'GF-538')}
                colSpan={9}
              >
                <th scope="row">
                  <Link to={paths.item('GF-538', 'activity')}>GF-538</Link>
                  <small>postmortem baseline · 2026-12-09/10</small>
                  {gf538.state === 'available' && (
                    <small>
                      {gf538.measures.review_findings.exact_head_reviews} exact-head reviews +{' '}
                      {gf538.measures.review_findings.delta_reviews} delta; findings:{' '}
                      {gf538.measures.review_findings.high} High,{' '}
                      {gf538.measures.review_findings.medium} Medium,{' '}
                      {gf538.measures.review_findings.low} Low
                    </small>
                  )}
                  {gf538.state === 'available' && (
                    <small>postmortem-draft.md v{gf538.version_no}</small>
                  )}
                </th>
                <td>
                  {gf538.state === 'available' ? (
                    <>
                      {hours(gf538.measures.build_elapsed_hours)}
                      <small>
                        {hours(gf538.measures.build_excluding_outage_hours)} excluding Orca outage (
                        {hours(gf538.measures.outage_hours)})
                      </small>
                    </>
                  ) : (
                    `unknown (${gf538.state === 'loading' ? 'loading postmortem' : gf538.reason})`
                  )}
                </td>
                <td>
                  {gf538.state === 'available' ? (
                    <>
                      {gf538.measures.planned_tickets} planned + {gf538.measures.midflight_tickets}{' '}
                      mid-flight ({percent(gf538.measures.midflight_share)})
                      <small>{gf538.measures.total_tickets} build tickets</small>
                    </>
                  ) : (
                    `unknown (${gf538.state === 'loading' ? 'loading postmortem' : gf538.reason})`
                  )}
                </td>
                <td>not estimated</td>
                <td>unknown (postmortem did not record a comparable total)</td>
                <td>
                  {gf538.state === 'available' ? (
                    <>
                      about ${gf538.measures.cost_lower_usd}–${gf538.measures.cost_upper_usd}
                      <small>partial: {gf538.measures.cost_reason}</small>
                      <small>usage share unknown: {gf538.measures.usage_share_reason}</small>
                    </>
                  ) : (
                    `unknown (${gf538.state === 'loading' ? 'loading postmortem' : gf538.reason})`
                  )}
                </td>
                <td>not estimated</td>
                <td>unknown (historical postmortem)</td>
              </Expandable>
            )}
            {data.epics.map((epic) => (
              <Expandable
                key={epic.epic_id}
                id={`est-epic-${epic.epic_id}`}
                label={epic.epic_id}
                rows={ticketRows(epic.ticket_ids)}
                colSpan={9}
              >
                <th scope="row">
                  <Link to={paths.item(epic.epic_id, 'activity')}>{epic.epic_id}</Link>{' '}
                  {epic.epic_title}
                </th>
                <td>
                  <Scalar
                    value={epic.build_hours}
                    source={epic.build_source}
                    reason={epic.build_reason}
                    unit="hours"
                  />
                </td>
                <td>
                  {epic.planned_tickets} planned + {epic.midflight_tickets} mid-flight (
                  {epic.join_source === 'unavailable' ||
                  epic.planned_tickets + epic.midflight_tickets === 0
                    ? `unknown; ${epic.unknown_join_count} unknown joins`
                    : percent(
                        epic.midflight_tickets / (epic.planned_tickets + epic.midflight_tickets),
                      )}
                  )
                  <small>
                    {epic.join_source} join · {epic.unknown_join_count} unknown
                  </small>
                </td>
                <td>
                  <Scalar
                    value={epic.estimate_total_hours}
                    source={epic.estimate_source}
                    excluded={epic.estimate_excluded}
                    unit="hours"
                  />
                </td>
                <td>
                  <Scalar
                    value={epic.actual_total_hours}
                    source={epic.actual_source}
                    excluded={epic.actual_excluded}
                    unit="hours"
                  />
                </td>
                <td>
                  <Scalar
                    value={epic.cost_usd}
                    source={epic.cost_source}
                    excluded={epic.cost_excluded}
                    unit="money"
                  />
                </td>
                <td>
                  <ShareMetric measure={epic.measures.on_estimate} />
                </td>
                <td>
                  {epic.excluded_count} excluded
                  {epic.excluded.length > 0 && <small>{reasons(epic.excluded)}</small>}
                  <small>{epic.source} source</small>
                </td>
              </Expandable>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
