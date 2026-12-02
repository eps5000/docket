import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  REGISTER_KINDS,
  REGISTER_STATES,
  type RegisterKind,
  type RegisterRow,
  type RegisterState,
} from '@docket/shared';
import { Button, Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useBreadcrumb } from '../../app/ShellState';
import { paths } from '../../lib/paths';
import './resource-register.css';

const KINDS: Record<RegisterKind, string> = {
  worktree: 'Worktree',
  worker: 'Worker',
  process: 'Process',
  port: 'Port',
  container: 'Container',
  temp_dir: 'Temp folder',
  dev_server: 'Dev server',
  session: 'Session',
  other: 'Other',
};
const STATES: Record<RegisterState, string> = {
  pending: 'Pending',
  active: 'Active',
  unknown: 'Unknown',
  failed: 'Failed',
  released: 'Released',
};
const ACTIONS: Record<string, string> = {
  none: 'No action',
  fresh_host_recheck: 'Recheck on host',
  await_host_receipt: 'Await host receipt',
  await_host_transfer_receipt: 'Await transfer receipt',
  await_pruner: 'Await safe pruning',
  producer_triage: 'Producer triage',
};
const SOURCES: Record<string, string> = {
  host_helper: 'Host helper',
  agent_declaration: 'Agent declaration',
  client_declaration: 'Client declaration',
  client_claim: 'Client claim',
};
const STALE_MS = 15 * 60_000;
type CoverageRow = {
  kind: RegisterKind;
  source: 'orca' | 'git' | 'process' | 'port' | 'docker' | 'filesystem';
  observed_at: string;
  complete: boolean;
  unmatched_count: number;
  next_actor: 'coordinator' | 'producer';
  held: boolean;
};
const COVERAGE_SOURCES: Record<CoverageRow['source'], string> = {
  orca: 'Orca',
  git: 'Git',
  process: 'Process scan',
  port: 'Port scan',
  docker: 'Docker',
  filesystem: 'Filesystem',
};

/** DKT-175's additive read; 404 is expected until its host capture lands. */
async function readCoverage(): Promise<{ rows: CoverageRow[]; fetchedAt: number }> {
  const response = await fetch('/api/resource-register/coverage');
  if (response.status === 404) return { rows: [], fetchedAt: Date.now() };
  if (!response.ok) throw new Error('Coverage unavailable');
  const data = (await response.json()) as { rows?: CoverageRow[] };
  if (!Array.isArray(data.rows)) throw new Error('Coverage unavailable');
  return { rows: data.rows, fetchedAt: Date.now() };
}

