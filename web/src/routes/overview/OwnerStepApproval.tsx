import { useEffect, useRef, useState } from 'react';
import { PREAPPROVABLE_HOST_TARGETS, type OwnerStepAheadRow } from '@docket/shared';
import { Button } from '../../components/kit';
import { apiClient } from '../../app/queryClient';

/** The owner sees the entire derived authority before the one approval click. */
export function OwnerStepApproval({ row }: { row: OwnerStepAheadRow }) {
  const [approved, setApproved] = useState(row.preapproval === 'approved');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const approvedByClick = useRef(false);
  const approvalStatus = useRef<HTMLSpanElement>(null);
  const declaredAt = row.declared_at;
  useEffect(() => {
    if (approved && approvedByClick.current) approvalStatus.current?.focus();
  }, [approved]);
  if (
    !row.preapproval ||
    !declaredAt ||
    row.kind !== 'host_install' ||
    !PREAPPROVABLE_HOST_TARGETS.includes(row.target as (typeof PREAPPROVABLE_HOST_TARGETS)[number])
  )
    return null;

  const approve = async () => {
    setBusy(true);
    setError('');
    try {
      await apiClient['ownerSteps.preapprove']({
        params: { id: row.item_id },
        body: {
          kind: 'host_install',
          target: row.target as (typeof PREAPPROVABLE_HOST_TARGETS)[number],
          declared_at: declaredAt,
        },
      });
      approvedByClick.current = true;
      setApproved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Approval failed. Reload and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="src">
        An agent may install {row.target} on the Docket host once for seven days after approval,
        after the ticket’s reviewed PR merges.
      </p>
      <details>
        <summary>Grant details</summary>
        <p className="src">
          Source declaration: {row.declared_at}. Operation: host_install. Target: {row.target}.
          Environment: docket-host. Role: agent. Scope: {row.item_id} only. The grant permanently
          ends if this item closes, even if reopened, or if the declaration changes.
        </p>
      </details>
      {row.preapproval === 'used' ? (
        <span className="src" role="status">
          Approval used
        </span>
      ) : approved ? (
        <span className="src" role="status" ref={approvalStatus} tabIndex={-1}>
          Preapproved
        </span>
      ) : (
        <Button size="sm" disabled={busy} onClick={() => void approve()}>
          {busy ? 'Approving…' : 'Approve once'}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
