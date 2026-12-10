import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  WORK_CHECK_FILTERS,
  WORK_QUICK_FILTERS,
  WORK_TYPES,
  inferredTypesText,
  toggleWorkFilter,
  toggleWorkType,
  type EpicCard,
  type WorkCheck,
  type WorkFilter,
  type WorkResponse,
  type WorkType,
} from '@docket/shared';
import { Button, FilterChip, Icon } from '../../components/kit';
import { useShell } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';

type Counts = WorkResponse['filter_counts'] | undefined;

/** Only filters that narrow epic tiles belong in the Epics menu. */
export function menuEntries() {
  return WORK_CHECK_FILTERS.filter((check) => check.menu === 'always');
}

/** The pills: ticked epic checks (URL-only ones included) and types. */
export function activePills(filter: WorkFilter) {
  return [
    ...WORK_CHECK_FILTERS.filter((c) => c.key !== 'archived' && filter.has.includes(c.key)).map(
      (c) => ({
        key: c.key as WorkCheck,
        label: c.label,
      }),
    ),
    // Decision 67: the ticked types.
    ...WORK_TYPES.filter((t) => filter.types?.includes(t)).map((t) => ({
      key: `type:${t}` as const,
      label: `Type: ${t}`,
    })),
  ];
}

/** Tick or untick one epic check or type. */
function toggleEntry(filter: WorkFilter, key: string): WorkFilter {
  return key.startsWith('type:')
    ? toggleWorkType(filter, key.slice(5) as WorkType)
    : toggleWorkFilter(filter, key as WorkCheck);
}

