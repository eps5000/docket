import { useId, useState } from 'react';
import {
  PLANNING_NOTE_MAX,
  type EpicPlanning as Planning,
  type ItemDetailResponse,
} from '@docket/shared';
import { Button, Section } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatAge, isoTitle } from '../../lib/format';
import { runOwnerMutation, showErrorToast } from '../../lib/undo';
import { answerQuestion } from '../shared/answerQuestion';
import { useSteer } from '../shared/steer';
import { DocumentList } from './details/DocumentsSection';
import { paths } from '../../lib/paths';

const STEP_WORDS: Record<Planning['steps'][number]['state'], string> = {
  done: 'Done',
  current: 'Current',
  todo: 'To do',
  blocked: 'Blocked',
};

/**
 * The epic's Planning section (DKT-153; UI_SPEC §6.3 Planning; BUILD_SPEC
 * §5.52), first on its Details tab. Unplanned: "This epic hasn't been planned
 * yet." with *Start planning* and an optional note for the producer.
 * Requested: who asked and when, "waiting for a producer", and *Withdraw*.
 * Then: who leads the planning, the planning documents with versions, and
 * four fixed, computed steps. The epic's work steps stay on Checklist. Starting
 * planning records a request; Docket starts
 * no agent. Words, never colour alone.
 */
export function EpicPlanning({ data }: { data: ItemDetailResponse }) {
  const planning = data.epic_planning;
  if (!planning) return null;
  const historical = data.item.workflow_state?.flags.planning_historical ?? false;
  return (
    <Section sectionKey="epic-planning" title="Planning" summary={summaryText(data, planning)}>
      <div className="epicplan" data-epic-planning={planning.state}>
        {historical ? (
          <HistoricalPlanning data={data} planning={planning} />
        ) : (
          <>
            <RequestBlock data={data} planning={planning} />
            <PlanningBody data={data} planning={planning} />
          </>
        )}
      </div>
    </Section>
  );
}

