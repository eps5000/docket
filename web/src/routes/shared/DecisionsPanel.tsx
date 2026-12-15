import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  GRANT_ROLE,
  LIMITS,
  type DecisionPlace,
  type DecisionRecord,
  type GrantHistoryRow,
  type OwnerGrant,
} from '@docket/shared';
import { Button, Callout, DecisionRow, EmptyState, Section } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showErrorToast } from '../../lib/undo';
import { HelpLink } from '../../help/HelpLink';
import { openToChange } from '../questions/openQuestions';

/** Where a Decisions section sits (UI_SPEC §6.3.5), and what it can scope a new record to. */
export type DecisionsPlace =
  | { kind: 'ticket'; project: string; id: string; epic: { id: string; title: string } | null }
  | { kind: 'epic'; project: string; id: string; title: string }
  | { kind: 'label'; project: string; name: string }
  | { kind: 'project'; project: string; name: string }
  /** DKT-570: the decisions for every project, on a project's Decisions page. */
  | { kind: 'all'; project: string };

interface Scope {
  kind: DecisionPlace;
  id?: string;
}

const scopeKey = (s: Scope) =>
  s.kind === 'project' || s.kind === 'all' ? s.kind : `${s.kind}:${s.id ?? ''}`;

/** Every project, and a project, apply to an item without being its own: one line each. */
const appliesFromAbove = (d: DecisionRecord) =>
  d.scope.kind === 'project' || d.scope.kind === 'all';

/** The scopes a new record can take here: on a ticket, this item, its epic or the project. */
function scopeOptions(place: DecisionsPlace): { scope: Scope; label: string }[] {
  switch (place.kind) {
    case 'ticket':
      return [
        { scope: { kind: 'item', id: place.id }, label: 'This item' },
        ...(place.epic
          ? [
              {
                scope: { kind: 'epic' as const, id: place.epic.id },
                label: `◆ ${place.epic.title}`,
              },
            ]
          : []),
        { scope: { kind: 'project' }, label: 'Project' },
      ];
    case 'epic':
      return [{ scope: { kind: 'epic', id: place.id }, label: `◆ ${place.title}` }];
    case 'label':
      return [{ scope: { kind: 'label', id: place.name }, label: `#${place.name}` }];
    case 'project':
      return [{ scope: { kind: 'project' }, label: 'Project' }];
    case 'all':
      return [{ scope: { kind: 'all' }, label: 'Every project' }];
  }
}

/** The scope chip on ticket and epic Details, where records are inherited. */
function scopeChip(d: DecisionRecord, place: DecisionsPlace): string | undefined {
  if (place.kind === 'epic') {
    if (d.scope.kind === 'item') return d.scope.id ?? 'A ticket';
    return d.scope.kind === 'label' ? `#${d.scope.id}` : 'This epic';
  }
  if (place.kind !== 'ticket') return undefined;
  switch (d.scope.kind) {
    case 'project':
      return 'Project';
    case 'epic':
      return `◆ ${place.epic && place.epic.id === d.scope.id ? place.epic.title : d.scope.id}`;
    case 'label':
      return `#${d.scope.id}`;
    case 'item':
      return 'This item';
  }
}

export const WITHDRAWN_DEFAULT = 'Withdrawn by the owner.';

/** "3 project decisions also apply" (decision 38). */
export const alsoApplyText = (n: number) =>
  n === 1 ? '1 project decision also applies' : `${n} project decisions also apply`;

/** "2 decisions for every project also apply" (DKT-570). */
export const everyProjectText = (n: number) =>
  n === 1
    ? '1 decision for every project also applies'
    : `${n} decisions for every project also apply`;

/** The id of the *Every project* section on a project's Decisions page. */
export const EVERY_PROJECT_SECTION = 'every-project';

