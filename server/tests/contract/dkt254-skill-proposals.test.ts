import { afterEach, describe, expect, it } from 'vitest';
import { syncBundledFiles } from '../../src/jobs/bundled.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { CLIENT_A } from './harness.js';
import {
  expectForbidden,
  expectConflict,
  expectOk,
  expectValidation,
  startHarness,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function start() {
  h = await startHarness();
  syncBundledFiles(h.server.runtime);
  return h;
}

async function ownerApi() {
  const app = h!.server.app;
  const unlock = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h!.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (method: string, path: string, body?: unknown) => {
    const response = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'x-docket-csrf': cookies.docket_csrf!.value }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : {} };
  };
}

async function skill(project = 'RCP') {
  return (
    expectOk(await h!.call('get_agent_files', { project, file: 'skill:docket-coordinator' }))
      .structured.files as { content: string; version_id: string }[]
  )[0]!;
}

describe('DKT-254 bundled skill proposals', () => {
  it('refuses the DKT-226 project-layer shape and directs a Docket source PR', async () => {
    await start();
    const owner = await ownerApi();
    expect((await owner('POST', '/api/projects', { key: 'DKT', name: 'Docket' })).status).toBe(200);
    const base = await skill('DKT');
    const refused = expectValidation(
      await h!.call('propose_agent_file_change', {
        project: 'DKT',
        file: 'skill:docket-coordinator',
        content: `${base.content}\nSource change in PR #719.\n`,
        reason: 'DKT-226 coordinator change',
        based_on_version_id: base.version_id,
      }),
    );
    expect(refused.message).toContain('Docket repo');
    expect(refused.message).toContain('PR');
    expect((await owner('GET', '/api/needs-you?scope=DKT')).body.agent_file_proposals).toBe(0);
  });

  it('refuses the DKT-206 default-layer shape for a bundled docket-* skill', async () => {
    await start();
    const owner = await ownerApi();
    const base = await skill();
    const refused = expectValidation(
      await h!.call('propose_agent_file_change', {
        file: 'skill:docket-coordinator',
        content: `${base.content}\nChange already in source.\n`,
        reason: 'DKT-206 product change',
        based_on_version_id: base.version_id,
      }),
    );
    expect(refused.message).toContain('Docket repo');
    expect(refused.message).not.toContain('default layer');
    expect((await owner('GET', '/api/needs-you?scope=all')).body.agent_file_proposals).toBe(0);
  });

  it('labels intentional project and default overrides while pending and after approval', async () => {
    await start();
    const owner = await ownerApi();
    const base = await skill();
    for (const project of ['RCP', undefined]) {
      const proposal = expectOk(
        await h!.call('propose_agent_file_change', {
          ...(project ? { project } : {}),
          file: 'skill:docket-coordinator',
          content: `${base.content}\nExplicit local exception.\n`,
          reason: 'Local exception',
          project_override: 'Keep this exception separate from the product source.',
          based_on_version_id: base.version_id,
        }),
      ).structured;
      const listing = await owner('GET', '/api/agent-file-proposals');
      const pending = (listing.body.proposals as Record<string, unknown>[]).find(
        (p) => p.id === proposal.proposal_id,
      )!;
      expect(pending.override_warning).toContain('shadows future bundled updates');
      if (project) expect(pending.override_warning).toContain('project-only');
      const needsYou = await owner('GET', `/api/needs-you?scope=${project ?? 'all'}`);
      expect(needsYou.body.agent_file_override_proposals).toBe(1);
      const approved = await owner(
        'POST',
        `/api/agent-file-proposals/${proposal.proposal_id}/approve`,
        {},
      );
      expect(approved.status).toBe(200);
      expect(approved.body.proposal.override_warning).toContain('shadows future bundled updates');
      expect(
        (await owner('GET', `/api/needs-you?scope=${project ?? 'all'}`)).body
          .agent_file_override_proposals,
      ).toBe(0);
    }
  });

  it('lets only the proposer withdraw a pending proposal and clears Needs You', async () => {
    await start();
    const owner = await ownerApi();
    const run = expectOk(
      await h!.call('claim_lead', { id: 'RCP-17', agent_label: 'proposal-author' }),
    ).structured.run_id as string;
    const proposal = expectOk(
      await h!.call('propose_agent_file_change', {
        project: 'RCP',
        file: 'workflow',
        content: '# Workflow\nAn experiment.\n',
        reason: 'Try a workflow edit',
        based_on_version_id: null,
        run_id: run,
      }),
    ).structured.proposal_id as string;
    expect((await owner('GET', '/api/needs-you?scope=RCP')).body.agent_file_proposals).toBe(1);
    expectForbidden(
      await h!.call(
        'withdraw_decision',
        {
          proposal_id: proposal,
          reason: 'Not my proposal.',
          run_id: run,
        },
        h!.b,
      ),
    );
    const withdrawn = expectOk(
      await h!.call('withdraw_decision', {
        proposal_id: proposal,
        reason: 'The source PR is the right route.',
        run_id: run,
      }),
    ).structured.proposal as Record<string, unknown>;
    expect(withdrawn.state).toBe('withdrawn');
    expect((await owner('GET', '/api/needs-you?scope=RCP')).body.agent_file_proposals).toBe(0);
    const item = await owner('GET', '/api/items/RCP-17');
    expect(
      (item.body.activity as { summary: string }[]).some((a) => a.summary.includes('withdrew')),
    ).toBe(true);
    expectConflict(
      await h!.call('withdraw_decision', {
        proposal_id: proposal,
        reason: 'Twice.',
        run_id: run,
      }),
    );
  });

  it('does not let another session with the same client name withdraw a standalone proposal', async () => {
    await start();
    const otherSession = await h!.connect(CLIENT_A);
    const proposal = expectOk(
      await h!.call('propose_agent_file_change', {
        project: 'RCP',
        file: 'workflow',
        content: '# Workflow\nA standalone edit.\n',
        reason: 'Standalone proposal',
        based_on_version_id: null,
      }),
    ).structured.proposal_id as string;
    expectForbidden(
      await h!.call(
        'withdraw_decision',
        { proposal_id: proposal, reason: 'Different session.' },
        otherSession,
      ),
    );
    expectOk(
      await h!.call('withdraw_decision', { proposal_id: proposal, reason: 'Original session.' }),
    );
  });
});
