import { leftBoxLine } from './leftBoxes';
import { Link } from 'react-router';
import { Callout } from '../../components/kit';
import { paths } from '../../lib/paths';
import { isDaytona, shownRows, type Workers, type Machine } from './workersModel';
import { snapshotFailure } from './workerReasons';

const usd = (n: number) => 'USD ' + n.toFixed(2);

export function DaytonaBudget({ machine, data }: { machine: Machine; data: Workers }) {
  const spent = data.weekly_provider_costs.find((c) => c.provider === 'daytona')?.cost_usd ?? 0;
  const caps = data.machines.filter(isDaytona).flatMap((m) => m.weekly_cap_usd ?? []);
  const cap = caps.length ? Math.min(...caps) : null;
  const prices = Object.entries(machine.project_prices_usd ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return (
    <>
      <div className="wk-budget">
        This week {usd(spent)}
        {cap !== null && ' of ' + usd(cap)}
        {cap !== null && cap > 0 && (
          <meter
            className={spent >= cap ? 'full' : undefined}
            aria-label="Daytona estimated spend this week"
            min={0}
            max={cap}
            value={Math.min(cap, spent)}
            aria-valuenow={Math.min(cap, spent)}
            aria-valuetext={usd(spent) + ' estimated of ' + usd(cap)}
          />
        )}
      </div>
      <div className="src">
        {prices.length > 0 &&
          'Each sandbox about ' +
            prices.map(([key, price]) => usd(price) + ' an hour for ' + key).join(', ') +
            ' · '}
        estimates, not a bill
      </div>
    </>
  );
}

type Insight = NonNullable<Workers['insights']>[number];
function insightText(i: Insight) {
  const name = i.provider.charAt(0).toUpperCase() + i.provider.slice(1);
  switch (i.kind) {
    case 'unusual_week':
      return `${name}'s estimate this week is ${usd(i.this_week / 100)}, about ${i.ratio.toFixed(1)} times a usual week (${usd(i.usual_week / 100)}): ${i.boxes_this_week} ${i.provider === 'daytona' ? 'sandbox' : 'box'}${i.boxes_this_week === 1 ? '' : 'es'} so far against ${i.usual_boxes} in a usual week. Nothing is stopped.`;
    case 'over_budget': {
      const n = i.workers.length;
      return `${name} is ${usd(i.amount / 100)} over this week's budget because ${n ? n + ' ' : ''}running worker${n === 1 ? '' : 's'} continued. No new ${i.provider === 'daytona' ? 'sandbox' : 'box'} starts until Monday.`;
    }
    case 'strays': {
      const one = i.count === 1;
      const cost =
        i.hourly_cost_usd === null
          ? ''
          : ` and may cost about ${usd(i.hourly_cost_usd)} an hour if ${one ? "it's" : "they're"} the size of Docket's`;
      const them = one ? 'it' : 'them';
      return `${i.count} ${i.provider === 'daytona' ? 'sandbox' : 'box'}${one ? '' : 'es'} in your ${name} account ${one ? "wasn't" : "weren't"} started by Docket${cost}. Docket never touches ${them}; check ${them} in ${name}'s dashboard.`;
    }
  }
}

export function CloudInsights({ data }: { data: Workers }) {
  const insights = data.insights ?? [];
  const machines = data.machines.filter(isDaytona);
  const projects = [...new Set(machines.flatMap((m) => m.budget_wait_projects ?? []))]
    .sort()
    .join(', ');
  const capped = projects || machines.some((m) => m.cap_wait?.startsWith('Weekly'));
  const running = machines.reduce(
    (total, m) => total + Math.max(0, (m.used_slots ?? 0) - (m.left_slots ?? 0)),
    0,
  );
  const failures = new Map<string, string>();
  for (const row of [
    ...data.groups
      .flatMap(shownRows)
      .filter((r) => r.state === 'ended' || r.state === 'lost' || r.state === 'queued'),
    ...data.waiting,
  ]) {
    const failure = snapshotFailure(row.failure);
    if (failure) failures.set(row.item_id, failure);
  }
  const settings = <Link to={paths.settings('workers')}>Change budget</Link>;
  return (
    <>
      {capped && !insights.some((i) => i.provider === 'daytona' && i.kind === 'over_budget') && (
        <Callout tone="warn">
          <strong>
            {projects
              ? 'Daytona’s weekly budget won’t cover the next start.'
              : "Daytona's weekly budget is reached."}
          </strong>{' '}
          New Daytona starts{projects && ` for ${projects}`} wait until Monday or until you raise
          the budget.{' '}
          {running > 0 && `${running} running worker${running === 1 ? ' goes' : 's go'} on.`}{' '}
          {settings}
        </Callout>
      )}
      {[...insights]
        .sort(
          (a, b) =>
            a.provider.localeCompare(b.provider) ||
            Number(a.kind === 'strays') - Number(b.kind === 'strays') ||
            a.kind.localeCompare(b.kind),
        )
        .map((i) => (
          <Callout key={i.provider + i.kind} tone={i.kind === 'over_budget' ? 'warn' : 'info'}>
            {i.kind !== 'unusual_week' && <strong>Estimate · </strong>}
            {insightText(i)} {i.kind === 'over_budget' && settings}
          </Callout>
        ))}
      {data.left_boxes?.map((b) => {
        if (b.provider !== 'daytona') return null;
        const unpushed =
          b.finding === 'work_not_on_origin' || (b.finding == null && b.notice === 'kept');
        if (!unpushed && b.state !== 'parked') return null;
        return (
          <Callout key={b.dispatch_id} tone="warn">
            <strong>
              <Link to={paths.item(b.item_id)}>{b.title}</Link> · {b.work ?? 'no known branch'} ·
              {unpushed ? 'sandbox kept' : 'Daytona sandbox'}
            </strong>{' '}
            {unpushed ? 'because its work may not be on GitHub.' : leftBoxLine(b).why}{' '}
            {b.hourly_price_usd !== null &&
              `It may cost about ${usd(b.hourly_price_usd)} an hour while running, cents a day while stopped (estimate). `}
            <strong>
              {b.provider_delete_at
                ? `Daytona deletes this sandbox on ${new Date(b.provider_delete_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} unless you open it.`
                : b.provider_delete_at === null
                  ? 'Daytona won’t automatically delete this sandbox.'
                  : ''}
            </strong>{' '}
            {unpushed && 'Push its work or ask its producer.'}
          </Callout>
        );
      })}
      {[...failures].map(([item, message]) => (
        <Callout key={item} tone="warn">
          <strong>
            <Link to={paths.item(item)}>{item}</Link> didn’t start:{' '}
          </strong>
          {message} <Link to={paths.settings('workers')}>Open Settings</Link>
        </Callout>
      ))}
    </>
  );
}