/**
 * A Decisions section (UI_SPEC §6.3.5): header "Decisions" with "n in scope ·
 * n by agents" and *+ Record a decision*; the inline record form; one
 * `DecisionRow` per active record (owner first, then newest, as the server
 * orders them), with *Confirm*, *Supersede* and *Withdraw…*; and *Show
 * withdrawn and superseded*. Every owner action toasts with Undo.
 *
 * Decision 38 (B44): on a ticket or an epic, project records aren't listed;
 * one line, "N project decisions also apply · View", links to the project
 * Decisions page instead (shown when N > 0). The counts and *Show withdrawn
 * and superseded* cover what's listed.
 */
export function DecisionsPanel({
  place,
  records: all,
  hideWhenEmpty = false,
  emptyText = 'No decisions recorded. Agents record conventions and choices here; yours are authoritative.',
  alwaysOpen = false,
  revealInactive = false,
  more,
  title = 'Decisions',
  sectionKey = 'decisions',
  anchor,
}: {
  place: DecisionsPlace;
  /** Active and inactive records, owner first then newest. */
  records: readonly DecisionRecord[];
  hideWhenEmpty?: boolean;
  /** What an empty list says (the project page's *Needs your review* filter has its own). */
  emptyText?: string;
  /** The section is the page's content (the project Decisions page): it can't be collapsed. */
  alwaysOpen?: boolean;
  /** Start with withdrawn and superseded shown (a link to one that no longer applies). */
  revealInactive?: boolean;
  /** Label-page cursor paging; the loaded rows are not the full count while more is available. */
  more?: { hasNext: boolean; loading: boolean; failed: boolean; onLoad: () => void };
  /** The section's heading and key, when a page has two (the project page's *Every project*). */
  title?: string;
  sectionKey?: string;
  /** The section's id, for a link to it (`#every-project`). */
  anchor?: string;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<FormState | null>(null);
  const [showInactive, setShowInactive] = useState(revealInactive);
  const [grantSource, setGrantSource] = useState<DecisionRecord | null>(null);
  const itemId = place.kind === 'ticket' || place.kind === 'epic' ? place.id : null;
  const grants = useQuery({
    queryKey: [...queryKeys.all, 'grants', itemId],
    queryFn: () => apiClient['grants.list']({ query: { item_id: itemId! } }),
    enabled: itemId !== null,
  });
  const history = useInfiniteQuery({
    queryKey: [...queryKeys.all, 'grantHistory', itemId],
    queryFn: ({ pageParam }) =>
      apiClient['grants.history']({ query: { item_id: itemId!, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: itemId !== null,
  });
  const historyRows = history.data?.pages.flatMap((page) => page.grants) ?? [];
  const recordButtonId = useId();
  const focusRecordButton = () => document.getElementById(recordButtonId)?.focus();
  /** Close the form and put focus back on *+ Record a decision* (the form held it). */
  const closeForm = () => {
    setForm(null);
    requestAnimationFrame(focusRecordButton);
  };
  // Decision 38: a ticket or epic lists its own scopes; project records are one line, and so
  // are the decisions for every project (DKT-570).
  const inherits = place.kind === 'ticket' || place.kind === 'epic';
  const inScope = inherits ? all.filter((d) => !appliesFromAbove(d)) : all;
  const alsoApply = inherits
    ? all.filter((d) => d.scope.kind === 'project' && d.status === 'active').length
    : 0;
  const everyProject = inherits
    ? all.filter((d) => d.scope.kind === 'all' && d.status === 'active').length
    : 0;
  // DKT-570: an epic also shows the decisions its owner's answers wrote on its tickets, by ticket.
  const onTicket = (d: DecisionRecord) =>
    place.kind === 'epic' && d.scope.kind === 'item' && d.scope.id !== place.id;
  const records = inScope.filter((d) => !onTicket(d));
  const ticketAnswers = inScope.filter((d) => onTicket(d) && d.status === 'active');
  const byTicket = [...new Set(ticketAnswers.map((d) => d.scope.id ?? ''))].map(
    (ticket) => [ticket, ticketAnswers.filter((d) => d.scope.id === ticket)] as const,
  );
  const active = records.filter((d) => d.status === 'active');
  const inactive = records.filter((d) => d.status !== 'active');
  if (
    hideWhenEmpty &&
    active.length === 0 &&
    alsoApply === 0 &&
    everyProject === 0 &&
    !form &&
    !grantSource &&
    !grants.data?.grants.length &&
    !grants.isError &&
    !historyRows.length &&
    !history.isError
  )
    return null;
  const byAgents = active.filter((d) => d.authority === 'agent').length;
  const options = scopeOptions(place);

  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.all });
  const act = async <T extends { mutation_id: string; warnings?: string[] }>(
    fn: () => Promise<T>,
    success: string,
  ): Promise<T | null> => {
    try {
      return await runOwnerMutation(fn, { success, refetch: [queryKeys.all] });
    } catch (err) {
      showErrorToast(err, 'That didn’t work. Try again.');
      return null;
    } finally {
      await refresh();
    }
  };

  const confirm = (d: DecisionRecord) =>
    act(
      () =>
        apiClient['decisions.confirm']({
          params: { id: d.id },
          body: { expected_version: d.version },
        }),
      `Confirmed “${d.title}”. It is now an owner decision.`,
    );
  // The row's buttons go away with it: focus moves to *+ Record a decision*.
  const withdraw = (d: DecisionRecord, reason: string) => {
    focusRecordButton();
    return act(
      () =>
        apiClient['decisions.withdraw']({
          params: { id: d.id },
          body: { reason: reason || WITHDRAWN_DEFAULT, expected_version: d.version },
        }),
      `Withdrew “${d.title}”.`,
    );
  };
  const setBuild = (d: DecisionRecord, ticketId: string | null, kind: 'code' | 'agent_file') =>
    act(
      () =>
        apiClient['decisions.setBuild']({
          params: { id: d.id },
          body: {
            building_ticket_id: ticketId,
            ...(ticketId ? { build_kind: kind } : {}),
            expected_version: d.version,
          },
        }),
      ticketId
        ? `Linked “${d.title}” to ${ticketId}.`
        : `Cleared the building ticket for “${d.title}”.`,
    );

  const changeAnswer = async (question: { id: string; item_id: string }) => {
    if (!(await openToChange(question.item_id, question.id)))
      showErrorToast('That answer can’t be opened now. Reload the page and try again.');
  };

  const rows = (list: readonly DecisionRecord[]) =>
    list.map((d) => (
      <DecisionRow
        key={d.id}
        record={d}
        canAct
        scopeLabel={scopeChip(d, place)}
        onConfirm={() => void confirm(d)}
        onWithdraw={(reason) => void withdraw(d, reason)}
        onSupersede={() =>
          setForm({
            title: d.title,
            decision: d.decision_md,
            rationale: d.rationale_md ?? '',
            scope: { kind: d.scope.kind, id: d.scope.id ?? undefined },
            supersedes: d,
            building_ticket_id: d.building_ticket_id ?? '',
            build_kind: d.build_kind ?? 'code',
          })
        }
        onGrant={
          d.scope.kind === 'label' || d.scope.kind === 'all' ? undefined : () => setGrantSource(d)
        }
        onSetBuild={(ticketId, kind) => void setBuild(d, ticketId, kind)}
        onChangeAnswer={(question) => void changeAnswer(question)}
      />
    ));

  return (
    <Section
      sectionKey={sectionKey}
      id={anchor}
      alwaysOpen={alwaysOpen}
      title={title}
      summary={`${active.length} ${more?.hasNext ? 'shown' : 'in scope'} · ${byAgents} by agents`}
      extraHead={
        <>
          <Button
            id={recordButtonId}
            variant="ghost"
            size="sm"
            aria-expanded={form !== null}
            onClick={() =>
              setForm(
                form ? null : { title: '', decision: '', rationale: '', scope: options[0]!.scope },
              )
            }
          >
            + Record a decision
          </Button>
          <HelpLink anchor="decisions.section" />
        </>
      }
    >
      {form && (
        <RecordForm
          key={form.supersedes?.id ?? 'new'}
          initial={form}
          options={
            form.supersedes && !options.some((o) => scopeKey(o.scope) === scopeKey(form.scope))
              ? [{ scope: form.scope, label: scopeLabelOf(form.scope) }, ...options]
              : options
          }
          onCancel={closeForm}
          onSave={async (value) => {
            const result = await act(
              () =>
                apiClient['decisions.create']({
                  body: {
                    // A decision for every project is superseded from the project that has it.
                    project: form.supersedes?.project ?? place.project,
                    scope:
                      value.scope.kind === 'project' || value.scope.kind === 'all'
                        ? { kind: value.scope.kind }
                        : value.scope,
                    title: value.title,
                    decision: value.decision,
                    ...(value.rationale ? { rationale: value.rationale } : {}),
                    ...(form.supersedes ? { supersedes: form.supersedes.id } : {}),
                    ...(value.building_ticket_id
                      ? {
                          building_ticket_id: value.building_ticket_id,
                          build_kind: value.build_kind ?? 'code',
                        }
                      : {}),
                  },
                }),
              form.supersedes
                ? `Recorded “${value.title}”. “${form.supersedes.title}” is superseded.`
                : `Recorded “${value.title}”.`,
            );
            if (result) closeForm();
          }}
        />
      )}
      {grantSource && (
        <GrantForm
          key={`${grantSource.id}:${grantSource.version}`}
          source={grantSource}
          onCancel={() => setGrantSource(null)}
          onConfirmed={() => {
            setGrantSource(null);
            void refresh();
          }}
        />
      )}
      {itemId && grants.isPending && <p className="src">Loading typed grants…</p>}
      {itemId && grants.isError && (
        <Callout tone="warn">Typed grants unavailable. Refresh to try again.</Callout>
      )}
      {grants.data && grants.data.grants.length > 0 && (
        <div role="group" aria-label="Typed grants" className="stack1">
          <h3>Typed grants</h3>
          {grants.data.grants.map((grant) => (
            <GrantRow key={grant.id} grant={grant} />
          ))}
        </div>
      )}
      {itemId && history.isPending && <p className="src">Loading grant history…</p>}
      {itemId && history.isError && (
        <Callout tone="warn">Grant history unavailable. Refresh to try again.</Callout>
      )}
      {itemId && history.isSuccess && historyRows.length > 0 && (
        <div className="stack1" role="group" aria-label="Grant history">
          <h3>Grant history</h3>
          <p className="src">
            Confirmed grants and their current state. A proposed grant is not saved until you
            confirm it.
          </p>
          <ul className="stack1">
            {historyRows.map((row) => (
              <GrantHistoryView key={row.id} row={row} />
            ))}
          </ul>
          {history.hasNextPage && (
            <Button
              variant="ghost"
              size="sm"
              disabled={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              {history.isFetchingNextPage ? 'Loading older grants…' : 'Load older grants'}
            </Button>
          )}
        </div>
      )}
      {active.length === 0 && !form
        ? alsoApply === 0 &&
          everyProject === 0 &&
          byTicket.length === 0 && (
            <EmptyState text={more?.hasNext ? 'No active decisions shown yet.' : emptyText} />
          )
        : rows(active)}
      {byTicket.length > 0 && (
        <div className="stack1 dectickets" role="group" aria-label="Decisions on its tickets">
          <h4>On its tickets</h4>
          {byTicket.map(([ticket, list]) => (
            <div key={ticket} className="stack1 dectk" role="group" aria-label={ticket}>
              <h5>
                <Link to={paths.item(ticket, 'details')}>{ticket}</Link>
              </h5>
              {rows(list)}
            </div>
          ))}
        </div>
      )}
      {alsoApply > 0 && (
        <p className="src decalso" data-also-apply={alsoApply}>
          {alsoApplyText(alsoApply)} ·{' '}
          <Link
            to={paths.projectDecisions(place.project)}
            aria-label={`View ${place.project} project decisions`}
          >
            View
          </Link>
        </p>
      )}
      {everyProject > 0 && (
        <p className="src decalso" data-every-project={everyProject}>
          {everyProjectText(everyProject)} ·{' '}
          <Link
            to={`${paths.projectDecisions(place.project)}#${EVERY_PROJECT_SECTION}`}
            aria-label="View the decisions for every project"
          >
            View
          </Link>
        </p>
      )}
      {inactive.length > 0 && (
        <div className="row" style={{ marginTop: 8 }}>
          <Button
            data-decision-inactive-toggle
            variant="ghost"
            size="sm"
            aria-pressed={showInactive}
            onClick={() => setShowInactive(!showInactive)}
          >
            {showInactive ? 'Hide' : 'Show'} retired, withdrawn and superseded ({inactive.length}
            {more?.hasNext ? ' shown' : ''})
          </Button>
        </div>
      )}
      {showInactive && rows(inactive)}
      {more?.hasNext && (
        <div className="row" style={{ marginTop: 8 }}>
          <Button
            data-decision-load-more
            variant="ghost"
            size="sm"
            aria-disabled={more.loading || more.failed || undefined}
            aria-busy={more.loading || undefined}
            onClick={() => {
              if (!more.loading && !more.failed) more.onLoad();
            }}
          >
            Load more decisions
          </Button>
        </div>
      )}
      {more?.failed && (
        <Callout tone="warn" role="alert">
          More decisions could not load.{' '}
          <Button
            aria-disabled={more.loading || undefined}
            onClick={() => {
              if (!more.loading) more.onLoad();
            }}
          >
            Retry
          </Button>
        </Callout>
      )}
    </Section>
  );
}

function GrantHistoryView({ row }: { row: GrantHistoryRow }) {
  const reason = {
    current: 'Current',
    superseded: 'Superseded',
    withdrawn: 'Withdrawn',
    expired: 'Expired',
    source_changed: 'Source changed; grant no longer applies',
  }[row.reason];
  return (
    <li className="decrow" data-grant-history={row.id}>
      <b>
        {row.id} · version {row.version} · {row.status.replace('_', ' ')}
      </b>
      <p className="src">
        Reason: {reason} · {row.uses_taken} of {row.max_uses} uses · expires{' '}
        <time dateTime={row.expires_at}>{new Date(row.expires_at).toLocaleString()}</time>
      </p>
      <p className="src">
        Scope: {row.scope.kind}
        {row.scope.id ? ` ${row.scope.id}` : ''} · Source: {row.source_kind} {row.source_ref}, event{' '}
        {row.source_event_seq}, version {row.source_version}
      </p>
      {row.supersedes_id && <p className="src">Supersedes {row.supersedes_id}</p>}
    </li>
  );
}

function scopeLabelOf(s: Scope): string {
  if (s.kind === 'project') return 'Project';
  if (s.kind === 'all') return 'Every project';
  if (s.kind === 'label') return `#${s.id ?? ''}`;
  if (s.kind === 'epic') return `◆ ${s.id ?? ''}`;
  return s.id ?? 'This item';
}

interface FormState {
  title: string;
  decision: string;
  rationale: string;
  scope: Scope;
  supersedes?: DecisionRecord;
  building_ticket_id?: string;
  build_kind?: 'code' | 'agent_file';
}

/**
 * The record form (UI_SPEC §6.3.5), inline under the header: Title
 * (required, ≤ 120), Decision (required, Markdown, ≤ 4,000), Why
 * (optional), Scope (preset to where you are). *Save* and *Cancel*.
 */
function RecordForm({
  initial,
  options,
  onSave,
  onCancel,
}: {
  initial: FormState;
  options: { scope: Scope; label: string }[];
  onSave: (value: FormState) => Promise<void>;
  onCancel: () => void;
}) {
  const ids = { title: useId(), decision: useId(), why: useId(), scope: useId(), build: useId() };
  const [title, setTitle] = useState(initial.title);
  const [decision, setDecision] = useState(initial.decision);
  const [rationale, setRationale] = useState(initial.rationale);
  const [scope, setScope] = useState(scopeKey(initial.scope));
  const [buildingTicket, setBuildingTicket] = useState(initial.building_ticket_id ?? '');
  const [buildKind, setBuildKind] = useState<'code' | 'agent_file'>(initial.build_kind ?? 'code');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const chosen = options.find((o) => scopeKey(o.scope) === scope) ?? options[0]!;
  const submit = async () => {
    if (!title.trim() || !decision.trim()) {
      setError(!title.trim() ? 'Title is required.' : 'Decision is required.');
      (!title.trim() ? titleRef.current : document.getElementById(ids.decision))?.focus();
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave({
        title: title.trim(),
        decision: decision.trim(),
        rationale: rationale.trim(),
        scope: chosen.scope,
        building_ticket_id: buildingTicket.trim(),
        build_kind: buildKind,
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="decform"
      data-decision-form
      aria-label={
        initial.supersedes ? `Supersede ${initial.supersedes.title}` : 'Record a decision'
      }
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      {initial.supersedes && (
        <Callout tone="info">
          Saving supersedes “{initial.supersedes.title}”. It stays readable in history.
        </Callout>
      )}
      <label className="f" htmlFor={ids.title} style={{ marginTop: 0 }}>
        Title <b className="req">(required)</b>
      </label>
      <input
        id={ids.title}
        ref={titleRef}
        className="input"
        maxLength={LIMITS.decision_title}
        value={title}
        autoFocus
        aria-invalid={error === 'Title is required.' || undefined}
        onChange={(e) => setTitle(e.target.value)}
      />
      <label className="f" htmlFor={ids.decision}>
        Decision <b className="req">(required)</b> <span className="src">Markdown</span>
      </label>
      <textarea
        id={ids.decision}
        rows={3}
        maxLength={LIMITS.decision_md}
        value={decision}
        aria-invalid={error === 'Decision is required.' || undefined}
        onChange={(e) => setDecision(e.target.value)}
      />
      <label className="f" htmlFor={ids.why}>
        Why <span className="src">(optional)</span>
      </label>
      <textarea
        id={ids.why}
        rows={2}
        maxLength={LIMITS.rationale_md}
        value={rationale}
        onChange={(e) => setRationale(e.target.value)}
      />
      <label className="f" htmlFor={ids.build}>
        Building ticket <span className="src">(optional; leave empty for a lasting decision)</span>
      </label>
      <input
        id={ids.build}
        className="input"
        value={buildingTicket}
        placeholder="DKT-123"
        onChange={(e) => setBuildingTicket(e.target.value)}
      />
      {buildingTicket.trim() && (
        <select
          className="input"
          aria-label="Build kind"
          value={buildKind}
          onChange={(e) => setBuildKind(e.target.value as 'code' | 'agent_file')}
        >
          <option value="code">Code</option>
          <option value="agent_file">Agent file</option>
        </select>
      )}
      {options.length > 1 ? (
        <>
          <label className="f" htmlFor={ids.scope}>
            Scope
          </label>
          <select
            id={ids.scope}
            value={scopeKey(chosen.scope)}
            onChange={(e) => setScope(e.target.value)}
          >
            {options.map((o) => (
              <option key={scopeKey(o.scope)} value={scopeKey(o.scope)}>
                {o.label}
              </option>
            ))}
          </select>
        </>
      ) : (
        <div className="row" style={{ gap: 6, marginTop: 10 }}>
          <span className="f" style={{ margin: 0 }}>
            Scope
          </span>
          <span className="src" data-scope>
            {chosen.label}
          </span>
        </div>
      )}
      {error && (
        <div className="field-err" role="alert">
          {error}
        </div>
      )}
      <div className="row" style={{ gap: 6, marginTop: 10, justifyContent: 'flex-end' }}>
        <Button size="sm" type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={saving}>
          Save
        </Button>
      </div>
    </form>
  );
}

const grantLines = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function GrantForm({
  source,
  onCancel,
  onConfirmed,
}: {
  source: DecisionRecord;
  onCancel: () => void;
  onConfirmed: () => void;
}) {
  const [operation, setOperation] = useState('');
  const [target, setTarget] = useState('');
  const [environment, setEnvironment] = useState('');
  const role = GRANT_ROLE;
  const [outcome, setOutcome] = useState('');
  const [descendants, setDescendants] = useState('');
  const [redLines, setRedLines] = useState('');
  const [delegated, setDelegated] = useState('');
  const [ownerOnly, setOwnerOnly] = useState('');
  const [maxUses, setMaxUses] = useState(1);
  const [expires, setExpires] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const scope =
    source.scope.kind === 'label'
      ? null
      : { kind: source.scope.kind as 'item' | 'epic' | 'project', id: source.scope.id };
  const redLineRows = grantLines(redLines).map((line) => {
    const [operation, target, environment] = line.split('|').map((part) => part.trim());
    return {
      operation: operation ?? '',
      ...(target ? { target } : {}),
      ...(environment ? { environment } : {}),
    };
  });
  const expiry = expires ? new Date(expires) : null;
  const valid = Boolean(
    scope &&
    source.authority === 'owner' &&
    source.status === 'active' &&
    source.source_event_seq != null &&
    operation.trim() &&
    target.trim() &&
    environment.trim() &&
    outcome.trim() &&
    Number.isInteger(maxUses) &&
    maxUses > 0 &&
    maxUses <= 100 &&
    expiry &&
    !Number.isNaN(expiry.getTime()) &&
    redLineRows.every((line) => line.operation),
  );
  const confirm = async () => {
    if (!valid || !scope || !expiry || source.source_event_seq == null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await runOwnerMutation(
        () =>
          apiClient['grants.confirm']({
            body: {
              project: source.project,
              scope: { kind: scope.kind, id: scope.id },
              descendants: grantLines(descendants),
              source_event_seq: source.source_event_seq!,
              source_version: source.version,
              source_ref: source.id,
              source_kind: 'decision',
              operation: operation.trim(),
              target: target.trim(),
              environment: environment.trim(),
              role,
              required_outcome: outcome.trim(),
              red_lines: redLineRows,
              delegated_choices: grantLines(delegated),
              owner_only_choices: grantLines(ownerOnly),
              max_uses: maxUses,
              expires_at: expiry.toISOString(),
              supersedes_id: null,
            },
          }),
        {
          success: 'Confirmed typed grant. Action-time checks still apply.',
          refetch: [queryKeys.all],
        },
      );
      if (result) onConfirmed();
      else {
        setReview(false);
        setError('Source changed. Read it again.');
      }
    } catch (err) {
      setReview(false);
      setError(err instanceof Error ? err.message : 'The source changed. Review it again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="decform"
      aria-labelledby={headingId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (review) void confirm();
        else if (valid) setReview(true);
        else setError('Complete every exact field and choose a valid expiry.');
      }}
    >
      <h3 id={headingId}>Prepare a typed grant</h3>
      <p className="src">Proposed grant · no authority until you confirm it.</p>
      <p>
        Source: {source.title} · event {source.source_event_seq ?? 'unavailable'} · version{' '}
        {source.version}
      </p>
      {!valid && source.source_event_seq == null && (
        <Callout tone="warn">
          Source unavailable. Confirm the owner decision and reload before preparing a grant.
        </Callout>
      )}
      {review ? (
        <div role="group" aria-label="Review typed grant">
          <p>
            Source event {source.source_event_seq} · source version {source.version} · decision{' '}
            {source.id}
          </p>
          <p>
            Operation: {operation.trim()} · Target: {target.trim()} · Environment:{' '}
            {environment.trim()} · Role: {role}
          </p>
          <p>
            Scope: {scope?.kind} {scope?.id} · Descendants:{' '}
            {grantLines(descendants).join(', ') || 'none'}
          </p>
          <p>Required outcome: {outcome.trim()}</p>
          <p>
            Red lines:{' '}
            {redLineRows
              .map((line) =>
                [line.operation, line.target, line.environment].filter(Boolean).join(' / '),
              )
              .join('; ') || 'none'}
          </p>
          <p>Delegated choices: {grantLines(delegated).join('; ') || 'none'}</p>
          <p>Owner-only choices: {grantLines(ownerOnly).join('; ') || 'none'}</p>
          <p>
            Use limit: {maxUses} · Expires: {expiry?.toLocaleString()}
          </p>
          <p>
            This grants only the exact operation and bounded choices above. Every use still needs
            current action-time checks.
          </p>
        </div>
      ) : (
        <div className="stack1">
          <label>
            Exact operation
            <input
              className="input"
              value={operation}
              onChange={(e) => setOperation(e.target.value)}
              required
            />
          </label>
          <label>
            Exact target
            <input
              className="input"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              required
            />
          </label>
          <label>
            Environment
            <input
              className="input"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
              required
            />
          </label>
          <label>
            Role
            <select className="input" defaultValue={GRANT_ROLE}>
              <option value={GRANT_ROLE}>Agent</option>
            </select>
          </label>
          <label>
            Required outcome
            <textarea value={outcome} onChange={(e) => setOutcome(e.target.value)} required />
          </label>
          <label>
            Descendant item IDs (one per line)
            <textarea value={descendants} onChange={(e) => setDescendants(e.target.value)} />
          </label>
          <label>
            Red lines (one per line: operation | target | environment)
            <textarea value={redLines} onChange={(e) => setRedLines(e.target.value)} />
          </label>
          <label>
            Delegated routine choices (one per line)
            <textarea value={delegated} onChange={(e) => setDelegated(e.target.value)} />
          </label>
          <label>
            Owner-only choices (one per line)
            <textarea value={ownerOnly} onChange={(e) => setOwnerOnly(e.target.value)} />
          </label>
          <label>
            Use limit
            <input
              className="input"
              type="number"
              min={1}
              max={100}
              value={maxUses}
              onChange={(e) => setMaxUses(Number(e.target.value))}
              required
            />
          </label>
          <label>
            Expiry
            <input
              className="input"
              type="datetime-local"
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
              required
            />
          </label>
        </div>
      )}
      {error && (
        <div role="alert">
          <Callout tone="warn">{error}</Callout>
        </div>
      )}
      <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 6 }}>
        <Button type="button" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        {review && (
          <Button type="button" size="sm" onClick={() => setReview(false)}>
            Edit grant
          </Button>
        )}
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          {review ? 'Confirm typed grant' : 'Review typed grant'}
        </Button>
      </div>
    </form>
  );
}

function GrantRow({ grant }: { grant: OwnerGrant }) {
  const status = grant.status[0]!.toUpperCase() + grant.status.slice(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="decrow" data-grant={grant.id}>
      <div className="row wrap">
        <b>{grant.operation}</b>
        <span className="src">
          {status} · {grant.id} v{grant.version}
        </span>
      </div>
      <p>
        Target: {grant.target} · Environment: {grant.environment} · Role: {grant.role}
      </p>
      <p>
        Source: {grant.source_kind} {grant.source_ref} · event {grant.source_event_seq} · version{' '}
        {grant.source_version}
      </p>
      <p>
        Scope: {grant.scope.kind} {grant.scope.id} · Descendants:{' '}
        {grant.descendants.join(', ') || 'none'}
      </p>
      <p>Required outcome: {grant.required_outcome}</p>
      <p>
        Red lines:{' '}
        {grant.red_lines
          .map((line) =>
            [line.operation, line.target, line.environment].filter(Boolean).join(' / '),
          )
          .join('; ') || 'none'}
      </p>
      <p>
        Delegated choices: {grant.delegated_choices.join('; ') || 'none'} · Owner-only:{' '}
        {grant.owner_only_choices.join('; ') || 'none'}
      </p>
      <p>
        Uses: {grant.uses_taken} of {grant.max_uses} · Expiry:{' '}
        {new Date(grant.expires_at).toLocaleString()}
      </p>
      {grant.supersedes_id && <p>Supersedes {grant.supersedes_id}</p>}
      {grant.status === 'active' && (
        <Button
          size="sm"
          variant="danger-text"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await runOwnerMutation(
                () =>
                  apiClient['grants.withdraw']({
                    params: { id: grant.id },
                    body: { expected_version: grant.version },
                  }),
                { success: 'Withdrew typed grant.', refetch: [queryKeys.all] },
              );
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not withdraw grant.');
            } finally {
              setBusy(false);
            }
          }}
        >
          Withdraw grant
        </Button>
      )}
      {error && <Callout tone="warn">{error}</Callout>}
    </div>
  );
}
