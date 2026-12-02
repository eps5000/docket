import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { OwnerAction } from '@docket/shared';
import { Button, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { runOwnerMutation, showToast } from '../../lib/undo';

/** Owner choices stay separate from the host helper. Stop records authority only. */
export function HeldResourceChoice({ action }: { action: OwnerAction }) {
  const decision = action.resource_decision;
  const [choice, setChoice] = useState<'stop' | 'keep' | null>(null);
  const [busy, setBusy] = useState(false);
  const queries = useQueryClient();
  if (!decision) return null;
  const apply = async () => {
    if (!choice || busy) return;
    setBusy(true);
    try {
      const result = await runOwnerMutation(
        () =>
          apiClient['resourceRegister.ownerDisposition']({
            params: { id: decision.resource_id },
            body: { action: choice, triage_seq: decision.triage_seq },
          }),
        {
          success:
            choice === 'keep'
              ? 'Kept the resource and cleared its register hold.'
              : 'Authorized the coordinator to stop the exact resource.',
          refetch: [queryKeys.family('needsYou'), queryKeys.family('item')],
        },
      );
      if (result) {
        await queries.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
        await queries.invalidateQueries({ queryKey: queryKeys.family('item') });
        setChoice(null);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'The choice could not be recorded.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="row gap-sm">
        <Button size="sm" onClick={() => setChoice('stop')}>
          Stop it
        </Button>
        <Button size="sm" onClick={() => setChoice('keep')}>
          Keep it
        </Button>
      </div>
      {choice && (
        <Dialog
          title={`${choice === 'stop' ? 'Authorize stop' : 'Keep'} ${decision.resource_id}?`}
          onClose={() => setChoice(null)}
          destructive={choice === 'stop'}
          footer={
            <>
              <DialogCancel onClick={() => setChoice(null)}>Cancel</DialogCancel>
              <Button
                variant="primary"
                aria-disabled={busy || undefined}
                onClick={() => void apply()}
              >
                {choice === 'stop' ? 'Authorize stop' : 'Keep resource'}
              </Button>
            </>
          }
        >
          <p>
            {choice === 'stop'
              ? 'This records your authorization. The coordinator must verify and stop the exact resource; the host helper then proves absence before clearing the hold.'
              : 'The resource stays on the host. Docket records owner_kept and clears the register hold without a host action.'}
          </p>
        </Dialog>
      )}
    </>
  );
}
