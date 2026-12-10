import { useQuery } from '@tanstack/react-query';
import type { EstimateTrendsResponse } from '@docket/shared';
import { Link } from 'react-router';
import { Button, Card, CardHeader, Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { fetchEstimateTrends, queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';

type Verdict = EstimateTrendsResponse['verdicts'][number];
type MeasureKey = keyof Verdict['measures'];
type Measure = Verdict['measures'][MeasureKey];

const MEASURES: {
  key: MeasureKey;
  name: string;
  unit: 'hours' | 'rounds' | 'dollars' | 'share';
}[] = [
  { key: 'ticket_time', name: 'Ticket time', unit: 'hours' },
  { key: 'time_to_land', name: 'Time to land', unit: 'hours' },
  { key: 'review_rounds', name: 'Review rounds', unit: 'rounds' },
  { key: 'cost_per_ticket', name: 'Cost per ticket', unit: 'dollars' },
  { key: 'estimate_accuracy', name: 'On estimate', unit: 'share' },
];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const reportPath = (scope: string) =>
  scope === 'all'
    ? paths.deliveryReport()
    : `${paths.deliveryReport()}?project=${encodeURIComponent(scope)}`;

/** The trends verdict compares the last two complete UTC weeks with the four before. */
export function fullWeekWindow(now = new Date()) {
  const day = now.getUTCDay();
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((day + 6) % 7));
  return {
    start: new Date(end - 6 * WEEK_MS).toISOString(),
    end: new Date(end).toISOString(),
  };
}

export function DeliverySpeedCard({ scope }: { scope: string }) {
  const window = fullWeekWindow();
  const project = scope === 'all' ? 'all' : scope;
  const query = { project, ...window };
  const trends = useQuery({
    queryKey: queryKeys.estimateTrends(query),
    queryFn: () => fetchEstimateTrends(query, apiClient),
    refetchInterval: 60_000,
  });
  if (trends.data) return <DeliverySpeedView data={trends.data} scope={scope} />;
  return (
    <Card data-card="delivery-speed" data-testid="delivery-speed" className="ov-delivery-speed">
      <CardHeader
        title={`Delivery speed · ${scope === 'all' ? 'All projects' : scope}`}
        extra={<Link to={reportPath(scope)}>Open report</Link>}
      />
      {trends.isError ? (
        <p className="src ov-speed-error" role="status">
          Couldn’t load delivery speed.{' '}
          <Button size="sm" onClick={() => void trends.refetch()}>
            Retry
          </Button>
        </p>
      ) : (
        <div className="ov-speed-body">
          <Skeleton lines={4} label="Loading delivery speed" />
        </div>
      )}
    </Card>
  );
}

function formatValue(value: number | null, unit: (typeof MEASURES)[number]['unit']): string {
  if (value === null) return '—';
  const precise = (n: number) => (n > 0 && n < 0.005 ? '<0.01' : String(Number(n.toFixed(2))));
  if (unit === 'hours') return `${precise(value)} h`;
  if (unit === 'dollars') return value > 0 && value < 0.005 ? '<$0.01' : `$${precise(value)}`;
  if (unit === 'share') return `${Math.round(value * 100)}%`;
  return precise(value);
}

function Value({
  value,
  count,
  unit,
}: {
  value: number | null;
  count?: number;
  unit: (typeof MEASURES)[number]['unit'];
}) {
  return (
    <>
      <span>{formatValue(value, unit)}</span>
      {count !== undefined && (
        <small className="src">
          {count} {count === 1 ? 'ticket' : 'tickets'}
        </small>
      )}
    </>
  );
}

function MeasureRow({
  measureKey,
  baselineIsDkt,
  measure,
  name,
  unit,
}: {
  measureKey: MeasureKey;
  baselineIsDkt: boolean;
  measure: Measure;
  name: string;
  unit: (typeof MEASURES)[number]['unit'];
}) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td>
        <Value value={measure.recent} count={measure.recent_count} unit={unit} />
      </td>
      <td>
        <Value value={measure.before} count={measure.before_count} unit={unit} />
      </td>
      <td>
        {baselineIsDkt && measureKey === 'estimate_accuracy' && measure.baseline === null ? (
          'not estimated'
        ) : (
          <Value value={measure.baseline} unit={unit} />
        )}
      </td>
      <td>
        <span className="ov-speed-verdict" data-verdict={measure.verdict}>
          {measure.label}
        </span>
      </td>
    </tr>
  );
}

/** Presentation is deliberately fed by the server's verdicts, not local threshold math. */
export function DeliverySpeedView({
  data,
  scope,
}: {
  data: EstimateTrendsResponse;
  scope: string;
}) {
  const selected = data.verdicts.find((v) => v.project === scope);
  const projectRows = scope === 'all' ? data.verdicts.filter((v) => v.project !== 'all') : [];
  return (
    <Card data-card="delivery-speed" data-testid="delivery-speed" className="ov-delivery-speed">
      <CardHeader
        title={`Delivery speed · ${scope === 'all' ? 'All projects' : scope}`}
        extra={<Link to={reportPath(scope)}>Open report</Link>}
      />
      <div className="ov-speed-body">
        <p className="src">
          Last 2 full weeks vs the 4 before · baseline: DKT only, Dec 9–10, 2026
        </p>
        {selected ? (
          <>
            <div
              className="ov-speed-scroll"
              role="region"
              aria-label="Delivery speed measures"
              tabIndex={0}
            >
              <table className="ov-speed-table">
                <thead>
                  <tr>
                    <th scope="col">Measure</th>
                    <th scope="col">Recent</th>
                    <th scope="col">Before</th>
                    <th scope="col">Baseline</th>
                    <th scope="col">Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {MEASURES.map(({ key, name, unit }) => (
                    <MeasureRow
                      key={key}
                      measureKey={key}
                      baselineIsDkt={scope === 'DKT' || scope === 'all'}
                      measure={selected.measures[key]}
                      name={name}
                      unit={unit}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            {projectRows.length > 0 && (
              <details className="ov-speed-projects">
                <summary>Ticket time and time to land by project · {projectRows.length}</summary>
                <ul>
                  {projectRows.map((row) => (
                    <li key={row.project}>
                      <b>{row.project}</b> · Ticket time{' '}
                      {formatValue(row.measures.ticket_time.recent, 'hours')} (
                      {row.measures.ticket_time.label}) · Time to land{' '}
                      {formatValue(row.measures.time_to_land.recent, 'hours')} (
                      {row.measures.time_to_land.label})
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <p className="src">No closed tickets yet for this scope.</p>
        )}
      </div>
    </Card>
  );
}
