import type { WorkflowState } from '@docket/shared';
import { Link } from 'react-router';
import { ReleaseWait } from './ReleaseWait';

/** The API owns the words and routing; this component only lays them out. */
export function WorkflowLine({
  state,
  ownerAction,
  assigned,
}: {
  state?: WorkflowState;
  /** Owner queue actions come from the Needs You API, even when the item has another next actor. */
  ownerAction?: { text: string; target: string };
  /** Whether a lead currently holds the pending actor's role. */
  assigned?: boolean;
}) {
  if (!state) return null;
  const releaseWait = !!state.pending_steps?.length;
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
          {releaseWait && (
            <ReleaseWait
              state={state}
              holder={assigned === undefined ? undefined : assigned ? 'assigned' : null}
            />
          )}
          <span className="workflow-substatus">
            Item: {releaseWait ? 'Built' : state.substatus}
          </span>
        </>
      ) : (
        <>
          <span className="workflow-substatus">{releaseWait ? 'Built' : state.substatus}</span>
          {releaseWait ? (
            <ReleaseWait
              state={state}
              holder={assigned === undefined ? undefined : assigned ? 'assigned' : null}
            />
          ) : state.next_owner && state.next_action ? (
            <span className="workflow-next">
              next: {state.next_owner} · {state.next_action}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
