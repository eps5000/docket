/** DKT-454: add or edit one worker machine. Nothing here is a secret: commands carry none. */
import { useEffect, useId, useRef, useState } from 'react';
import { DaytonaEditor } from './DaytonaEditor';
import type { BoxPreset } from '@docket/shared';
import { Button, Dialog } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import type { Machine } from '../agents/workersModel';
import {
  carriedWords,
  fillFromPreset,
  formProblem,
  machineBody,
  machineForm,
  presetProblem,
  storedBoxGap,
  storedSshProblem,
  type MachineForm,
} from './workerSettingsModel';

const COMMANDS = [
  ['create', 'Create command', 'Makes a box; Docket adds its name.'],
  ['reach', 'Reach command', 'Opens a shell on the box, as SSH does.'],
  ['list', 'List command', 'Lists the boxes, so that none is left over.'],
  ['delete', 'Delete command', 'Deletes a box.'],
  ['setup', 'Setup command (optional)', 'Runs once on a new box.'],
] as const;

export function MachineEditor({
  project,
  machine,
  sort,
  presets = [],
  projects,
  providerKeys,
  onClose,
  onSaved,
}: {
  project: string;
  /** Null adds a machine. */
  machine: Machine | null;
  /** Where a new machine goes: after the last. */
  sort: number;
  /** DKT-787: the runner's box presets; none from an older runner. */
  presets?: BoxPreset[];
  projects: string[];
  providerKeys: unknown;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<MachineForm>(() => machineForm(machine, sort));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<MachineForm>) => setForm((current) => ({ ...current, ...patch }));
  const title = machine ? `Edit ${machine.name}` : 'Add a machine';
  const gap = storedBoxGap(form, machine);
  const unusable = storedSshProblem(form, machine);
  const id = useId();
  const field = (key: keyof MachineForm, label: string, hint?: string, type = 'text') => (
    <div className="ws-field" key={key}>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input
        id={`${id}-${key}`}
        type={type}
        value={String(form[key] ?? '')}
        onChange={(event) => set({ [key]: event.target.value })}
        className="input"
        aria-describedby={hint ? `${id}-${key}-hint` : undefined}
        {...(type === 'number' ? { min: 0, step: 'any' } : {})}
      />
      {hint && (
        <span id={`${id}-${key}-hint`} className="src">
          {hint}
        </span>
      )}
    </div>
  );
  const save = async () => {
    // Save stays focusable while it saves (a disabled button drops focus out of the dialog).
    if (saving) return;
    const problem = formProblem(form);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const body = {
        ...machineBody(form, machine ?? undefined),
        idempotency_key: crypto.randomUUID(),
      };
      if (machine)
        await apiClient['workers.updateMachine']({
          params: { id: machine.id },
          body: { ...body, expected_version: machine.version },
        });
      else await apiClient['workers.createMachine']({ body: { ...body, project_key: project } });
      onSaved();
    } catch (failure) {
      setError(
        (failure as { code?: string })?.code === 'conflict'
          ? 'This machine changed since you opened it. Close and open it again.'
          : failure instanceof Error
            ? failure.message
            : 'The machine could not be saved.',
      );
    } finally {
      setSaving(false);
    }
  };
  const choosing = form.kind === 'box' && !form.provider?.trim();
  if (form.kind === 'box' && form.provider?.trim().toLowerCase() === 'daytona') {
    return (
      <DaytonaEditor
        project={project}
        projects={projects}
        machine={machine}
        sort={sort}
        name={form.name}
        preset={presets.find((p) => p.provider === 'daytona')}
        providerKeys={providerKeys}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  }
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={choosing}
            aria-disabled={saving || undefined}
            onClick={() => void save()}
          >
            {machine ? 'Save machine' : 'Add machine'}
          </Button>
        </>
      }
    >
      <div className="ws-editor">
        {machine ? (
          <p className="src">
            {form.kind === 'local'
              ? 'This PC: set how many workers it runs at once.'
              : form.kind === 'ssh'
                ? 'A computer reached by SSH.'
                : 'A cloud provider, by the commands that make, reach, list and delete a box.'}
          </p>
        ) : (
          <div className="ws-field">
            <label htmlFor={`${id}-kind`}>Kind</label>
            <select
              id={`${id}-kind`}
              value={form.kind}
              onChange={(event) => set({ kind: event.target.value as MachineForm['kind'] })}
            >
              <option value="ssh">A computer reached by SSH</option>
              <option value="box">A cloud box provider</option>
            </select>
          </div>
        )}
        {field('name', 'Name')}
        {form.kind === 'box' && (
          <div className="ws-field">
            <label htmlFor={id + '-provider'}>Provider</label>
            <input
              className="input"
              id={id + '-provider'}
              list={id + '-choices'}
              placeholder="Choose a provider"
              value={form.provider ?? ''}
              onChange={(e) => set({ provider: e.target.value })}
            />
            <datalist id={id + '-choices'}>
              <option value="daytona">Daytona</option>
              <option value="namespace">Namespace</option>
            </datalist>
            <span className="src">Choose a provider or type a name for your own commands.</span>
          </div>
        )}
        {!choosing &&
          field(
            'slots',
            'Slots',
            form.kind === 'local'
              ? 'Workers at once on this PC; empty follows Workers at once.'
              : 'Workers at once on it.',
            'number',
          )}{' '}
        {form.kind === 'ssh' && (
          <>
            {field('target', 'SSH target', 'A host alias from your SSH config.')}
            {field('work_dir', 'Working folder', 'Where workers clone and work on that machine.')}
            {unusable && <p className="src">{unusable}</p>}
          </>
        )}
        {form.kind === 'box' && (
          <>
            {presets.length > 0 && (
              <PresetMenu
                presets={presets}
                onFill={(preset) => setForm((current) => fillFromPreset(current, preset))}
              />
            )}
            {form.filled && (
              <p role="status" className="src">
                {carriedWords(form, machine)}
              </p>
            )}
            <div hidden={choosing}>
              <div className="ws-editor">
                {field(
                  'target',
                  'SSH target',
                  "The host alias the reach command sets up for each box. Write {name} where the box's name goes: Docket puts in each box's own name, so for a box named docket-7, {name}.devbox.namespace becomes docket-7.devbox.namespace.",
                )}
                {field(
                  'work_dir',
                  'Working folder',
                  'Where workers clone and work on each box: a full path such as /workspaces/workers.',
                )}
                {gap && <p className="src">{gap}</p>}
                {COMMANDS.map(([key, label, hint]) => field(key, label, hint))}
                <p className="src">
                  A program and its arguments, as you would type them; no shell and no credential.
                </p>
                {field('price', 'Hourly price in dollars', 'For the estimate.', 'number')}
                {field('cap', 'Weekly cap in dollars', 'No new box past it.', 'number')}
              </div>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="ws-error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** DKT-787: Fill from a preset. A preset with a masked value is listed, but can't be filled. */
function PresetMenu({
  presets,
  onFill,
}: {
  presets: BoxPreset[];
  onFill: (preset: BoxPreset) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const menu = root.current?.querySelector<HTMLElement>('[role="menu"]');
    menu?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    // Escape closes the menu, not the dialog: the dialog's focus trap listens on its own element,
    // before React's handlers, so the menu stops it natively first.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    menu?.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onDown);
      menu?.removeEventListener('keydown', onEscape);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="ws-presets" ref={root}>
      <Button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Fill from a preset
      </Button>
      {open && (
        <div
          className="menu"
          role="menu"
          aria-label="Presets"
          onKeyDown={(event) => {
            // The kit menu pattern (Header's Advisor menu): arrows, Home and End move; Tab closes.
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            ];
            const at = items.indexOf(document.activeElement as HTMLElement);
            const move = (to: number) => {
              event.preventDefault();
              items[(to + items.length) % items.length]?.focus();
            };
            if (event.key === 'ArrowDown') move(at + 1);
            else if (event.key === 'ArrowUp') move(at - 1);
            else if (event.key === 'Home') move(0);
            else if (event.key === 'End') move(items.length - 1);
            else if (event.key === 'Tab') setOpen(false);
          }}
        >
          {presets.map((preset, index) => {
            const problem = presetProblem(preset);
            return (
              <button
                key={index}
                type="button"
                role="menuitem"
                aria-disabled={problem ? true : undefined}
                onClick={() => {
                  if (problem) return;
                  onFill(preset);
                  close();
                }}
              >
                <span>{preset.name}</span>
                <span className="src">{problem ?? `Provider ${preset.provider}`}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
