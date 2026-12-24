/** DKT-411: deterministic, restartable worker prompts (BUILD_SPEC §5.75). */
import type { ItemType } from '@docket/shared';

export type WorkerRole =
  'implementer' | 'takeover' | 'verifier' | 'reviewer' | 'planner' | 'investigator';

interface BriefContext {
  item: { id: string; title: string; type: ItemType };
  workspace: { path: string; branch?: string; base_ref: string; head_sha?: string };
  agent_label?: string;
  /** DKT-531: the child run of a requested worker; its folder is detached at a commit. */
  run_id?: string;
  requested_by?: string;
}

export type WorkerBriefInput = BriefContext &
  (
    | { role: Exclude<WorkerRole, 'reviewer' | 'takeover' | 'planner'> }
    | { role: 'planner'; tickets_to_shape?: string[]; planning_documents?: string[] }
    | { role: 'reviewer'; head_sha: string; pr?: string; implementer_dispatch_id?: string }
    | { role: 'takeover'; released_lead: string }
  );

const roleName: Record<WorkerRole, string> = {
  implementer: 'Implementer',
  takeover: 'Takeover implementer',
  verifier: 'Readiness verifier',
  reviewer: 'Exact-head reviewer',
  planner: 'Planner',
  investigator: 'Investigator',
};

/**
 * Compose only instructions and stable dispatch facts. The caller passes this
 * string as `brief` to claim_lead or start_run; that existing write creates the
 * immutable brief-<run_id>.md version and makes get_item its read path.
 * Item acceptance and Workflow notes are deliberately absent from this input.
 */
export function composeWorkerBrief(input: WorkerBriefInput): string {
  const { role, item, workspace, agent_label } = input;
  const investigator = role === 'investigator' && input.requested_by === 'docket';
  const lines = [
    `# ${roleName[role]} brief for ${item.id}`,
    `Item: ${item.id} — ${item.title} (${item.type}). Read its current get_context before acting.`,
    ...(input.run_id
      ? [
          `Workspace: ${workspace.path}; detached at ${workspace.head_sha ?? `the latest ${workspace.base_ref}`}; base: ${workspace.base_ref}. Don't switch to the ticket's branch.`,
          `Run: ${input.run_id}. Docket started it for you, so pass this run_id on every Docket call. Don't call claim_lead, start_run or release_lead.`,
        ]
      : [
          `Workspace: ${workspace.path}; branch: ${workspace.branch}; base: ${workspace.base_ref}.`,
          `Claim label: ${agent_label}. The runner uses it for claim_lead or start_run; keep the returned run_id on Docket calls.`,
        ]),
    `Follow: ${role === 'planner' ? 'docket-planner' : 'docket-worker'} for this run, subject to the role boundary below.`,
    ...(investigator
      ? []
      : [
          'Wait: If you need the coordinator before continuing, park_run with a reason and waiting_on { orchestrator: true }; do not end silently.',
        ]),
  ];

  switch (role) {
    case 'implementer':
      lines.push(
        'Boundary: Own this ticket and worktree through merge and closeout. Stay within its declared files and the current Docket contract; ask the producer about a blocked shared part. Do not implement another ticket.',
        ...(item.type === 'Bug'
          ? [
              'Regression test: prove RED on old behavior and GREEN on the fix; record exactly RED <sha>; GREEN <sha>.',
            ]
          : []),
        'Report: Record steps, checks, commits and the PR on this item in Docket. Send blockers and final evidence to the epic producer with add_note(to: producer).',
        'Finish: After the reviewed PR merges and required environment proof is recorded, close the ticket, finish the run and report the outcome to the producer.',
      );
      break;
    case 'takeover':
      lines.push(
        `Takeover: ${input.released_lead} was released. Check out the existing branch ${workspace.branch}; inspect the prior run, commits, checks and evidence in Docket before changing anything. Continue the same ticket, not a fresh branch.`,
        'Boundary: Own this ticket and worktree through merge and closeout. Stay within its declared files and the current Docket contract; ask the producer about a blocked shared part.',
        ...(item.type === 'Bug'
          ? [
              'Regression test: preserve or complete the proof and record exactly RED <sha>; GREEN <sha>.',
            ]
          : []),
        'Report: Record the takeover, steps, checks, commits and PR on this item in Docket; send blockers and final evidence to the epic producer with add_note(to: producer).',
        'Finish: After the reviewed PR merges and required environment proof is recorded, close the ticket, finish the run and report the outcome to the producer.',
      );
      break;
    case 'verifier':
      lines.push(
        'Boundary: Read-only readiness verification. Check the current item or epic, its links, questions, shared parts, evidence and gaps against the approved design. Do not edit code, claims, checks, status or labels.',
        'You may file a separate Inbox bug with evidence; do not change the reviewed item.',
        'Verdict: Write one note on the item: "readiness: pass" or "readiness: gaps" with numbered findings.',
        'Report: Record that readiness note in Docket and send its result to the producer.',
        'Finish: Finish this child run in the same MCP session after recording the note.',
      );
      break;
    case 'reviewer':
      lines.push(
        `Review target: ${input.pr ? `PR ${input.pr}; ` : ''}exact head SHA ${input.head_sha}. Compare that head with ${workspace.base_ref}; a later commit needs a fresh review.`,
        'Boundary: Read-only exact-head review. Inspect the diff, tests and risks for this ticket. Do not edit code, claims, checks, status or labels.',
        'You may file a separate Inbox bug with evidence; do not change the reviewed item.',
        `Verdict: Write "Head review ${input.head_sha}: PASS" or "Head review ${input.head_sha}: CHANGES NEEDED" with numbered file:line findings and a fix for each.`,
        `Report: Add the verdict on this item in Docket; send it to ${input.implementer_dispatch_id ? `the implementer's dispatch ${input.implementer_dispatch_id} and ` : ''}the producer.`,
        'Finish: Finish this child run in the same MCP session after recording the verdict.',
      );
      break;
    case 'planner':
      lines.push(
        ...(input.tickets_to_shape?.length
          ? [`Tickets to shape: ${input.tickets_to_shape.join(', ')}`]
          : []),
        ...(input.planning_documents?.length
          ? [`Planning documents to read: ${input.planning_documents.join(', ')}`]
          : []),
        'Boundary: Shape the ticket in Planning from the current outcome and approved epic design. Do not implement or investigate it; move it to Ready only if the current Workflow grants that authority.',
        'Report: Record the shaped outcome, criteria, shared parts, links and gaps on this item in Docket; send the result to the producer.',
        'Finish: Finish this child run after the planning record and producer report are complete.',
      );
      break;
    case 'investigator':
      if (investigator) {
        lines.push(
          'Boundary: Investigate unexpected usage read-only. Do not change the code or the bug status.',
          'Report: Record the evidence and triage recommendation in a note on this bug. Use only counts, session codes and conclusions. Never include message text, commands, file names, paths or folder names of unplaced sessions.',
          'Finish: Finish this run after recording what you found, even if the cause remains unclear.',
        );
        break;
      }
      lines.push(
        'Boundary: Read-only investigation. Reproduce the bug, collect red evidence and recommend triage to the producer. Do not fix, ready, reprioritize or close the item.',
        'Report: Put reproduction steps, observed result and evidence in a Docket note on this item and send the triage recommendation to the producer.',
        'Finish: Finish this child run after recording the evidence and recommendation.',
      );
      break;
  }

  return `${lines.join('\n\n')}\n`;
}
