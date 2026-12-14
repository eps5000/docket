import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const starter = readFileSync(
  fileURLToPath(new URL('../../../docs/templates/WORKFLOW-starter.md', import.meta.url)),
  'utf8',
);

/** One entry per rule or switch: the 56 pre-DKT-120 bullets, then later rules. */
const retainedRules: [string, RegExp][] = [
  ['ready switch', /- Ready authority: producer/],
  ['solo switch', /- Solo mode: off/],
  ['run cap switch', /- Epic run cap: 4/],
  ['inbox and triage', /\*\*Inbox:\*\*.*anyone.*running epic.*triage/],
  [
    'planning on epic',
    /\*\*Planning:\*\*.*epic producer run.*Clarify.*owner.*spec.*plan.*prototype.*approval/,
  ],
  [
    'epic start',
    /\*\*Ready:\*\*.*Docket moves the epic and Build tickets.*No ticket starts before the epic is Ready/,
  ],
  ['parked claim', /\*\*In progress:\*\*.*parked run.*In progress/],
  ['review wait', /\*\*Review:\*\*.*packet.*owner.*after_review.*Done/],
  [
    'done evidence',
    /\*\*Done:\*\*.*acceptance criterion.*agent-check evidence.*PR is merged.*postmortem follows after Done/,
  ],
  ['cancel reason', /\*\*Canceled:\*\*.*reason.*Release.*alone/],
  [
    'epic plan',
    /\*\*Epic:\*\*.*boundary.*red lines.*spec.*plan.*prototype set.*breakdown.*shared changes/,
  ],
  ['exploration', /\*\*Exploration:\*\*.*question.*time box.*findings.*recommendation.*linked/],
  ['design review', /\*\*Design:\*\*.*Owner approval.*human review.*document versions/],
  ['implementation', /\*\*Implementation:\*\*.*2-6 criteria.*shared changes.*rollout/],
  ['bug regression', /\*\*Bug:\*\*.*expected and actual.*severity.*regression check/],
  [
    'legacy release',
    /\*\*Legacy Release ticket:\*\*.*journeys.*review-environment checks.*New epics release on themselves/,
  ],
  [
    'existing planning tickets',
    /\*\*Existing planning tickets:\*\*.*preserve history.*epic Ready.*epic_not_ready/,
  ],
  [
    'criteria ownership',
    /\*\*Acceptance criteria\*\*.*review environment.*disposable instance.*production version/,
  ],
  ['agent checks', /\*\*Agent checks\*\*.*verifiable.*evidence/],
  [
    'human review',
    /\*\*Human review\*\*.*owner-only.*substantial UI.*complex feature.*personal risk.*epic release.*moved step.*agent check/,
  ],
  ['gaps', /\*\*No silent gaps\..*unfixed.*deferred.*ticket.*false findings/],
  [
    'protected criteria',
    /\*\*Agents never remove\*\*.*owner-set criteria.*partial exit.*owner decision/,
  ],
  [
    'owner scope',
    /\*\*Scope is the owner's\..*verifier.*letter.*spirit.*Bugs skip the scope test.*producer.*dispatches/,
  ],
  [
    'ready authority',
    /\*\*Ready authority\*\*.*standalone tickets.*producer.*checked.*owner.*planners.*Docket owns/,
  ],
  [
    'independent readiness',
    /\*\*Readiness check:\*\*.*read-only verifier who didn't write the ticket.*Exploration.*creator/,
  ],
  ['owner role', /\*\*Owner:\*\*.*scope.*human review/],
  ['producer role', /\*\*Producer:\*\*.*one epic.*Does not implement.*Solo mode/],
  ['planner role', /\*\*Planner:\*\*.*Planning.*Ready authority/],
  ['implementer role', /\*\*Implementer:\*\*.*one ticket.*worktree.*merge.*declared files/],
  ['verifier role', /\*\*Verifier:\*\*.*read-only.*Changes no code/],
  ['investigator role', /\*\*Investigator:\*\*.*reproduces.*Does not fix/],
  ['coordinator role', /\*\*Coordinator:\*\*.*dispatch.*Does not produce/],
  ['ticket size', /1-2 hours.*1,500 changed lines.*split.*Docket/],
  ['startable work', /Start every Startable ticket.*resources.*Epic run cap/],
  ['steps', /Steps inside a ticket are its checklist/],
  ['park only stopped work', /Parked means work stopped.*dependency/],
  ['CI is work', /CI or tests running.*In progress.*stay live/],
  // DKT-157: producers escalate a held ticket at once instead of waiting.
  [
    'keep tickets moving',
    /Keeping tickets moving is critical.*Never idle-wait.*stale lease.*holder.*last signal.*Docket's recovery action/,
  ],
  ['question scope', /A question holds only the work that depends on it/],
  ['epic boundary', /Act only on your epic or ticket.*Docket readies/],
  ['shared declaration', /Declare shared parts before Ready.*seam_conflict/],
  ['shared change ownership', /A shared change belongs to the epic that needs it now/],
  ['additive changes', /Add, don't change.*adds tables.*Renames/],
  ['hot files', /same hot file run in order/],
  ['risk review', /focused checks.*verifier for privacy.*security.*migrations/],
  ['evidence home', /Evidence lives in Docket.*GitHub.*never in a local/],
  [
    'single evidence',
    /Record each fact once.*No repeated receipts.*engine-owned statuses.*next_action/,
  ],
  ['no agent human review', /Agent-run evidence is never human review.*pending/],
  ['publish decisions', /Record conventions.*publish_decision/],
  ['relayed decisions', /relayed owner instruction.*unverified.*owner confirms/],
  [
    'release ownership',
    /new epic releases on itself.*integrated journeys.*Workflow review environment.*after-review.*production testing/,
  ],
  ['midflight', /ticket added after Build starts.*mid-flight reason.*planning_gap.*execution_miss/],
  ['postmortem', /After Done.*producer writes the epic postmortem.*planning miss.*lesson/],
  ['planning docs', /Planning documents:.*short spec.*technical design/],
  ['branch convention', /Branches:.*ticket key.*main/],
  ['checks convention', /Checks to run:.*<commands>/],
  ['merge convention', /Merge and deploy:.*merge queue or none.*CI on draft PRs.*without a queue/],
  ['labels', /Labels:.*ask before creating one/],
];

describe('DKT-120 starter Workflow notes', () => {
  it('leaves 1,000 characters of project room', () => {
    expect(starter.length).toBeLessThanOrEqual(9_000);
    expect(10_000 - starter.length).toBeGreaterThanOrEqual(1_000);
  });

  it('retains all 56 original rule and switch bullets, plus later rules', () => {
    const bullets = starter.split(/\r?\n/).filter((line) => line.startsWith('- '));
    expect(bullets).toHaveLength(retainedRules.length);
    for (const [name, pattern] of retainedRules) {
      expect(starter, name).toMatch(pattern);
    }
  });
});
