import type { Draft } from './daytonaModel';
export type Field = (
  key: keyof Draft,
  label: string,
  hint?: string,
  descriptionId?: string,
) => React.ReactNode;
export function DaytonaAccount({
  d,
  field,
  status,
  suggestion,
  projects,
}: {
  d: Draft;
  field: Field;
  status: KeyStatus;
  suggestion: number | null;
  projects: string[];
}) {
  return (
    <section>
      <h3>
        Daytona account <small>· shared by every project on this machine</small>
      </h3>
      {d.shared && (
        <p className="dt-note">
          <b>Shared by {projects.join(', ')}</b>. Account changes apply to all projects. Each keeps
          its own sandbox settings.
        </p>
      )}
      <div className={'dt-note ' + (status.ready ? '' : 'dt-warning')}>
        <b>
          {!status.saved
            ? 'No key saved on this PC'
            : !status.ready
              ? "Daytona didn't accept the saved key"
              : 'Key saved on this PC'}
        </b>
        {status.saved && <> · {new Date(status.saved).toLocaleString()}</>}
        {status.ready
          ? ' · To replace it, run'
          : status.saved
            ? ' No sandbox starts until you replace it. Run'
            : ' Make a key in Daytona’s dashboard. Run this on this PC and paste it when asked.'}
        <code>{String.raw`.\tools\docket-chats\manage.ps1 save-provider-key daytona`}</code>
      </div>
      <div className="dt-grid">
        {field('totalCpu', 'Total vCPU')}
        {field('totalRam', 'Total memory (GiB)')}
        {field('totalDisk', 'Total disk (GiB)')}
      </div>
      <p>
        From Daytona’s Limits page. Your own sandboxes share these limits. Tier 1 allows 10 vCPU /
        10 GiB / 30 GiB. Tier 2 allows 100 vCPU / 200 GiB.
      </p>
      <h3>
        Prices{' '}
        <small>
          · {d.set_by_owner ? 'set by you' : 'Daytona’s'} · {d.as_of}
        </small>
      </h3>
      <div className="dt-grid rates">
        {field('vcpu_hour', 'Per vCPU-hour (USD)')}
        {field('ram_gib_hour', 'Per GiB memory-hour')}
        {field('disk_gib_hour', 'Per GiB disk-hour')}
        {field('free_disk_gib', 'Free disk (GiB)')}
      </div>
      <h3>Limits and clean-up</h3>
      <div className="dt-grid">
        {field(
          'slots',
          'Sandboxes at once',
          suggestion ? 'Suggested: ' + suggestion : 'Suggested once limits and size are set',
        )}
        {field('weekly_cap_usd', 'Weekly budget (USD)', 'Stops new starts only')}
        {field('region', 'Region', 'Optional')}
        {field('create_min', 'Create (min)')}
        {field('setup_min', 'Setup (min)')}
        {field('snapshot_min', 'Snapshot (min)')}
        {field('auto_stop_min', 'Stop after idle (min)', 'Daytona stops an idle sandbox')}
        {field('auto_archive_min', 'Archive after (days)')}
      </div>
    </section>
  );
}
export function keyStatus(facts: unknown) {
  const value = (facts as { daytona?: { saved_at?: string; accepted?: boolean } } | undefined)
    ?.daytona;
  return { saved: value?.saved_at, ready: !!value?.saved_at && value.accepted !== false };
}
type KeyStatus = ReturnType<typeof keyStatus>;
