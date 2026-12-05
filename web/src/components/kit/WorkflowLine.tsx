import type { WorkflowState } from '@docket/shared';
import { Link } from 'react-router';

/** The API owns the words and routing; this component only lays them out. */
export function WorkflowLine({
  state,
  ownerAction,
}: {
  state?: WorkflowState;
  /** Owner queue actions come from the Needs You API, even when the item has another next actor. */
  ownerAction?: { text: string; target: string };
}) {
  if (!state) return null;
  return (
    <div
      className={`workflow-line${ownerAction ? ' owner-action' : ''}`}
      data-workflow-state={state.substatus}
    >
      {ownerAction ? (
        <>
          <Link to={ownerAction.target} className="workflow-next">
            next: you · {ownerAction.text}
          </Link>
          <span className="workflow-substatus">Item: {state.substatus}</span>
        </>
      ) : (
        <>
          <span className="workflow-substatus">{state.substatus}</span>
          {state.next_owner && state.next_action && (
            <span className="workflow-next">
              next: {state.next_owner} · {state.next_action}
            </span>
          )}
        </>
      )}
    </div>
  );
}