function age(value: string | null, now: number): string {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Unknown';
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1_440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1_440)}d ago`;
}

function size(bytes: number | null): string {
  if (bytes === null) return 'Unknown size';
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 ** 2 ? 'KiB' : bytes < 1024 ** 3 ? 'MiB' : 'GiB';
  const base = unit === 'KiB' ? 1024 : unit === 'MiB' ? 1024 ** 2 : 1024 ** 3;
  return `${Number((bytes / base).toFixed(1))} ${unit}`;
}

function ResourceRow({ resource, now }: { resource: RegisterRow; now: number }) {
  const stale = resource.observed_at !== null && now - Date.parse(resource.observed_at) > STALE_MS;
  const source = SOURCES[resource.observation_source ?? ''] ?? 'Unknown source';
  const action = ACTIONS[resource.next_action] ?? 'Producer triage';
  return (
    <li className="register-row" data-resource-row={resource.id}>
      <div className="register-main">
        <strong>{KINDS[resource.kind]}</strong>
        <span className="register-chip" data-custody={resource.custody}>
          {resource.custody === 'exact'
            ? 'Exact'
            : resource.custody === 'declared'
              ? 'Declared'
              : 'Held'}
        </span>
        <span className="register-chip" data-state={resource.state}>
          {STATES[resource.state]}
        </span>
      </div>
      <dl className="register-fields">
        <div>
          <dt>Owner</dt>
          <dd>
            <Link to={paths.item(resource.item_id)}>{resource.item_id}</Link> ·{' '}
            <span className="mono">{resource.run_id}</span>
          </dd>
        </div>
        <div>
          <dt>Age</dt>
          <dd title={resource.created_at}>{age(resource.created_at, now)}</dd>
        </div>
        <div>
          <dt>Lease</dt>
          <dd>
            {resource.lease_recheck_due
              ? 'Recheck due'
              : `Until ${new Date(resource.lease_expires_at).toLocaleString()}`}{' '}
            · <span className="mono">{resource.lease_holder}</span>
          </dd>
        </div>
        <div>
          <dt>Source and freshness</dt>
          <dd>
            {source} ·{' '}
            {resource.observed_at ? (
              <>
                <span title={resource.observed_at}>{age(resource.observed_at, now)}</span>
                {stale && ' · Stale'}
              </>
            ) : (
              'Not observed'
            )}
          </dd>
        </div>
        <div>
          <dt>Usage</dt>
          <dd>
            {size(resource.measure_bytes)}
            {resource.measure_at && (
              <>
                {' '}
                · measured <span title={resource.measure_at}>{age(resource.measure_at, now)}</span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Next action</dt>
          <dd>
            {action}
            {resource.receipt_boundary === 'after_start' &&
              resource.custody === 'exact' &&
              ' · Receipt after start'}
          </dd>
        </div>
      </dl>
    </li>
  );
}

type Filters = {
  item_id: string;
  run_id: string;
  kind: '' | RegisterKind;
  state: '' | RegisterState;
};
function readFilters(params: URLSearchParams): Filters {
  const kind = params.get('kind');
  const state = params.get('state');
  return {
    item_id: params.get('item_id') ?? '',
    run_id: params.get('run_id') ?? '',
    kind: REGISTER_KINDS.find((k) => k === kind) ?? '',
    state: REGISTER_STATES.find((s) => s === state) ?? '',
  };
}

function RegisterFilters({
  initial,
  onApply,
}: {
  initial: Filters;
  onApply: (filters: Filters) => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <form
      className="register-filters"
      onSubmit={(event) => {
        event.preventDefault();
        onApply(draft);
      }}
    >
      <label>
        Ticket
        <input
          value={draft.item_id}
          onChange={(event) => setDraft({ ...draft, item_id: event.target.value })}
        />
      </label>
      <label>
        Run
        <input
          value={draft.run_id}
          onChange={(event) => setDraft({ ...draft, run_id: event.target.value })}
        />
      </label>
      <label>
        Kind
        <select
          value={draft.kind}
          onChange={(event) => setDraft({ ...draft, kind: event.target.value as Filters['kind'] })}
        >
          <option value="">All kinds</option>
          {REGISTER_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KINDS[kind]}
            </option>
          ))}
        </select>
      </label>
      <label>
        State
        <select
          value={draft.state}
          onChange={(event) =>
            setDraft({ ...draft, state: event.target.value as Filters['state'] })
          }
        >
          <option value="">All states</option>
          {REGISTER_STATES.map((state) => (
            <option key={state} value={state}>
              {STATES[state]}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit">Apply filters</Button>
      <Button
        type="button"
        onClick={() => {
          setDraft(readFilters(new URLSearchParams()));
          onApply(readFilters(new URLSearchParams()));
        }}
      >
        Clear
      </Button>
    </form>
  );
}

/** Global, read-only inventory; it never treats absent host evidence as a clean scan. */
export function ResourceRegister() {
  useBreadcrumb({
    crumbs: [
      { kind: 'link', text: 'Agents', to: paths.agents() },
      { kind: 'current', text: 'Resource register' },
    ],
    serviceWide: true,
  });
  const [params, setParams] = useSearchParams();
  const applied = readFilters(params);
  const filterKey = params.toString();
  const result = useInfiniteQuery({
    queryKey: ['resource-register', applied],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const page = await apiClient['resourceRegister.list']({
        query: {
          ...(applied.item_id ? { item_id: applied.item_id } : {}),
          ...(applied.run_id ? { run_id: applied.run_id } : {}),
          ...(applied.kind ? { kind: applied.kind } : {}),
          ...(applied.state ? { state: applied.state } : {}),
          limit: 100,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      });
      return { ...page, fetchedAt: Date.now() };
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    refetchInterval: 30_000,
  });
  const coverage = useQuery({
    queryKey: ['resource-register', 'coverage'],
    queryFn: readCoverage,
    refetchInterval: 30_000,
  });
  const resources = result.data?.pages.flatMap((page) => page.rows) ?? [];
  const coverageRows = coverage.data?.rows ?? [];
  return (
    <div className="resource-register" data-resource-register>
      <h1>Resource register</h1>
      <RegisterFilters
        key={filterKey}
        initial={applied}
        onApply={(filters) => {
          const next = new URLSearchParams();
          for (const [key, value] of Object.entries(filters))
            if (value.trim()) next.set(key, value.trim());
          setParams(next);
        }}
      />
      <section className="register-coverage" aria-label="Unmanaged creation coverage">
        <h2>Unmanaged creation coverage</h2>
        {coverageRows.length === 0 && (
          <p role="status">Unmanaged creation coverage: not reported yet</p>
        )}
        {coverage.isError && (
          <p role="alert">
            Coverage check unavailable.{' '}
            <Button type="button" onClick={() => void coverage.refetch()}>
              Retry
            </Button>
          </p>
        )}
        {coverageRows.length > 0 && (
          <ul>
            {coverageRows.map((row) => (
              <li key={`${row.kind}-${row.source}`} data-coverage-row={`${row.kind}-${row.source}`}>
                <strong>{KINDS[row.kind] ?? 'Other'}</strong> ·{' '}
                {COVERAGE_SOURCES[row.source] ?? 'Unknown source'} ·{' '}
                {row.held ? 'Held' : 'Observed'} ·{' '}
                {row.complete ? 'Complete scan' : 'Incomplete scan'} · {row.unmatched_count}{' '}
                unmatched ·{' '}
                <span title={row.observed_at}>
                  {age(row.observed_at, coverage.data?.fetchedAt ?? 0)}
                </span>{' '}
                · Next: {row.next_actor === 'coordinator' ? 'Coordinator' : 'Producer'}
              </li>
            ))}
          </ul>
        )}
      </section>
      {result.isPending && <Skeleton lines={4} label="Loading resources" />}
      {result.isError && !result.data && (
        <p role="alert">
          The resource register could not load.{' '}
          <Button type="button" onClick={() => void result.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {result.data && (
        <>
          {resources.length === 0 ? (
            <p>No resources match these filters.</p>
          ) : (
            <ul className="register-list">
              {resources.map((r) => (
                <ResourceRow key={r.id} resource={r} now={result.data.pages[0]?.fetchedAt ?? 0} />
              ))}
            </ul>
          )}
          {result.hasNextPage && (
            <Button
              type="button"
              disabled={result.isFetchingNextPage}
              onClick={() => void result.fetchNextPage()}
            >
              {result.isFetchingNextPage ? 'Loading more…' : 'Load more resources'}
            </Button>
          )}
          {result.isFetchNextPageError && (
            <p role="alert">
              More resources could not load.{' '}
              <Button type="button" onClick={() => void result.fetchNextPage()}>
                Retry
              </Button>
            </p>
          )}
        </>
      )}
    </div>
  );
}
