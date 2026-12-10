import type { WorkflowState } from '@docket/shared';

/** Show the release requirement the engine already selected for this item. */
export function ReleaseWait({ state }: { state?: WorkflowState }) {
  if (!state?.pending_steps?.length) return null;
  return (
    <div className="src" data-release-wait="" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      {state.pending_steps.map((pending) => (
        <div key={pending.kind}>
          <strong>Waiting for: {pending.label}</strong>
          <div>{pending.satisfied_by}</div>
        </div>
      ))}
    </div>
  );
}