/** Epic and label scope applies to the whole page. */
export function WorkFilters({
  epic,
  label,
  epics,
  onChange,
}: {
  epic?: string;
  label?: string;
  epics: readonly EpicCard[];
  onChange: (patch: Record<string, string | undefined>) => void;
}) {
  const { scope } = useShell();
  const boot = useBootstrap();
  const epicId = useId();
  const labelId = useId();
  const labels = (boot.data?.labels ?? []).filter((l) => scope === 'all' || l.project === scope);
  return (
    <div className="filters" data-work-scope="" role="group" aria-label="Scope for the whole page">
      <label className="sr" htmlFor={epicId}>
        Epic
      </label>
      <select id={epicId} value={epic ?? ''} onChange={(e) => onChange({ epic: e.target.value })}>
        <option value="">All epics</option>
        {epics.map((e) => (
          <option key={e.id} value={e.id}>
            {e.title}
          </option>
        ))}
        {epic && !epics.some((e) => e.id === epic) && <option value={epic}>{epic}</option>}
      </select>
      <label className="sr" htmlFor={labelId}>
        Label
      </label>
      <select
        id={labelId}
        value={label ?? ''}
        onChange={(e) => onChange({ label: e.target.value })}
      >
        <option value="">All labels</option>
        {labels.map((l) => (
          <option key={`${l.project}:${l.name}`} value={l.name}>
            # {l.name}
          </option>
        ))}
        {label && !labels.some((l) => l.name === label) && <option value={label}># {label}</option>}
      </select>
    </div>
  );
}

/** Quick filters and menu inside the Epics panel. */
export function EpicFilters({
  filter,
  counts,
  onFilter,
}: {
  filter: WorkFilter;
  counts: Counts;
  onFilter: (f: WorkFilter) => void;
}) {
  const pills = activePills(filter);
  const epicDefault = filter.quick === 'active' && !pills.length;
  return (
    <div className="epicfilters" data-work-filters="">
      <span role="group" aria-label="Filter epics" className="row wrap" style={{ gap: 6 }}>
        {WORK_QUICK_FILTERS.map((q) => (
          <FilterChip
            key={q.key}
            label={q.label}
            count={counts?.quick[q.key]}
            countUnit="epics"
            pressed={filter.quick === q.key}
            title={`Agent query: ${q.query}`}
            onClick={() => onFilter({ ...filter, quick: q.key })}
          />
        ))}
      </span>
      <FiltersMenu filter={filter} counts={counts} onFilter={onFilter} />
      {pills.length > 0 && (
        <span role="group" aria-label="Active filters" className="row wrap" style={{ gap: 6 }}>
          {pills.map((p) => (
            <button
              key={p.key}
              type="button"
              className="chip c-info fchip"
              data-pill={p.key}
              aria-label={`Remove the filter: ${p.label}`}
              title={`Remove: ${p.label}`}
              onClick={() => onFilter(toggleEntry(filter, p.key))}
            >
              {p.label}
              <span aria-hidden="true" className="fchip-x">
                ×
              </span>
            </button>
          ))}
        </span>
      )}
      {/* Decision 67: Story and Task tickets whose type nobody has checked yet. */}
      {(counts?.has.inferred_type ?? 0) > 0 && !filter.has.includes('inferred_type') && (
        <Button
          variant="ghost"
          size="sm"
          data-inferred-count={counts?.has.inferred_type}
          title="Docket inferred these types from Story and Task. Check each while shaping."
          onClick={() => onFilter(toggleWorkFilter(filter, 'inferred_type'))}
        >
          {inferredTypesText(counts?.has.inferred_type ?? 0)}
        </Button>
      )}
      {!epicDefault && (
        <Button
          variant="ghost"
          size="sm"
          title="Back to Active, with nothing ticked"
          onClick={() =>
            onFilter({
              ...filter,
              quick: 'active',
              has: filter.has.filter((h) => h === 'archived'),
              types: [],
            })
          }
        >
          Clear
        </Button>
      )}
    </div>
  );
}

/**
 * The *Filters* menu button (ARIA menu button): `aria-haspopup="menu"`, a
 * `menu` of `menuitemcheckbox`es. Enter, Space or Down opens it on the first
 * entry (Up: the last); Up, Down, Home and End move; Enter or Space ticks and
 * keeps it open; Escape closes it and returns to the button; Tab closes it.
 * A badge counts the ticked entries.
 */
export function FiltersMenu({
  filter,
  counts,
  onFilter,
}: {
  filter: WorkFilter;
  counts: Counts;
  onFilter: (f: WorkFilter) => void;
}) {
  const [open, setOpen] = useState<false | 'first' | 'last'>(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const checks = menuEntries();
  const ticked =
    filter.has.filter((key) => key !== 'archived').length + (filter.types?.length ?? 0);

  useEffect(() => {
    if (!open) return;
    const entries = menu.current?.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]');
    (open === 'last' ? entries?.[entries.length - 1] : entries?.[0])?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };
  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(e.key === 'ArrowUp' ? 'last' : 'first');
    }
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(
      menu.current?.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]') ?? [],
    );
    const i = entries.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      entries[(i + 1) % entries.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      entries[(i - 1 + entries.length) % entries.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      entries[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      entries[entries.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };
  const entry = (
    key: WorkCheck | `type:${WorkType}`,
    text: string,
    checked: boolean,
    count?: number,
  ) => (
    <button
      key={key}
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      tabIndex={-1}
      data-entry={key}
      onClick={() => onFilter(toggleEntry(filter, key))}
    >
      <span className="fbox" aria-hidden="true">
        {checked && <Icon name="check" small />}
      </span>
      <span className="grow">{text}</span>
      {count !== undefined && (
        <span className="fcount">
          {count}
          <span className="sr"> epics</span>
        </span>
      )}
    </button>
  );

  return (
    <span className="fmenuwrap">
      <button
        ref={button}
        type="button"
        className="fchip fmenubtn"
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? menuId : undefined}
        title="More epic filters: for you, reviews, live runs, problems, inferred types, rollouts, and types"
        onClick={() => (open ? close(false) : setOpen('first'))}
        onKeyDown={onButtonKey}
      >
        Filters{' '}
        {ticked > 0 && (
          <span className="fbadge">
            {ticked}
            <span className="sr"> on</span>
          </span>
        )}
        <Icon name="chev" small />
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          className="fmenu"
          role="menu"
          aria-label="Filters"
          onKeyDown={onMenuKey}
        >
          {checks.map((c) => entry(c.key, c.label, filter.has.includes(c.key), counts?.has[c.key]))}
          {/* Decision 67: only epics with matching tickets of the ticked types. */}
          <div role="separator" className="fmenusep" />
          {WORK_TYPES.map((t) =>
            entry(
              `type:${t}`,
              `Type: ${t}`,
              filter.types?.includes(t) === true,
              counts?.types?.[t],
            ),
          )}
        </div>
      )}
    </span>
  );
}
