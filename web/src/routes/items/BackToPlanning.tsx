import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { ItemDetailResponse } from '@docket/shared';
import { Button } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { runOwnerMutation, showToast } from '../../lib/undo';

/** The owner sees the effects before sending Ready, In progress or Review work back to Planning. */
export function BackToPlanning({ data }: { data: ItemDetailResponse }) {
  const { item } = data;
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirm) keep.current?.focus();
  }, [confirm]);
  if (!['ready', 'progress', 'review'].includes(item.status)) return null;

  const close = () => {
    setConfirm(false);
    trigger.current?.focus();
  };
  const submit = async () => {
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
        close();
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Couldn’t move it. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const packet = item.packets?.some((p) => p.state === 'open') ?? false;
  return (
    <>
      <Button ref={trigger} size="sm" disabled={busy} onClick={() => setConfirm(true)}>
        Back to Planning
      </Button>
      {confirm && (
        <div
          className="cancelconf"
          role="group"
          aria-label={`Move ${item.id} back to Planning`}
          data-back-to-planning=""
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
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
                  {item.lead.label ?? item.lead.client}’s claim ends; its worktree record stays on
                  the run.
                </li>
              )}
              <li>Any live planner or verifier runs on this item also end.</li>
              {packet && (
                <li>The open review packet is withdrawn; its checks return to pending.</li>
              )}
              {item.type === 'Epic' && (
                <li>
                  Its {data.children.length} children keep their statuses. No child can start again
                  until this epic is Ready.
                </li>
              )}
              <li>Ready acceptance and known gap approval will need a fresh review.</li>
              <li>
                Undo restores the previous status and packet, but ended runs stay ended. Agents must
                claim again.
              </li>
            </ul>
            <div className="row">
              <Button ref={keep} size="sm" disabled={busy} onClick={close}>
                Keep item
              </Button>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void submit()}>
                Move to Planning
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
