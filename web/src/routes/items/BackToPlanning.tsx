import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { ItemDetailResponse } from '@docket/shared';
import { Button } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { runOwnerMutation, showErrorToast } from '../../lib/undo';

/** The owner sees the effects before sending Ready, In progress or Review work back to Planning. */
export function BackToPlanning({ data }: { data: ItemDetailResponse }) {
  const { item } = data;
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!['ready', 'progress', 'review'].includes(item.status)) return null;

  const close = () => {
    setConfirm(false);
    trigger.current?.focus();
  };
  return (
    <>
      <Button ref={trigger} size="sm" onClick={() => setConfirm(true)}>
        Back to Planning
      </Button>
      {confirm && <BackToPlanningConfirm data={data} onDone={close} />}
    </>
  );
}

/** Shared confirmation; the ticket button and epic menu keep one mutation path. */
export function BackToPlanningConfirm({
  data,
  onDone,
}: {
  data: ItemDetailResponse;
  onDone: () => void;
}) {
  const { item } = data;
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await runOwnerMutation(
        () =>
          apiClient['items.patch']({
            params: { id: item.id },
            body: { expected_version: item.version, status: 'planning' },
          }),
        {
          success: `Moved ${item.id} back to Planning.`,
          refetch: [queryKeys.item(item.id)],
        },
      );
      if (result) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.all });
        onDone();
      }
    } catch (error) {
      showErrorToast(error, 'Couldn’t move it. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const packet = item.packets?.some((p) => p.state === 'open') ?? false;
  return (
    <div
      className="cancelconf"
      role="group"
      aria-label={`Move ${item.id} back to Planning`}
      data-back-to-planning=""
      onKeyDown={(event) => {
        if (!busy && event.key === 'Escape') {
          event.preventDefault();
          onDone();
        }
      }}
    >
      <div className="card pad cancelbox">
        <b>Move {item.id} back to Planning?</b>
        <ul>
          <li>
            The item moves from{' '}
            {item.status === 'progress'
              ? 'In progress'
              : item.status === 'review'
                ? 'Review'
                : 'Ready'}{' '}
            to Planning.
          </li>
          {item.lead && (
            <li>
              {item.lead.label ?? item.lead.client}’s claim ends; its worktree record stays on the
              run.
            </li>
          )}
          <li>Any live planner or verifier runs on this item also end.</li>
          {packet && <li>The open review packet is withdrawn; its checks return to pending.</li>}
          {item.type === 'Epic' && (
            <>
              <li>Open questions on this epic are withdrawn.</li>
              <li>
                You’ll need to confirm the outcomes and approve every planning document again,
                including unchanged documents. Docket keeps all versions.
              </li>
              <li>A verifier must check the tickets again.</li>
              <li>
                Its {data.children.length} children keep their statuses. No child can start again
                until this epic is Ready.
              </li>
            </>
          )}
          <li>Ready acceptance and known gap approval will need a fresh review.</li>
          <li>
            Undo restores{' '}
            {item.type === 'Epic'
              ? 'the previous status, packet, approvals and questions'
              : 'the previous status and packet'}
            , but ended runs stay ended. Agents must claim again.
          </li>
        </ul>
        <div className="row">
          <Button
            ref={keep}
            size="sm"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) onDone();
            }}
          >
            Keep item
          </Button>
          <Button size="sm" variant="primary" aria-disabled={busy} onClick={() => void submit()}>
            Move to Planning
          </Button>
        </div>
      </div>
    </div>
  );
}
