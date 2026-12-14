import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { composeWorkerBrief, type WorkerRole } from '../../src/domain/worker-briefs.js';

const workspace = {
  path: 'C:/worktrees/rcp-17',
  branch: 'eps5000/rcp-17-fix',
  base_ref: 'origin/main',
};
const item = {
  id: 'RCP-17',
  title: 'Repair the reload jump',
  type: 'Bug' as const,
  acceptance: ['ACCEPTANCE_SENTINEL_DO_NOT_COPY'],
  workflow_notes: 'WORKFLOW_SENTINEL_DO_NOT_COPY',
};
const head_sha = 'a'.repeat(40);

function brief(role: WorkerRole): string {
  const agent_label = `rcp-17-${role}`;
  if (role === 'reviewer')
    return composeWorkerBrief({
      role,
      item,
      workspace,
      agent_label,
      head_sha,
      pr: 'https://github.com/example/repo/pull/17',
      implementer_dispatch_id: 'dp_implementer_17',
    });
  if (role === 'takeover')
    return composeWorkerBrief({
      role,
      item,
      workspace,
      agent_label,
      released_lead: 'prior-implementer',
    });
  return composeWorkerBrief({ role, item, workspace, agent_label });
}

describe('DKT-411 worker role briefs', () => {
  it('includes optional tickets to shape and planning documents in a planner brief', () => {
    const text = composeWorkerBrief({
      role: 'planner',
      item,
      workspace,
      agent_label: 'rcp-planner',
      tickets_to_shape: ['RCP-17', 'RCP-18'],
      planning_documents: ['spec.md v3', 'plan.md v4'],
    });
    expect(text).toContain('Tickets to shape: RCP-17, RCP-18');
    expect(text).toContain('Planning documents to read: spec.md v3, plan.md v4');
  });
  it.each<WorkerRole>([
    'implementer',
    'takeover',
    'verifier',
    'reviewer',
    'planner',
    'investigator',
  ])(
    '%s names the item, workspace, role boundaries, report path and finish step without copying source text',
    (role) => {
      const text = brief(role);
      expect(text).toContain('RCP-17');
      expect(text).toContain('Repair the reload jump');
      expect(text).toContain(workspace.path);
      expect(text).toContain(workspace.branch);
      expect(text).toContain(workspace.base_ref);
      expect(text).toContain(`rcp-17-${role}`);
      expect(text).toMatch(/Follow:.*docket-(worker|planner)/);
      expect(text).toContain('park_run');
      expect(text).toContain('orchestrator: true');
      expect(text).toMatch(/Report:/);
      expect(text).toMatch(/Finish:/);
      expect(text).not.toContain(item.acceptance[0]);
      expect(text).not.toContain(item.workflow_notes);
      if (role === 'implementer' || role === 'takeover') {
        expect(text).toMatch(/own.*ticket.*merge/i);
        expect(text).toContain('RED <sha>; GREEN <sha>');
      }
      if (role === 'verifier') {
        expect(text).toMatch(/read.only/i);
        expect(text).toContain('readiness: pass');
        expect(text).toContain('readiness: gaps');
        expect(text).toContain('Inbox bug');
      }
      if (role === 'reviewer') {
        expect(text).toMatch(/read.only/i);
        expect(text).toContain('Inbox bug');
        expect(text).toContain('dp_implementer_17');
      }
      if (role === 'planner') expect(text).toMatch(/shape.*ticket/i);
      if (role === 'investigator') expect(text).toMatch(/reproduce.*bug/i);
    },
  );

  it('binds an exact-head review and a same-branch takeover', () => {
    const review = brief('reviewer');
    expect(review).toContain(head_sha);
    expect(review).toContain('https://github.com/example/repo/pull/17');
    expect(review).toContain(`Head review ${head_sha}: PASS`);
    expect(review).toContain('CHANGES NEEDED');
    expect(review).toMatch(/read.only/i);

    const takeover = brief('takeover');
    expect(takeover).toContain('prior-implementer');
    expect(takeover).toContain(workspace.branch);
    expect(takeover).toMatch(/same branch|existing branch/i);
    expect(takeover).toMatch(/evidence/i);
  });

  it('points the coordinator reference to Docket-composed briefs', () => {
    const path = fileURLToPath(
      new URL('../../../skills/docket-coordinator/references/role-briefs.md', import.meta.url),
    );
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('**Read when:**');
    expect(text).toContain("Docket's stored, versioned role brief");
    expect(
      text.split('\n').filter((line) => line && !line.startsWith('#') && !line.startsWith('**')),
    ).toHaveLength(1);
  });
});
