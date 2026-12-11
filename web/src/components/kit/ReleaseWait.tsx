import type { WorkflowState } from '@docket/shared';

/** One plain release line shared by Work cards and the epic page. */
export function releaseWaitSummary(state?: WorkflowState, holder?: string | null): string | null {
  if (!state?.pending_steps?.length) return null;
  if (state.owner_step) return `Waiting for you: ${state.owner_step.text}`;
  if (state.pending_steps.every((step) => step.actor === 'owner'))
    return `Waiting for you: ${state.pending_steps.map((step) => step.label).join(', ')}`;
  return state.pending_steps
    .map((step) =>
      step.actor
        ? `Waiting for: ${step.label} (${step.actor}, ${holder === undefined ? 'assignment unknown' : (holder ?? 'none assigned')})`
        : `Waiting for: ${step.label}`,
    )
    .join('; ');
}

/** Show the release requirement the engine already selected for this item. */
export function ReleaseWait({ state, holder }: { state?: WorkflowState; holder?: string | null }) {
  const summary = releaseWaitSummary(state, holder);
  if (!state?.pending_steps?.length || !summary) return null;
  return (
    <div className="src" data-release-wait="" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <strong>{summary}</strong>
      {state.pending_steps.map((pending) => (
        <div key={pending.kind}>
          <div>{pending.satisfied_by}</div>
        </div>
      ))}
    </div>
  );
}
