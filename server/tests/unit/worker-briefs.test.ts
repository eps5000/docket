import { createHash } from 'node:crypto';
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

  it('retains the Orca contract and points Docket-started projects to Docket briefs', () => {
    const path = fileURLToPath(
      new URL('../../../skills/docket-coordinator/references/role-briefs.md', import.meta.url),
    );
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('**Read when:**');
    expect(text).toContain("Docket's stored role brief");
    expect(text).toContain('## By role');
    expect(text).toContain('## Verdicts');
  });
});

// Digests of the exact UTF-8 output of brief(role) on main 1eaa8084.
it('retains the original bytes for every existing worker brief', () => {
  const baseline: Record<WorkerRole, string> = {
    implementer: '4065ff4264e5cbb902777ef307bc0254efca10c2a6692386e7b747bfd2fd4fc7',
    takeover: '3ce3c082b95235869801dc22155ba48056004ed61adf1b80bb13990bcb8c9035',
    planner: '3f12300a5652f8b83644f0a7c967cf5f53dc47ae2396a746ce149c31d4edf72b',
    investigator: 'bde5648dcff80502754c523788d24dc9d684e13a4289ce109fc5881ff47030ea',
    verifier: '934a9040f06b93899668d6c0b6cb548b7d5e5e40550f6df39a7ec2d243b05c86',
    reviewer: '325af9dcf236a70869161f8d13fbe93265fa2b409b7d335c12d8bff82b613d31',
  };
  for (const role of Object.keys(baseline) as WorkerRole[])
    expect(createHash('sha256').update(brief(role)).digest('hex')).toBe(baseline[role]);
});

it('keeps all four producer-requested run briefs byte-identical to 1eaa8084', () => {
  const baseline = {
    planner: '39bd04f09b64f26f06fd329d57701316d163cac398a1a0188a2388960d0de160',
    investigator: 'a43e9e0bd5c05e638c62ee6928f17576bdd4c8a4d14811ae5fc045a749482302',
    verifier: '3711af532768d9f760120d9400aebf37de6c28e6483fa58c808433d26868d817',
    reviewer: '7623f5bab567401604fa275757d061b48f88a067998d5537f08a9de1e6f6bb7d',
  };
  for (const role of Object.keys(baseline) as (keyof typeof baseline)[]) {
    const text = composeWorkerBrief({
      role,
      item,
      workspace,
      run_id: 'run_sample',
      head_sha,
      requested_by: 'producer',
    });
    expect(createHash('sha256').update(text).digest('hex')).toBe(baseline[role]);
  }
});
