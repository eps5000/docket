import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import {
  PRIORITIES,
  TICKET_CLEAR_PIN_LABEL,
  needsShapingText,
  type ItemDetailResponse,
  type Priority,
  type ShapingPart,
} from '@docket/shared';
import {
  BlockedChip,
  WaitChip,
  Button,
  Chip,
  Dialog,
  DialogCancel,
  EpicDepsLine,
  EpicMidflightLine,
  EpicReadinessLine,
  EpicReleaseLine,
  FinishedPartlyBlock,
  ReleaseHoldLine,
  Label,
  Provenance,
  Skeleton,
  StatusChip,
  QuietLeadClock,
} from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { ApiError, queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showErrorToast } from '../../lib/undo';
import { CancelMenu } from './CancelItem';
import { EpicMenu } from './EpicMenu';
import { InlineTextEdit } from './InlineEdit';
import { ReadyRefusal, refusedMissing } from './ReadyRefusal';
import { TypeControl } from './TypeControl';
import { AcknowledgeSelfReady } from '../needs-you/SelfReadyCards';
import { BackToPlanning } from './BackToPlanning';
import { releaseWaitSummary } from '../../components/kit/ReleaseWait';

/** Closed provenance on done items (UI_SPEC §6.3 header, second line). */
function ClosedProvenance({ item }: { item: ItemDetailResponse['item'] }) {
  if (item.status !== 'done' || !item.closed_by) return null;
  if (item.closed_by === 'owner') {
    const deferred = item.human_review.deferred;
    return deferred > 0 ? (
      <Provenance kind="owner_defer" label={`Closed · ${deferred} review deferred, not verified`} />
    ) : (
      <Provenance kind="owner_approve" label="Closed after your human review" />
    );
  }
  if (item.closed_by === 'agent')
    return <Provenance kind="agent" label="Closed by agent: checks passed, no human review" />;
  return null;
}

/**
 * The item header (UI_SPEC §6.3): ID, type, epic, labels, "Imported from
 * Jira"; the h1 (editable inline); status, blocked, closed provenance,
 * priority and the contextual actions with the "⋯" overflow. US2 fills the
 * read view; US7 (T126) wires the actions: the title edits inline, Priority,
 * *Move to Planning*, *Move to Ready*, *Archive* / *Unarchive*, and
 * *Cancel item…*. Each toasts with Undo.
 */
