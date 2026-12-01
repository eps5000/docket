import { useId, useState } from 'react';
import { Link } from 'react-router';
import type { EpicPlanning as Planning, ItemDetailResponse, WorkStepState } from '@docket/shared';
import { Button, Section } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatAge, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { DocumentList } from './details/DocumentsSection';

/** The owner's note to the producer, as the route allows (shared PLANNING_NOTE_MAX). */
const NOTE_MAX = 500;

const STEP_WORDS: Record<WorkStepState, string> = {
  done: 'Done',
  current: 'Current',
  todo: 'To do',
  blocked: 'Blocked',
  skipped: 'Skipped',
};

/**
 * The epic's Planning section (DKT-153; UI_SPEC §6.3 Planning; BUILD_SPEC
 * §5.51), first on its Details tab. Unplanned: "This epic hasn't been planned
 * yet." with *Start planning* and an optional note for the producer.
 * Requested: who asked and when, "waiting for a producer", and *Withdraw*.
 * Then: who leads the planning, the planning documents with versions, the
 * epic's own work steps, the latest readiness result recorded on the epic and
 * "n of N tickets Ready". Starting planning records a request; Docket starts
 * no agent. Words, never colour alone.
 */
export function EpicPlanning({ data }: { data: ItemDetailResponse }) {
  const planning = data.epic_planning;
  if (!planning) return null;
  return (
    <Section sectionKey="epic-planning" title="Planning" summary={summaryText(data, planning)}>
      <div className="epicplan" data-epic-planning={planning.state}>
        <RequestBlock data={data} planning={planning} />
        <PlanningBody data={data} planning={planning} />
      </div>
    </Section>
  );
}

function summaryText(data: ItemDetailResponse, p: Planning): string {
  const ready = `${p.tickets.ready} of ${p.tickets.total} tickets Ready`;
  switch (p.state) {
    case 'unplanned':
      return 'Not planned yet';
    case 'requested':
      return 'Requested · waiting for a producer';
    case 'planning': {
      const lead = data.item.lead;
      return lead ? `${lead.label ?? lead.client} planning · ${ready}` : `In planning · ${ready}`;
    }
    case 'planned':
      return ready;
  }
}

/** The request: Start planning (with a note), or the waiting request with Withdraw, or the pickup. */
function RequestBlock({ data, planning }: { data: ItemDetailResponse; planning: Planning }) {
  const { item } = data;
  const request = planning.request;
  if (request && request.picked_up_by === null) {
    return (
      <div className="epicplan-request" data-planning-request="waiting">
        <p>
          <b>Planning requested</b> by you{' '}
          <span title={isoTitle(request.at)}>{formatAge(request.at)} ago</span>. Waiting for a
          producer to pick it up; Docket doesn’t start one.
        </p>
        {request.note && <p className="src">Your note: {request.note}</p>}
        <WithdrawButton data={data} />
      </div>
    );
  }
  return (
    <>
      {request?.picked_up_by && (
        <p className="src" data-planning-request="picked-up">
          Your planning request was picked up by <b>{request.picked_up_by}</b>
          {request.picked_up_at && (
            <>
              {' '}
              <span title={isoTitle(request.picked_up_at)}>
                {formatAge(request.picked_up_at)} ago
              </span>
            </>
          )}
          .
        </p>
      )}
      {planning.can_request && (
        <StartPlanning data={data} unplanned={planning.state === 'unplanned'} />
      )}
      {!planning.can_request && item.lead && planning.state !== 'planned' && (
        <p className="src" data-planning-lead="">
          {item.lead.label ?? item.lead.client} leads this epic’s planning.
        </p>
      )}
    </>
  );
}