function summaryText(data: ItemDetailResponse, p: Planning): string {
  if (data.item.workflow_state?.flags.planning_historical) {
    return data.item.workflow_state.flags.planning_legacy
      ? 'Historical planning'
      : 'Planning complete';
  }
  const ready = `${p.steps.filter((step) => step.state === 'done').length} of 4 planning steps complete`;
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

function HistoricalPlanning({ data, planning }: { data: ItemDetailResponse; planning: Planning }) {
  const docs = data.item.documents.filter((doc) => doc.kind === 'planning');
  const recordedSteps = planning.steps.filter((step) => step.state === 'done');
  const pinned = data.planning_set?.documents ?? [];
  return (
    <div data-planning-history="">
      {data.item.workflow_state?.flags.planning_legacy ? (
        <p className="src">Planned before the workflow model</p>
      ) : (
        <p className="src">The approved planning is recorded below.</p>
      )}
      {planning.request?.picked_up_by && (
        <p className="src" data-planning-request="picked-up">
          Your planning request was picked up by <b>{planning.request.picked_up_by}</b>.
        </p>
      )}
      {data.item.lead && (
        <p className="src" data-planning-lead="">
          {data.item.lead.label ?? data.item.lead.client} leads this epic’s planning.
        </p>
      )}
      {docs.length > 0 && (
        <>
          <h4 className="epicplan-h">Planning documents</h4>
          <DocumentList docs={docs} />
        </>
      )}
      {recordedSteps.length > 0 && (
        <>
          <h4 className="epicplan-h">Recorded planning steps</h4>
          <ol className="epicplan-steps" data-planning-steps="">
            {recordedSteps.map((step) => (
              <li key={step.key} data-planning-step={step.key} data-step-state="done">
                <span className="src">Done:</span> <b>{step.title}</b>
                <span className="src"> · {step.reason ?? step.evidence}</span>
                {step.key === 'verification' && planning.readiness?.result === 'pass' && (
                  <details>
                    <summary>Ticket versions ({planning.readiness.tickets.length})</summary>
                    <ul>
                      {planning.readiness.tickets.map((ticket) => (
                        <li key={ticket.id}>
                          {ticket.id} v{ticket.version}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {pinned.length > 0 && (
        <>
          <h4 className="epicplan-h">Approved planning set</h4>
          <ul className="epicplan-pins" aria-label="Pinned planning versions">
            {pinned.map((doc) => (
              <li key={doc.name}>
                <a
                  href={paths.planningDocument(doc.document_version_id, doc.name)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {doc.name} · {doc.document_version_id}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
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
          producer.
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
      showErrorToast(err, 'Couldn’t start planning. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="epicplan-request" data-planning-request="none">
      <p>
        <b>
          {unplanned ? 'This epic hasn’t been planned yet.' : 'Nobody is planning this epic now.'}
        </b>
      </p>
      <label htmlFor={noteId} className="src">
        Note for the producer (optional)
      </label>
      <textarea
        id={noteId}
        className="input"
        rows={2}
        value={note}
        maxLength={PLANNING_NOTE_MAX}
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
      showErrorToast(err, 'Couldn’t withdraw. Try again.');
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

/** Documents and four computed planning steps. */
function PlanningBody({ data, planning }: { data: ItemDetailResponse; planning: Planning }) {
  const docs = data.item.documents.filter((d) => d.kind === 'planning');
  const steps = planning.steps;
  const approvalForm =
    data.question_form?.form?.kind === 'approve_planning_set' ? data.question_form : null;
  const approvalQuestion =
    approvalForm && data.item.open_question?.answer == null ? data.item.open_question : null;
  const pinned =
    approvalForm?.form?.kind === 'approve_planning_set'
      ? approvalForm.form.documents
      : (data.planning_set?.documents ?? []);
  const approveOption = approvalForm?.options.find(
    (option) => option.label === 'Approve planning set',
  );
  const steer = useSteer(data.item.id);
  const [approving, setApproving] = useState(false);
  const approve = async () => {
    if (!approvalQuestion || !approveOption || approving) return;
    setApproving(true);
    try {
      await steer(
        () =>
          answerQuestion(data.item.id, {
            question_id: approvalQuestion.id,
            expected_version:
              data.question_version?.question_id === approvalQuestion.id
                ? data.question_version.version
                : null,
            option: approveOption.label,
          }),
        `Approved ${data.item.id}'s planning set.`,
      );
    } finally {
      setApproving(false);
    }
  };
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
      <p className="src">Clarify ⇄ Explore / prototype ⇄ Spec + plan</p>
      <ol className="epicplan-steps" data-planning-steps="">
        {steps.map((s) => (
          <li key={s.key} data-planning-step={s.key} data-step-state={s.state}>
            <span className="src">{STEP_WORDS[s.state]}:</span> <b>{s.title}</b>
            <span className="src"> · {s.reason ?? s.evidence}</span>
            {s.by && <span className="src"> · {s.by} working</span>}
            {s.key === 'clarified_spec' && (
              <div className="src" data-planning-loop="">
                Explore / prototype
              </div>
            )}
          </li>
        ))}
      </ol>
      <h4 className="epicplan-h">Planning set</h4>
      {pinned.length ? (
        <>
          <ul className="epicplan-pins" aria-label="Pinned planning versions">
            {pinned.map((doc) => (
              <li key={doc.name}>
                <a
                  href={paths.planningDocument(doc.document_version_id, doc.name)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {doc.name} · {doc.document_version_id}
                </a>
              </li>
            ))}
          </ul>
          {data.planning_set?.approved && (
            <p className="src">
              {data.planning_set.current
                ? 'Approved set'
                : 'Approved set changed; re-approval needed'}
            </p>
          )}
          {approvalQuestion && approveOption && (
            <Button size="sm" variant="primary" disabled={approving} onClick={() => void approve()}>
              Approve set
            </Button>
          )}
        </>
      ) : (
        <p className="src">No planning set submitted yet.</p>
      )}
    </>
  );
}