export function ItemHeader({
  id,
  data,
  cachedTitle,
}: {
  id: string;
  data?: ItemDetailResponse;
  cachedTitle?: string;
}) {
  const prioId = useId();
  const overrideId = useId();
  const doneReasonId = useId();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const [doneReason, setDoneReason] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [regressionRefusal, setRegressionRefusal] = useState<{
    id: string;
    message: string;
  } | null>(null);
  /** Decision 65: what a refused Move to Ready said the ticket lacks. */
  const [refused, setRefused] = useState<ShapingPart[] | null>(null);
  const item = data?.item;
  if (!item) {
    return (
      <div className="tk-head">
        <div className="grow">
          <div className="row wrap">
            <span className="mono muted">{id}</span>
          </div>
          {cachedTitle ? (
            <h1>{cachedTitle}</h1>
          ) : (
            <>
              <h1 className="sr">{id}</h1>
              <Skeleton lines={1} label="Loading the title" />
            </>
          )}
        </div>
      </div>
    );
  }
  const epic = item.type === 'Epic';
  const workflow = item.workflow_state;
  const releaseWait = epic ? releaseWaitSummary(workflow, item.lead?.label ?? null) : null;
  const open = !['done', 'canceled'].includes(item.status);
  /** One owner action with the standard toasts (Undo, or the conflict toast); then refetch. */
  const act = async <T extends { mutation_id: string; warnings?: string[] }>(
    fn: () => Promise<T>,
    success: string,
    regressionTarget?: 'ready',
  ) => {
    setBusy(true);
    try {
      const res = await runOwnerMutation(fn, { success, refetch: [queryKeys.item(item.id)] });
      if (res) {
        setRegressionRefusal(null);
        setOverrideReason('');
        await queryClient.invalidateQueries({ queryKey: queryKeys.all });
      }
    } catch (err) {
      // Decision 65: a refused Move to Ready shows what's missing and the ways forward.
      const missing =
        err instanceof ApiError && err.code === 'not_declared' ? refusedMissing(err.details) : null;
      if (missing) setRefused(missing);
      else if (
        regressionTarget &&
        item.type === 'Bug' &&
        err instanceof ApiError &&
        err.code === 'validation' &&
        err.message.includes(`${item.id} is a Bug:`)
      )
        setRegressionRefusal({ id: item.id, message: err.message });
      else showErrorToast(err, 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  // Decision 58: open known gaps move to Ready only with your approval, recorded as a decision.
  const gapsToApprove =
    !!item.known_gaps && item.known_gaps.open > 0 && item.known_gaps.approved === null;
  const move = (status: 'planning' | 'ready', reason?: string) =>
    act(
      () =>
        apiClient['items.patch']({
          params: { id: item.id },
          body: {
            expected_version: item.version,
            status,
            ...(status === 'ready' && gapsToApprove ? { approve_gaps: true as const } : {}),
            ...(reason ? { override_reason: reason } : {}),
          },
        }),
      status === 'ready' && gapsToApprove
        ? `Approved ${item.id}'s known gaps and moved it to Ready.`
        : `Moved ${item.id} to ${status === 'ready' ? 'Ready' : 'Planning'}.`,
      status === 'planning' ? undefined : status,
    );
  const setPriority = (priority: Priority) =>
    act(
      () =>
        apiClient['items.patch']({
          params: { id: item.id },
          body: { expected_version: item.version, priority },
        }),
      `Priority set to P${priority}.`,
    );
  const archive = () =>
    act(
      () => apiClient['items.archive']({ params: { id: item.id } }),
      `${item.id} archived. It’s still in the tracker; find it with search or the Archived filter.`,
    );
  const unarchive = () =>
    act(
      () => apiClient['items.unarchive']({ params: { id: item.id } }),
      `${item.id} is back in your views.`,
    );
  const closeDoneDialog = () => {
    if (busy) return;
    setDoneOpen(false);
    setDoneReason('');
  };
  const markDone = async () => {
    setBusy(true);
    try {
      const result = await runOwnerMutation(
        () =>
          apiClient['items.patch']({
            params: { id: item.id },
            body: {
              expected_version: item.version,
              status: 'done',
              ...(data?.owner_done?.requires_override
                ? { override_reason: doneReason.trim() }
                : {}),
            },
          }),
        { success: `Marked ${item.id} Done.`, refetch: [queryKeys.item(item.id)] },
      );
      if (result) {
        setDoneOpen(false);
        setDoneReason('');
        await queryClient.invalidateQueries({ queryKey: queryKeys.all });
      }
    } catch (error) {
      showErrorToast(error, 'Couldn’t mark Done. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="tk-head" data-section="header">
      <div className="grow">
        <div className="row wrap">
          <span className="mono muted">{item.id}</span>
          {data && <TypeControl data={data} />}
          {item.epic && item.epic_title && (
            <>
              <span className="muted">in</span>
              <Link className="epiclink" to={paths.item(item.epic)}>
                <span className="ed" aria-hidden="true">
                  ◆
                </span>{' '}
                {item.epic_title}
              </Link>
              <span className="mono muted">{item.epic}</span>
            </>
          )}
          {item.labels.map((l) => (
            <Label key={l} project={item.project} name={l} />
          ))}
          {item.jira_key && <Chip kind="neutral">Imported from Jira</Chip>}
          {item.split_from && (
            <span className="src split-prov" data-split-from={item.split_from}>
              Split from <Link to={paths.item(item.split_from)}>{item.split_from}</Link>
            </span>
          )}
          {item.split_into && item.split_into.length > 0 && (
            <span className="src split-prov" data-split-into={item.split_into.join(' ')}>
              Split into{' '}
              {item.split_into.map((id, i) => (
                <span key={id}>
                  {i > 0 && ', '}
                  <Link to={paths.item(id)}>{id}</Link>
                </span>
              ))}
            </span>
          )}
        </div>
        <div style={{ marginTop: 4 }}>
          <InlineTextEdit item={item} field="title" name="title" value={item.title} pencil>
            <h1 className={item.status === 'canceled' ? 'struck' : undefined}>{item.title}</h1>
          </InlineTextEdit>
        </div>
        <div className="row wrap" style={{ marginTop: 6 }}>
          {releaseWait ? <Chip kind="neutral">Built</Chip> : <StatusChip status={item.status} />}
          {workflow && (
            <Chip kind="neutral" className="workflow-substatus">
              {workflow.substatus.replaceAll('_', ' ')}
            </Chip>
          )}
          {workflow && workflow.flags.owner_waits > 0 && (
            <Chip kind="warn">
              {workflow.flags.owner_waits} owner wait{workflow.flags.owner_waits === 1 ? '' : 's'}
            </Chip>
          )}
          {workflow && workflow.flags.problems > 0 && (
            <Chip kind="warn">
              {workflow.flags.problems} problem{workflow.flags.problems === 1 ? '' : 's'}
            </Chip>
          )}
          {!epic && workflow?.flags.pinned && (
            <>
              <Chip kind="info">Pinned</Chip>
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => apiClient['items.clearStatusPin']({ params: { id: item.id } }),
                    `Cleared ${item.id}'s status pin.`,
                  )
                }
              >
                {TICKET_CLEAR_PIN_LABEL}
              </Button>
            </>
          )}
          {workflow?.flags.disagrees && <Chip kind="warn">Disagrees</Chip>}
          {!epic && <QuietLeadClock quiet={data?.card_activity?.quiet_lead} />}
          {item.needs_shaping && (
            <Chip kind="info" className="shapechip">
              {needsShapingText(item.needs_shaping)}
              {item.needs_shaping.asked_by === 'owner' ? ' · you asked a planner' : ''}
            </Chip>
          )}
          <BlockedChips item={item} wait={data?.item_wait} />
          <ClosedProvenance item={item} />
          {epic && data && (
            <span className="src">
              {item.project} · {data.children.length} items ·{' '}
              {data.children.filter((c) => c.status === 'done').length} done
            </span>
          )}
          <span className="row" style={{ gap: 4 }}>
            <label className="src" htmlFor={prioId}>
              Priority
            </label>
            <select
              id={prioId}
              value={item.priority}
              disabled={busy || !open}
              onChange={(e) => void setPriority(Number(e.target.value) as Priority)}
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  P{p}
                </option>
              ))}
            </select>
          </span>
          {epic && item.lead && (
            <Link to={`${paths.item(item.id, 'activity')}#agent-panel`}>Agents on it</Link>
          )}
          {!epic && item.status === 'inbox' && (
            <Button size="sm" disabled={busy} onClick={() => void move('planning')}>
              Move to Planning
            </Button>
          )}
          {!epic && item.status === 'planning' && (
            <>
              <Button
                size="sm"
                variant="primary"
                icon="promote"
                disabled={busy}
                onClick={() => void move('ready')}
              >
                {gapsToApprove ? 'Approve gaps and move to Ready' : 'Move to Ready'}
              </Button>
              <span className="src">
                {epic
                  ? 'This epic is still a brief.'
                  : 'Planning is yours. Move it when you’re satisfied, or ask an agent to.'}
              </span>
            </>
          )}
          {epic && item.status === 'planning' && (
            <span className="src">This epic is still a brief.</span>
          )}
          {!epic && data && <BackToPlanning data={data} />}
          {item.type === 'Bug' && open && data?.owner_done?.available && (
            <Button size="sm" disabled={busy} onClick={() => setDoneOpen(true)}>
              Mark Done
            </Button>
          )}
          {!epic &&
            item.status === 'done' &&
            (item.archived ? (
              <>
                <Chip kind="neutral">Archived</Chip>
                <Button size="sm" disabled={busy} onClick={() => void unarchive()}>
                  Unarchive
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void archive()}
                title="Hide it from your views. It stays in the tracker and in search."
              >
                Archive
              </Button>
            ))}
          {epic && item.status === 'done' && item.archived && <Chip kind="neutral">Archived</Chip>}
          {epic && data ? (
            <EpicMenu
              data={data}
              busy={busy}
              gapsToApprove={gapsToApprove}
              onMove={(status) => void move(status)}
              onArchive={() => void archive()}
              onUnarchive={() => void unarchive()}
              onClearPin={() =>
                void act(
                  () => apiClient['items.clearStatusPin']({ params: { id: item.id } }),
                  `Cleared ${item.id}'s status pin.`,
                )
              }
            />
          ) : (
            open && data && <CancelMenu data={data} />
          )}
        </div>
        {doneOpen && data?.owner_done?.available && (
          <Dialog
            title={`Mark ${item.id} Done?`}
            onClose={closeDoneDialog}
            destructive
            footer={
              <>
                <DialogCancel disabled={busy} onClick={closeDoneDialog} />
                <Button
                  variant="primary"
                  disabled={busy || (data.owner_done.requires_override && !doneReason.trim())}
                  onClick={() => void markDone()}
                >
                  Mark Done
                </Button>
              </>
            }
          >
            <p>
              {item.id} moves from {item.status === 'review' ? 'Review' : 'In progress'} to Done.
            </p>
            {item.lead && (
              <p>
                {item.lead.label ?? item.lead.client}’s agent run ends. Its work record stays in
                Activity.
              </p>
            )}
            <p>
              Undo restores the previous status and pin, but Undo cannot revive an ended agent run
              or erase an owner override event. An agent must claim again to continue.
            </p>
            {data.owner_done.requires_override && (
              <>
                <p>The Bug regression test gate is not met. Give your reason to override it.</p>
                <label htmlFor={doneReasonId}>Owner override reason</label>
                <textarea
                  id={doneReasonId}
                  className="input"
                  maxLength={1000}
                  value={doneReason}
                  onChange={(event) => setDoneReason(event.target.value)}
                />
              </>
            )}
          </Dialog>
        )}
        {releaseWait && <p className="src workflow-next">{releaseWait}</p>}
        {!releaseWait && workflow?.next_owner && workflow.next_action && (
          <p className="src workflow-next">
            next: {workflow.next_owner} · {workflow.next_action}
          </p>
        )}
        {refused && item.status === 'planning' && (
          <ReadyRefusal item={item} missing={refused} onClose={() => setRefused(null)} />
        )}
        {regressionRefusal?.id === item.id && item.type === 'Bug' && (
          <div className="callout warn" role="group" aria-label="Bug regression override">
            <b>{regressionRefusal.message}</b>
            <label htmlFor={overrideId}>Owner override reason</label>
            <textarea
              id={overrideId}
              className="input"
              maxLength={1000}
              value={overrideReason}
              onChange={(event) => setOverrideReason(event.target.value)}
            />
            <div className="row wrap">
              <Button
                size="sm"
                disabled={busy || !overrideReason.trim()}
                onClick={() => void move('ready', overrideReason.trim())}
              >
                Override and move to Ready
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRegressionRefusal(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {epic && data?.epic_waits && <EpicDepsLine waits={data.epic_waits} />}
        {epic && data?.epic_readiness && <EpicReadinessLine readiness={data.epic_readiness} />}
        {epic && data?.epic_midflight && (
          <EpicMidflightLine
            midflight={data.epic_midflight}
            acknowledge={(t) => <AcknowledgeSelfReady id={t.id} />}
          />
        )}
        {/* Decision 67: the epic's Release, what it waits for and the open bugs holding it. */}
        {epic && data?.release && open && <EpicReleaseLine release={data.release} />}
        {data?.release_hold && <ReleaseHoldLine hold={data.release_hold} />}
        {item.type === 'Bug' && open && item.epic && (
          <div className="src release-hold" data-bug-holds={item.epic}>
            <span aria-hidden="true">⚑</span> While it’s open, this bug holds{' '}
            <Link className="mono" to={paths.item(item.epic)}>
              {item.epic}
            </Link>
            ’s release: fix it, move it to another epic as a follow-up, or cancel it with a reason.
          </div>
        )}
        {/* Decision 61: how the lead finished, when it left items. */}
        <FinishedPartlyBlock runs={item.runs} />
      </div>
    </div>
  );
}

/**
 * Decision 57: Queued, Blocked (with why, in plain words) or Held, then the
 * open blockers in neutral text, each done one with "(needs merge)" or "(needs
 * your verification)". Before the server classifies it: "⊘ Blocked by
 * RCP-12, …", and a chip of its own for each done blocker (UI_SPEC §5).
 */
function BlockedChips({
  item,
  wait,
}: {
  item: ItemDetailResponse['item'];
  wait?: ItemDetailResponse['item_wait'];
}) {
  if (!item.blocked) return null;
  if (wait) {
    const open = item.links.blocked_by
      .filter((l) => l.cleared === false)
      .map((l) =>
        l.waiting_for === 'merge'
          ? `${l.id} (needs merge)`
          : l.waiting_for === 'verification'
            ? `${l.id} (needs your verification)`
            : l.id,
      );
    return (
      <>
        <WaitChip wait={wait} full />
        {open.length > 0 && (
          <span className="src" data-open-blockers="">
            Open blockers: {open.join(', ')}
          </span>
        )}
      </>
    );
  }
  const waiting = item.links.blocked_by.filter(
    (l) => l.cleared === false && (l.waiting_for === 'merge' || l.waiting_for === 'verification'),
  );
  const held = new Set(waiting.map((l) => l.id));
  const rest = item.blocked_by.filter((id) => !held.has(id));
  return (
    <>
      {rest.length > 0 && <BlockedChip blockers={rest} />}
      {waiting.map((l) => (
        <BlockedChip
          key={l.link_id}
          blockers={[l.id]}
          waitingFor={l.waiting_for as 'merge' | 'verification'}
        />
      ))}
    </>
  );
}
