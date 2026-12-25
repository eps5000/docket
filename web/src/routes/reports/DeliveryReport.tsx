import { NOTICE_PAGE as pageWords } from '@docket/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { DeliveryResponse } from '@docket/shared';
import { Button, Card } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useBootstrap } from '../../app/useBootstrap';
import { fetchEstimateTrends, queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { TokenKinds } from '../usage/UsageParts';
import { formatTokens, allTokens } from '../usage/usageText';
import { EfficiencySection } from './EfficiencySection';
import { EstimatesPhasesSection, trendsWindow } from './EstimatesPhasesSection';
import { fetchGf538Postmortem, gf538InScope } from './gf538Baseline';
import './delivery-report.css';

const utcDay = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const duration = (ms: number | null) =>
  ms === null ? '—' : `${Math.round(ms / 60_000).toLocaleString()} min`;
const timestamp = (s: string | null) =>
  s
    ? new Date(s).toLocaleString(undefined, { timeZone: 'UTC', timeZoneName: 'short' })
    : 'No observation';
function Source({ source, now }: { source: DeliveryResponse['tickets']['source']; now?: string }) {
  const age =
    source.as_of && now
      ? Math.max(0, Math.floor((Date.parse(now) - Date.parse(source.as_of)) / 60_000))
      : null;
  return (
    <p className="src" data-source-state={source.state}>
      {source.state === 'available'
        ? 'Source available'
        : source.state === 'partial'
          ? 'Partial source'
          : 'Source unavailable'}{' '}
      · {source.as_of ? `last evidence ${timestamp(source.as_of)}` : 'no source time'}
      {age !== null ? ` · ${age} min old` : ''}
      {source.reason ? ` · ${source.reason}` : ''}
    </p>
  );
}

/** One project and one UTC half-open window; each section states its own source coverage. */
export function DeliveryReport() {
  const boot = useBootstrap();
  const [params, setParams] = useSearchParams();
  const projects = boot.data?.projects ?? [];
  const picked = params.get('project');
  const initialProject =
    picked && projects.some((p) => p.key === picked)
      ? picked
      : (projects.find((p) => p.key === 'GF')?.key ?? projects[0]?.key ?? '');
  const initialStart = params.get('start') ?? utcDay(-7);
  const initialEnd = params.get('end') ?? utcDay(0);
  const [selection, setSelection] = useState({
    project: initialProject,
    start: initialStart,
    end: initialEnd,
  });
  const [reportNow, setReportNow] = useState(() => Date.now());
  const project = picked && projects.some((p) => p.key === picked) ? picked : initialProject;
  const startDay = params.get('start') ?? initialStart;
  const endDay = params.get('end') ?? initialEnd;
  const valid =
    !!project &&
    /^\d{4}-\d{2}-\d{2}$/.test(startDay) &&
    /^\d{4}-\d{2}-\d{2}$/.test(endDay) &&
    endDay > startDay;
  const query = { project, start: `${startDay}T00:00:00.000Z`, end: `${endDay}T00:00:00.000Z` };
  const report = useQuery({
    queryKey: queryKeys.delivery(query),
    queryFn: () => apiClient['delivery.get']({ query }),
    enabled: valid,
  });
  const estimateWindow = valid
    ? trendsWindow(startDay, endDay, reportNow)
    : { query: null, note: null };
  const estimateQuery = estimateWindow.query ? { project, ...estimateWindow.query } : null;
  const estimates = useQuery({
    queryKey: queryKeys.estimateTrends(estimateQuery ?? query),
    queryFn: () => fetchEstimateTrends(estimateQuery!),
    enabled: valid && estimateQuery !== null,
  });
  const gf538 = useQuery({
    queryKey: ['gf538-postmortem'],
    queryFn: () => fetchGf538Postmortem(),
    enabled:
      valid &&
      estimateQuery !== null &&
      gf538InScope(project, estimateQuery?.start ?? '', estimateQuery?.end ?? ''),
  });
  const data = report.data;
  return (
    <main className="delivery-report" data-delivery-report>
      <p className="src">
        <Link to={paths.overview()}>← Overview</Link> ·{' '}
        <Link to={paths.notices()}>{pageWords.title}</Link>
      </p>
      <h1>Delivery report</h1>
      <form
        className="delivery-controls"
        onSubmit={(e) => {
          e.preventDefault();
          setReportNow(Date.now());
          setParams({ ...selection, project: selection.project || initialProject });
        }}
      >
        <label>
          Project
          <select
            value={selection.project || initialProject}
            onChange={(e) => setSelection({ ...selection, project: e.target.value })}
          >
            {projects.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          From, UTC
          <input
            type="date"
            value={selection.start}
            onChange={(e) => setSelection({ ...selection, start: e.target.value })}
            required
          />
        </label>
        <label>
          Before, UTC
          <input
            type="date"
            value={selection.end}
            onChange={(e) => setSelection({ ...selection, end: e.target.value })}
            required
          />
        </label>
        <Button
          type="submit"
          variant="primary"
          disabled={!(selection.project || initialProject) || selection.end <= selection.start}
        >
          Show report
        </Button>
      </form>
      <p className="src">
        Window [from, before) in UTC. Completed durations use the end event; open attempts are right
        censored. Times below never overlap.
      </p>
      {!valid && <p role="alert">Choose a project and a valid UTC window.</p>}
      {valid && report.isPending && <p role="status">Loading report…</p>}
      {valid && report.isError && (
        <p role="alert">The report could not load. {report.error.message}</p>
      )}
      {data && (
        <>
          {Date.parse(data.effective_end) !== Date.parse(data.end) && (
            <p className="src">
              Future time is excluded; measured through {timestamp(data.effective_end)}.
            </p>
          )}
          {estimates.data?.efficiency?.map((row) => (
            <EfficiencySection
              key={row.project}
              data={row}
              name={projects.find((p) => p.key === row.project)?.name ?? row.project}
            />
          ))}
          <Card padded>
            <h2>Tickets · Ready to Done</h2>
            <Source source={data.tickets.source} />
            <div className="delivery-stats">
              <div>
                <strong>{data.tickets.completed.count}</strong>
                <span>completed attempts</span>
              </div>
              <div>
                <strong>{duration(data.tickets.completed.p50_ms)}</strong>
                <span>p50 · {data.tickets.completed.count} attempts</span>
              </div>
              <div>
                <strong>{duration(data.tickets.completed.p90_ms)}</strong>
                <span>p90 · {data.tickets.completed.count} attempts</span>
              </div>
              <div>
                <strong>{data.tickets.open_count}</strong>
                <span>open, excluded from percentiles</span>
              </div>
              <div>
                <strong>{data.tickets.canceled_count}</strong>
                <span>canceled, excluded from percentiles</span>
              </div>
              <div>
                <strong>{data.tickets.missing_start_count}</strong>
                <span>Done without Ready event</span>
              </div>
            </div>
            {data.tickets.canceled.length > 0 && (
              <ul>
                {data.tickets.canceled.map((a) => (
                  <li key={`${a.item_id}-${a.ready_seq}`}>
                    <Link to={paths.item(a.item_id, 'activity')}>{a.item_id}</Link> canceled: Ready
                    #{a.ready_seq} at {timestamp(a.ready_at)}; canceled #{a.canceled_seq} at{' '}
                    {timestamp(a.canceled_at)}.
                  </li>
                ))}
              </ul>
            )}
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Ticket attempts">
              <table>
                <caption>Ticket attempts and source events</caption>
                <thead>
                  <tr>
                    <th scope="col">Ticket</th>
                    <th scope="col">Ready event</th>
                    <th scope="col">Done event</th>
                    <th scope="col">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {data.tickets.attempts.map((a) => (
                    <tr key={`${a.item_id}-${a.ready_seq}`}>
                      <th scope="row">
                        <Link to={paths.item(a.item_id, 'activity')}>{a.item_id}</Link> · {a.title}
                      </th>
                      <td>
                        {timestamp(a.ready_at)} · #{a.ready_seq}
                      </td>
                      <td>
                        {a.done_at ? `${timestamp(a.done_at)} · #${a.done_seq}` : 'Open / censored'}
                      </td>
                      <td>
                        {duration(a.duration_ms)}
                        {a.clock_skew ? ' · clock skew' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          {estimateWindow.note && <p className="src">{estimateWindow.note}</p>}
          {estimateQuery && estimates.isPending && (
            <p role="status">Loading estimates and phases…</p>
          )}
          {estimateQuery && estimates.isError && (
            <p role="alert">Estimates and phases could not load. {estimates.error.message}</p>
          )}
          {estimates.data && (
            <EstimatesPhasesSection
              data={estimates.data}
              gf538={gf538.data ?? { state: 'loading' }}
            />
          )}
          <Card padded>
            <h2>Activity · attempt time in window</h2>
            <Source source={data.activity.source} />
            <p>
              {duration(data.activity.observed_ms)} observed active +{' '}
              {duration(data.activity.declared_wait_ms)} declared wait +{' '}
              {duration(data.activity.unknown_ms)} unknown = {duration(data.activity.eligible_ms)}{' '}
              eligible. {data.activity.attempts_without_events} attempts have no activity events.
            </p>
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Activity intervals">
              <table>
                <caption>Disjoint activity intervals and source events</caption>
                <thead>
                  <tr>
                    <th scope="col">Ticket and interval</th>
                    <th scope="col">Observed</th>
                    <th scope="col">Wait</th>
                    <th scope="col">Unknown</th>
                    <th scope="col">Evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {data.activity.intervals.map((a, i) => (
                    <tr key={`${a.item_id}-${a.from}-${i}`}>
                      <th scope="row">
                        <Link to={paths.item(a.item_id, 'activity')}>{a.item_id}</Link>
                        <small>
                          {timestamp(a.from)} to {timestamp(a.to)}
                        </small>
                      </th>
                      <td>{duration(a.observed_ms)}</td>
                      <td>{duration(a.declared_wait_ms)}</td>
                      <td>{duration(a.unknown_ms)}</td>
                      <td>
                        {a.evidence_seq.length
                          ? a.evidence_seq.map((n) => `#${n}`).join(', ')
                          : 'No activity event'}
                        {a.conflict_ms
                          ? ` · ${duration(a.conflict_ms)} overlap resolved by observation`
                          : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card padded>
            <h2>Token use</h2>
            <Source source={data.usage.source} />
            <p className="src">
              Collector backlog:{' '}
              {data.usage.backlog_files === null
                ? 'unknown'
                : `${data.usage.backlog_files} file checks estimated`}
              . Linked project sample:{' '}
              {data.usage.source.state === 'unavailable'
                ? 'unavailable'
                : `${data.usage.linked_sample_count} turns`}
              .
            </p>
            {data.usage.tokens ? (
              <TokenKinds tokens={data.usage.tokens} />
            ) : (
              <p>Token totals unavailable.</p>
            )}
            {data.usage.collector === 'complete' && data.usage.turns === 0 && (
              <p>No turns in this window after a complete scan.</p>
            )}
            {data.usage.turns > 0 && (
              <>
                <p>
                  {data.usage.turns} collected turns in window
                  {data.usage.collector === 'complete'
                    ? '. '
                    : ' (stored sample only; window coverage unavailable). '}
                  Linked {data.usage.linked.turns}/{data.usage.turns}; overhead{' '}
                  {data.usage.overhead.turns}/{data.usage.turns}; unlinked{' '}
                  {data.usage.unlinked.turns}/{data.usage.turns}. {data.usage.linked_sample_count}{' '}
                  linked sample turns.
                </p>
                <ul>
                  <li>Linked: {formatTokens(allTokens(data.usage.linked.tokens))} tokens</li>
                  <li>Overhead: {formatTokens(allTokens(data.usage.overhead.tokens))} tokens</li>
                  <li>Unlinked: {formatTokens(allTokens(data.usage.unlinked.tokens))} tokens</li>
                </ul>
                <div className="tablewrap" tabIndex={0} role="region" aria-label="Usage records">
                  <table>
                    <caption>
                      Usage source records
                      {data.usage.records_truncated
                        ? ` · first 100 of ${data.usage.record_count}`
                        : ''}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Attribution</th>
                        <th scope="col">Record</th>
                        <th scope="col">Tokens</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.usage.records.map((r) => (
                        <tr key={r.key}>
                          <td>{timestamp(r.at)}</td>
                          <th scope="row">
                            {r.item_id ? (
                              <Link to={paths.item(r.item_id, 'activity')}>{r.item_id}</Link>
                            ) : (
                              r.link
                            )}
                          </th>
                          <td className="mono">{r.key}</td>
                          <td>{formatTokens(allTokens(r.tokens))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Card>
          <Card padded>
            <h2>Pull requests</h2>
            <Source source={data.pr.source} now={data.generated_at} />
            <p className="src">
              Merged in the window form the duration cohort. PRs still open at the window end are
              right censored; closed unmerged PRs last updated in the window are separate. A PR
              linked to several tickets counts once.
            </p>
            <div className="delivery-stats">
              <div>
                <strong>{data.pr.merged.count}</strong>
                <span>merged PR duration sample</span>
              </div>
              <div>
                <strong>{duration(data.pr.merged.p50_ms)}</strong>
                <span>p50 · {data.pr.merged.count} merged PRs</span>
              </div>
              <div>
                <strong>{duration(data.pr.merged.p90_ms)}</strong>
                <span>p90 · {data.pr.merged.count} merged PRs</span>
              </div>
              <div>
                <strong>{data.pr.open_count}</strong>
                <span>open / censored</span>
              </div>
              <div>
                <strong>{data.pr.closed_unmerged_count}</strong>
                <span>closed unmerged</span>
              </div>
              <div>
                <strong>{data.pr.missing_head_count}</strong>
                <span>missing exact head SHA</span>
              </div>
            </div>
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Linked pull requests">
              <table>
                <caption>
                  Linked PRs and exact source identities
                  {data.pr.records_truncated ? ` · first 100 of ${data.pr.record_count}` : ''}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">PR / head</th>
                    <th scope="col">Tickets</th>
                    <th scope="col">Opened</th>
                    <th scope="col">Merged / state</th>
                    <th scope="col">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {data.pr.records.map((r) => (
                    <tr key={`${r.repo}#${r.number}`}>
                      <th scope="row">
                        <a href={`https://github.com/${r.repo}/pull/${r.number}`}>
                          {r.repo} #{r.number}
                        </a>
                        <small>
                          {r.head_sha ? (
                            <a href={`https://github.com/${r.repo}/tree/${r.head_sha}`}>
                              head {r.head_sha.slice(0, 12)}
                            </a>
                          ) : (
                            'Head unknown'
                          )}
                        </small>
                      </th>
                      <td>
                        {r.ticket_ids.map((id, i) => (
                          <span key={id}>
                            {i ? ', ' : ''}
                            <Link to={paths.item(id, 'activity')}>{id}</Link>
                          </span>
                        ))}
                      </td>
                      <td>{timestamp(r.opened_at)}</td>
                      <td>
                        {r.censored
                          ? r.state === 'merged'
                            ? `Merged later ${timestamp(r.merged_at)} / censored`
                            : 'Open / censored'
                          : r.merged_at
                            ? timestamp(r.merged_at)
                            : 'Closed unmerged'}
                      </td>
                      <td>
                        {duration(r.duration_ms)}
                        {r.clock_skew ? ' · clock skew' : ''}
                        {r.missing ? ` · ${r.missing}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card padded>
            <h2>CI runs</h2>
            <Source source={data.ci.source} now={data.generated_at} />
            <p className="src">
              Exact workflow run and attempt only. Terminal attempts ending in the window enter each
              available duration cohort; pending attempts are censored. Queue is creation to first
              non-skipped job start, execution is first start to last completed job end, and wall is
              creation to last end.
            </p>
            <div className="delivery-stats">
              {(['queue', 'execution', 'wall'] as const).map((metric) => (
                <div key={metric}>
                  <strong>{duration(data.ci[metric].p50_ms)}</strong>
                  <span>
                    {metric} p50 · {data.ci[metric].count} attempts
                  </span>
                  <small>
                    p90 {duration(data.ci[metric].p90_ms)} · N={data.ci[metric].count}
                  </small>
                </div>
              ))}
              <div>
                <strong>
                  {data.ci.failures.failed}/{data.ci.failures.total}
                </strong>
                <span>failed / terminal success-or-failure attempts</span>
              </div>
              <div>
                <strong>
                  {data.ci.retry_count}/{data.ci.total_attempts}
                </strong>
                <span>retry attempts / all exact attempts</span>
              </div>
            </div>
            <p>
              {data.ci.total_attempts} exact attempts; {data.ci.pending_count} pending / censored;{' '}
              {data.ci.superseded_count} prior outcomes unknown after retry;{' '}
              {data.ci.incomplete_job_count} incomplete terminal job sets;{' '}
              {data.ci.skipped_canceled_count} skipped or canceled; {data.ci.missing_source_count}{' '}
              missing, stale or ambiguous CI source gaps; {data.ci.clock_skew_count} with clock
              skew.
            </p>
            {data.ci.missing_sources.length > 0 && (
              <ul>
                {data.ci.missing_sources.map((r, index) => (
                  <li key={`${r.repo}#${r.number}:${index}`}>
                    <a href={`https://github.com/${r.repo}/pull/${r.number}`}>
                      {r.repo} #{r.number}
                    </a>
                    : {r.reason} · {r.ticket_ids.join(', ')}
                  </li>
                ))}
              </ul>
            )}
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Exact CI attempts">
              <table>
                <caption>
                  Exact CI attempts and source timing
                  {data.ci.records_truncated ? ` · first 100 of ${data.ci.record_count}` : ''}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Run / attempt</th>
                    <th scope="col">Tickets</th>
                    <th scope="col">Observation</th>
                    <th scope="col">Outcome / end</th>
                    <th scope="col">Queue</th>
                    <th scope="col">Execution</th>
                    <th scope="col">Wall</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ci.records.map((r) => (
                    <tr key={`${r.repo}/${r.run_id}/${r.attempt}/${r.phase}`}>
                      <th scope="row">
                        <a
                          href={`https://github.com/${r.repo}/actions/runs/${r.run_id}/attempts/${r.attempt}`}
                        >
                          {r.repo} run {r.run_id} / {r.attempt}
                        </a>
                        <small>
                          {r.phase} ·{' '}
                          <a href={`https://github.com/${r.repo}/tree/${r.head_sha}`}>
                            head {r.head_sha.slice(0, 12)}
                          </a>{' '}
                          ·{' '}
                          <a href={`https://github.com/${r.repo}/pull/${r.number}`}>
                            PR #{r.number}
                          </a>
                        </small>
                      </th>
                      <td>
                        {r.ticket_ids.map((id, i) => (
                          <span key={id}>
                            {i ? ', ' : ''}
                            <Link to={paths.item(id, 'activity')}>{id}</Link>
                          </span>
                        ))}
                      </td>
                      <td>
                        Run {timestamp(r.observed_at)}
                        <small>Jobs {timestamp(r.jobs_observed_at)}</small>
                      </td>
                      <td>
                        {r.outcome} ·{' '}
                        {r.outcome === 'pending'
                          ? 'Not finished'
                          : r.outcome === 'superseded'
                            ? `Prior outcome unknown after retry ${timestamp(r.superseded_at)}`
                            : timestamp(r.terminal_at)}
                        {r.missing ? <small>{r.missing}</small> : null}
                        {r.clock_skew ? <small>Clock skew</small> : null}
                      </td>
                      <td>{duration(r.queue_ms)}</td>
                      <td>{duration(r.execution_ms)}</td>
                      <td>{duration(r.wall_ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </main>
  );
}