function StartPlanning({ data, unplanned }: { data: ItemDetailResponse; unplanned: boolean }) {
  const { item } = data;
  const noteId = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const res = await runOwnerMutation(
        () =>
          apiClient['items.planningRequest']({
            params: { id: item.id },
            body: {
              expected_version: item.version,
              ...(note.trim() ? { note: note.trim() } : {}),
            },
          }),
        {
          success: `Planning requested for ${item.id}. A producer picks it up.`,
          refetch: [queryKeys.item(item.id)],
        },
      );
      if (res) setNote('');
    } catch (err) {
      showToast(
        err instanceof Error && err.message ? err.message : 'Couldn’t start planning. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="epicplan-request" data-planning-request="none">
      <p>
        {unplanned ? (
          <b>This epic hasn’t been planned yet.</b>
        ) : (
          <b>Nobody is planning this epic now.</b>
        )}{' '}
        Start planning asks a producer to plan it here: a spec, a plan and its tickets. Docket
        records the request; it doesn’t start an agent.
      </p>
      <label htmlFor={noteId} className="src">
        Note for the producer (optional)
      </label>
      <textarea
        id={noteId}
        className="input"
        rows={2}
        value={note}
        maxLength={NOTE_MAX}
        onChange={(e) => setNote(e.target.value)}
        placeholder="e.g. Start with the import flow"
      />
      <div className="row">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void start()}>
          Start planning
        </Button>
      </div>
    </div>
  );
}

function WithdrawButton({ data }: { data: ItemDetailResponse }) {
  const { item } = data;
  const [busy, setBusy] = useState(false);
  const withdraw = async () => {
    setBusy(true);
    try {
      await runOwnerMutation(
        () =>
          apiClient['items.planningWithdraw']({
            params: { id: item.id },
            body: { expected_version: item.version },
          }),
        {
          success: `Withdrew the planning request for ${item.id}.`,
          refetch: [queryKeys.item(item.id)],
        },
      );
    } catch (err) {
      showToast(
        err instanceof Error && err.message ? err.message : 'Couldn’t withdraw. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row">
      <Button size="sm" disabled={busy} onClick={() => void withdraw()}>
        Withdraw
      </Button>
    </div>
  );
}

/** Documents, steps, readiness and ticket readiness: what planning has produced so far. */
function PlanningBody({ data, planning }: { data: ItemDetailResponse; planning: Planning }) {
  const docs = data.item.documents.filter((d) => d.kind === 'planning');
  const steps = data.item.checklist.work;
  const r = planning.readiness;
  if (planning.state === 'unplanned' || planning.state === 'requested') {
    if (docs.length === 0 && steps.length === 0) return null;
  }
  return (
    <>
      <h4 className="epicplan-h">Planning documents</h4>
      {docs.length > 0 ? (
        <DocumentList docs={docs} />
      ) : (
        <p className="src" data-planning-docs="none">
          No planning documents yet.
        </p>
      )}
      <h4 className="epicplan-h">Planning steps</h4>
      {steps.length > 0 ? (
        <ol className="epicplan-steps" data-planning-steps="">
          {steps.map((s) => (
            <li key={s.id} data-step-state={s.state}>
              <span className="src">{STEP_WORDS[s.state]}:</span> {s.text}
            </li>
          ))}
        </ol>
      ) : (
        <p className="src">The producer hasn’t set a plan on the epic yet.</p>
      )}
      <h4 className="epicplan-h">Readiness</h4>
      {r ? (
        <p data-planning-readiness={r.result}>
          {r.result === 'pass' ? 'Passed' : 'Gaps found'} by <b>{r.label}</b>{' '}
          <span title={isoTitle(r.at)}>{formatAge(r.at)} ago</span> for{' '}
          {r.tickets.map((t, i) => (
            <span key={t.id}>
              {i > 0 && ', '}
              <Link to={paths.item(t.id)} className="mono">
                {t.id}
              </Link>{' '}
              v{t.version}
              {!t.current && ' (changed since)'}
            </span>
          ))}
          .
        </p>
      ) : (
        <p className="src" data-planning-readiness="none">
          No readiness check recorded on this epic yet.
        </p>
      )}
      <p data-planning-tickets="">
        <b>
          {planning.tickets.ready} of {planning.tickets.total}
        </b>{' '}
        tickets Ready
      </p>
    </>
  );
}
