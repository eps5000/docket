import { useState, useId } from 'react';
import type { BoxPreset, BoxProject } from '@docket/shared';
import { Button, Dialog } from '../../components/kit';
import type { Machine } from '../agents/workersModel';
import { daytonaDraft, preview, type Draft } from './daytonaModel';
import { DaytonaAccount, keyStatus, type Field } from './DaytonaAccount';
import './daytona.css';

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
  const { machine, name, project, projects, onClose, providerKeys } = props;
  const [d, setDraft] = useState(() => ({ ...daytonaDraft(machine), name }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const id = useId();
  const status = keyStatus(providerKeys);
  const others: BoxProject[] = [];
  const model = preview(d, others);
  const set = (patch: Partial<Draft>) => {
    setErrors({});
    setDraft({ ...d, ...patch });
  };
  const field: Field = (key, label, hint) => {
    const target = id + key;
    const error = errors[key];
    const rate = key in model.account.rates;
    return (
      <div className="ws-field">
        <label htmlFor={target}>{label}</label>
        <input
          className="input"
          id={target}
          value={String(d[key])}
          inputMode={['region', 'name', 'dockerfile'].includes(key) ? 'text' : 'decimal'}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? target + '-help' : undefined}
          onChange={(e) => set({ [key]: e.target.value, ...(rate ? { set_by_owner: true } : {}) })}
        />
        {(error || hint) && (
          <small className={error ? 'dt-error' : ''} id={target + '-help'}>
            {error || hint}
          </small>
        )}
      </div>
    );
  };
  const missing = [
    !status.ready && 'a saved key',
    !d.name.trim() && 'machine name',
    !model.limits && 'account limits',
    !+d.slots && 'sandboxes at once',
    !+d.weekly_cap_usd && 'weekly budget',
    !model.sized && project + ' sandbox size',
    d.unit !== 'never' && !d.auto_delete_min && project + ' auto-delete',
    !d.setup.trim() && !d.dockerfile.trim() && project + ' tools (a setup command or Dockerfile)',
  ].filter(Boolean);
  return (
    <Dialog
      title={
        'Daytona · box machine · ' + (d.shared ? 'available to all projects' : project + ' only')
      }
      className="daytona"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled>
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
      </div>
      {missing.length > 0 && (
        <div className="dt-note dt-warning">
          <b>Save needs: </b>
          {missing.join(', ')}.
        </div>
      )}
    </Dialog>
  );
}
