import { useState, useId } from 'react';
import { boxProjectSchema, type BoxPreset, type RouteResult } from '@docket/shared';
import { Button, Dialog } from '../../components/kit';
import type { Machine } from '../agents/workersModel';
import { accountOf, daytonaDraft, preview, type Draft } from './daytonaModel';
import { DaytonaAccount, keyStatus, type Field } from './DaytonaAccount';
import './daytona.css';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../app/queryClient';
import { ApiError } from '../../lib/api';
import { DaytonaSandbox } from './DaytonaSandbox';
import { presetProblem } from './workerSettingsModel';

interface Props {
  project: string;
  projects: string[];
  machine: Machine | null;
  name: string;
  sort: number;
  preset: BoxPreset | undefined;
  providerKeys: unknown;
  onClose: () => void;
  onSaved: () => void;
}

export function DaytonaEditor(props: Props) {
  const { machine, project, projects, onClose } = props;
  const id = machine && 'box_settings' in machine.config ? machine.id : undefined;
  const keys = machine?.project_key === null ? projects : [project];
  const read = useQuery({
    queryKey: ['daytona-sandboxes', id, machine?.version, keys],
    enabled: !!id,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () =>
      Promise.all(
        keys.map(async (key) => ({
          key,
          ...(await apiClient['workers.sandbox']({ params: { id: id!, key } })),
        })),
      ),
  });
  if (id && !read.data)
    return (
      <Dialog title="Daytona" onClose={onClose}>
        {read.isError ? (
          <p role="alert">
            Could not load sandbox settings.{' '}
            <Button onClick={() => void read.refetch()}>Retry</Button>
          </p>
        ) : (
          'Loading sandbox settings…'
        )}
      </Dialog>
    );
  return <Form {...props} rows={read.data ?? []} />;
}
function Form(props: Props & { rows: (RouteResult<'workers.sandbox'> & { key: string })[] }) {
  const current = props.rows.find((row) => row.key === props.project);
  const { machine, name, project, projects, onClose, providerKeys } = props;
  const [d, setDraft] = useState(() => ({
    ...daytonaDraft(machine, current?.settings ?? undefined),
    name,
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const id = useId();
  const status = keyStatus(providerKeys);
  const others = props.rows.flatMap((r) => (r.key !== project && r.settings ? [r.settings] : []));
  const [saved, setSaved] = useState(machine);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const preset = props.preset;
  const problem =
    machine && 'box_settings' in machine.config
      ? null
      : preset
        ? presetProblem(preset)
        : 'Start a runner with the Daytona preset to save this machine.';
  const model = preview(d, others);
  const set = (patch: Partial<Draft>) => {
    setErrors({});
    setDraft({ ...d, ...patch });
  };
  const field: Field = (key, label, hint, descriptionId) => {
    const target = id + key;
    const error = errors[key];
    const rate = key in model.account.rates;
    const rejectedSize = model.tooBig && ['vcpu', 'ram_gib', 'disk_gib'].includes(key);
    const descriptions = [error && target + '-error', hint && target + '-hint', descriptionId]
      .filter(Boolean)
      .join(' ');
    return (
      <div className="ws-field">
        <label htmlFor={target}>{label}</label>
        <input
          className="input"
          id={target}
          disabled={key === 'auto_delete_min' && d.unit === 'never'}
          value={key === 'auto_delete_min' && d.unit === 'never' ? '' : String(d[key])}
          inputMode={['region', 'name', 'dockerfile'].includes(key) ? 'text' : 'decimal'}
          aria-invalid={error || rejectedSize ? true : undefined}
          aria-describedby={descriptions || undefined}
          onChange={(e) => set({ [key]: e.target.value, ...(rate ? { set_by_owner: true } : {}) })}
        />
        {error && (
          <small className="dt-error" id={target + '-error'}>
            {error}
          </small>
        )}
        {hint && <small id={target + '-hint'}>{hint}</small>}
      </div>
    );
  };
  const missing = [
    !status.ready && 'a saved key',
    !d.name.trim() && 'machine name',
    !model.limits && 'account limits',
    !+d.slots && 'sandboxes at once',
    !+d.weekly_cap_usd && 'weekly budget',
    [d.vcpu_hour, d.ram_gib_hour, d.disk_gib_hour, d.free_disk_gib].some((v) => !v.trim()) &&
      'prices',
    [d.create_min, d.setup_min, d.snapshot_min, d.auto_stop_min, d.auto_archive_min].some(
      (v) => !v.trim(),
    ) && 'time limits',
    !model.sized && project + ' sandbox size',
    d.unit !== 'never' && !d.auto_delete_min && project + ' auto-delete',
    !d.setup.trim() && !d.dockerfile.trim() && project + ' tools (a setup command or Dockerfile)',
  ].filter(Boolean);
  function showErrors(fields: Record<string, string>) {
    const messages: Record<string, string> = {};
    for (const [path, message] of Object.entries(fields)) {
      const key = path.split('.').at(-1)!;
      const aliases: Record<string, string> = {
        vcpu: 'totalCpu',
        ram_gib: 'totalRam',
        disk_gib: 'totalDisk',
      };
      messages[path.includes('account_limits') ? (aliases[key] ?? key) : key] = message;
    }
    setErrors(messages);
  }
  async function save() {
    if (saving || problem) return;
    setFailure('');
    const durationErrors: Record<string, string> = {};
    const wholeMinutes = 'Enter a duration equal to a whole number of minutes.';
    if (Number.isNaN(model.settings.auto_delete_min)) durationErrors.auto_delete_min = wholeMinutes;
    if (Number.isNaN(model.account.provider_lifecycle.auto_archive_min))
      durationErrors.auto_archive_min = wholeMinutes;
    if (Object.keys(durationErrors).length) {
      showErrors(durationErrors);
      return;
    }
    const parsed = boxProjectSchema.safeParse(model.settings);
    if (!parsed.success) {
      showErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
      setFailure(parsed.error.issues[0]!.message);
      return;
    }
    const config =
      saved && 'box_settings' in saved.config
        ? saved.config
        : preset && {
            provider: preset.provider,
            create: preset.create,
            reach: preset.reach,
            list: preset.list,
            delete: preset.delete,
            stop: preset.stop,
            stop_keeps_files: preset.stop_keeps_files,
            target: preset.target,
            work_dir: preset.work_dir,
          };
    if (!config) return;
    const body = {
      name: d.name,
      project_key: d.shared ? null : project,
      kind: 'box' as const,
      sort: machine?.sort ?? props.sort,
      slots: Number(d.slots),
      weekly_cap_usd: Number(d.weekly_cap_usd),
      config: { ...config, box_settings: model.account },
      idempotency_key: crypto.randomUUID(),
    };
    setSaving(true);
    let partial = false;
    try {
      // Updating a machine clears provider health. A project-only edit must never do that.
      let account = saved;
      if (
        !account ||
        !('box_settings' in account.config) ||
        account.name !== body.name ||
        account.project_key !== body.project_key ||
        account.slots !== body.slots ||
        account.weekly_cap_usd !== body.weekly_cap_usd ||
        JSON.stringify(accountOf(daytonaDraft(account))) !== JSON.stringify(model.account)
      ) {
        const result = account
          ? await apiClient['workers.updateMachine']({
              params: { id: account.id },
              body: { ...body, expected_version: account.version },
            })
          : await apiClient['workers.createMachine']({ body });
        account = result.machine;
        setSaved(account);
        partial = true;
      }
      if (JSON.stringify(current?.settings) !== JSON.stringify(parsed.data)) {
        await apiClient['workers.saveSandbox']({
          params: { id: account.id, key: project },
          body: {
            settings: parsed.data,
            expected_version: current?.version ?? 0,
            idempotency_key: crypto.randomUUID(),
          },
        });
      }
      props.onSaved();
    } catch (error) {
      if (error instanceof ApiError)
        showErrors((error.details?.fields ?? {}) as Record<string, string>);
      setFailure(
        (partial ? 'Account saved. Sandbox settings were not saved. ' : '') +
          (error instanceof Error ? error.message : 'Could not save machine.'),
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      title={
        'Daytona · box machine · ' + (d.shared ? 'available to all projects' : project + ' only')
      }
      className="daytona"
      onClose={onClose}
      footer={
        <>
          {missing.length > 0 && (
            <div id={id + 'missing'} className="dt-note dt-warning">
              <b>Save needs: </b>
              {missing.join(', ')}.
            </div>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            aria-describedby={
              [missing.length ? id + 'missing' : undefined, model.tooBig ? id + 'size' : undefined]
                .filter(Boolean)
                .join(' ') || undefined
            }
            disabled={!!problem || !!missing.length || model.tooBig || model.slots === 0 || saving}
            onClick={() => void save()}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="dt-title">
        {field('name', 'Machine name')}
        <label>
          <input
            type="checkbox"
            checked={d.shared}
            onChange={(e) => set({ shared: e.target.checked })}
          />{' '}
          Available to all projects
        </label>
      </div>
      <div className="dt-columns">
        <DaytonaAccount
          d={d}
          field={field}
          status={status}
          suggestion={model.slots}
          projects={projects}
        />
        <DaytonaSandbox d={d} model={model} set={set} field={field} project={project} id={id} />
      </div>
      {(failure || problem) && (
        <p className="dt-error" role="alert">
          {failure || problem}
        </p>
      )}
    </Dialog>
  );
}
