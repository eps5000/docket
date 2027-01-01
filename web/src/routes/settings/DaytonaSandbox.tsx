import { SUGGESTED_BOX_SETUP } from '@docket/shared';
import { Button } from '../../components/kit';
import type { Draft, preview } from './daytonaModel';
import type { Field } from './DaytonaAccount';
export function DaytonaSandbox({
  d,
  model,
  set,
  field,
  project,
  id,
}: {
  d: Draft;
  model: ReturnType<typeof preview>;
  set: (patch: Partial<Draft>) => void;
  field: Field;
  project: string;
  id: string;
}) {
  const { slots, parts, price, tooBig } = model;
  return (
    <section>
      <h3>
        Sandboxes for {project} <small>· {project}’s own settings</small>
      </h3>
      <div className="dt-grid">
        {field('vcpu', 'vCPU', undefined, id + 'size')}
        {field('ram_gib', 'Memory (GiB)', undefined, id + 'size')}
        {field('disk_gib', 'Disk (GiB)', undefined, id + 'size')}
      </div>
      {tooBig ? (
        <p id={id + 'size'} role="alert" className="dt-error">
          <b>Too big for Tier 1.</b> Daytona allows at most 4 vCPU / 8 GiB / 10 GiB per sandbox.
          Reduce the size or raise your tier in Daytona first.
        </p>
      ) : (
        <p id={id + 'size'}>
          Check your per-sandbox limit on Daytona’s Limits page. Tier 1 allows 4 vCPU / 8 GiB / 10
          GiB. Each vCPU costs USD {d.vcpu_hour} an hour and each GiB of memory USD {d.ram_gib_hour}
          .
        </p>
      )}
      <div className="dt-row">
        {field('auto_delete_min', 'Delete after stopped', undefined, id + 'delete-help')}
        <div className="ws-field">
          <label htmlFor={id + 'unit'}>Unit</label>
          <select
            aria-describedby={id + 'delete-help'}
            id={id + 'unit'}
            value={d.unit}
            onChange={(e) => set({ unit: e.target.value })}
          >
            <option>hours</option>
            <option>days</option>
            <option>never</option>
          </select>
        </div>
      </div>
      <p id={id + 'delete-help'}>
        Daytona deletes a stopped sandbox after this, even one kept for unpushed work. Stopped, a 10
        GiB sandbox costs about USD{' '}
        {(Math.max(0, 10 - Number(d.free_disk_gib)) * Number(d.disk_gib_hour)).toFixed(4)} an hour
        (disk only).
      </p>
      <div className="dt-row">
        <label htmlFor={id + 'setup'}>
          <b>Setup command</b>
          {d.dockerfile && ' (optional with a Dockerfile)'}
        </label>
        <Button size="sm" onClick={() => set({ setup: SUGGESTED_BOX_SETUP })}>
          Insert Docket's suggested setup
        </Button>
      </div>
      <textarea
        className="input"
        id={id + 'setup'}
        aria-describedby={id + 'setup-help'}
        value={d.setup}
        onChange={(e) => set({ setup: e.target.value })}
      />
      <p id={id + 'setup-help'}>
        Runs once in each new sandbox. Docket’s suggestion installs Node 22, pnpm, Git, the agents’
        tools, PowerShell 7, Docker and Buildx in about 40 seconds.
      </p>
      {field('dockerfile', 'Dockerfile (optional)', undefined, id + 'dockerfile-help')}
      {d.dockerfile ? (
        <div id={id + 'dockerfile-help'} className="dt-note">
          <b>Needs a key that may create and delete snapshots.</b> Docket builds a snapshot at{' '}
          {project}’s size before the next sandbox, rebuilds when the file or size changes and
          deletes old snapshots. A sandbox-only key fails without falling back to setup.
        </div>
      ) : (
        <p id={id + 'dockerfile-help'}>
          A path in {project}’s repository. Building a snapshot instead of running setup needs a key
          that may create snapshots.
        </p>
      )}
      <div className="dt-note" aria-live="polite">
        {project}’s hourly price:{' '}
        {price === null ? (
          'Set the sandbox size to see the price.'
        ) : (
          <>
            <b>about USD {price.toFixed(2)} an hour</b> · {d.vcpu} × {d.vcpu_hour} + {d.ram_gib} ×{' '}
            {d.ram_gib_hour} + {Math.max(0, +d.disk_gib - +d.free_disk_gib)} GiB beyond{' '}
            {d.free_disk_gib} free × {d.disk_gib_hour}
          </>
        )}
        <div>
          Suggested sandboxes:{' '}
          {slots === null ? (
            'Set the account limits and size.'
          ) : (
            <>
              <b>{slots === 0 ? "This size doesn't fit your account" : slots + ' at once'}</b> ·{' '}
              {parts.join(', ')}
              {d.shared && ' · using the largest requirements across projects'}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
