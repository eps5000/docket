import type { WorkflowState } from '@docket/shared';

/** The API owns the words and routing; this component only lays them out. */
export function WorkflowLine({ state }: { state?: WorkflowState }) {
  if (!state) return null;
  return (
    <div className="workflow-line" data-workflow-state={state.substatus}>
      <span className="workflow-substatus">{state.substatus}</span>
      {state.next_owner && state.next_action && (
        <span className="workflow-next">
          next: {state.next_owner} · {state.next_action}
        </span>
      )}
    </div>
  );
}
