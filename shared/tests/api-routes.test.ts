/**
 * The UI API route table (BUILD_SPEC §7; tasks.md T044): every route is
 * declared once, its inputs are strict, and its shape follows the rules the
 * server and the web client rely on.
 */
import { describe, expect, it } from 'vitest';
import { healthWords, noticeWords, NOTICE_STATES } from '../src/notices/wording.js';
import type { z } from 'zod';
import {
  API_GROUPS,
  API_ROUTES,
  EVENT_TYPES,
  FOR_YOU_EVENT_TYPES,
  QUIET_EVENT_TYPES,
  NOTICE_REASONS,
  NOTICE_ROLES,
  NOTICE_KINDS,
  NOTICE_ACTION_WORDS,
  OVERVIEW_STATES,
  ROUTE_IDS,
  agentFileParams,
  roadmapMutationResult,
  roadmapQuery,
  roadmapResponse,
  roadmapPromoteBody,
  roadmapReorderBody,
  approveProposalBody,
  createProjectBody,
  createSharedPartBody,
  decideHoldBody,
  decideOverlapBody,
  patchSharedPartBody,
  putItemSharedBody,
  postItemBranchesBody,
  putRadarBody,
  sharedPartsQuery,
  declineProposalBody,
  onboardingQuery,
  onboardingSessionSchema,
  stepDetailsBody,
  stepDetailsResponse,
  projectSchema,
  driftQuery,
  itemDetailResponse,
  needsYouResponse,
  proposalsQuery,
  createInstallBody,
  installTokenParams,
  putAgentFileBody,
  putWorkflowBody,
  revertAgentFileBody,
  decideBody,
  decisionsQuery,
  diagnosticsQuery,
  isMutation,
  problemSchema,
  releaseResourceBody,
  workspacesQuery,
  needsCsrf,
  patchItemBody,
  pathParams,
  routeLabel,
  validationError,
  workQuery,
  type RouteId,
} from '../src/index.js';

/** BUILD_SPEC §7, the clarification routes, the recovery routes (decision 26), the agent setup routes (decision 29), and `/agent-upload` (§5.10). */
const EXPECTED = [
  // DKT-424: durable chat reads and owner mutations.
  'GET /api/projects/:key/chats/advisor',
  'GET /api/projects/:key/chats/cost',
  'GET /api/projects/:key/documents/advisor-memory.md',
  'PUT /api/projects/:key/documents/advisor-memory.md',
  'GET /api/items/:id/chat',
  'GET /api/chats/:id/messages',
  'POST /api/chats/:id/attachments',
  'GET /api/chats/:id/attachments/:attachmentId/content',
  'GET /api/chats/:id/mentions',
  'GET /api/chats/:id/status',
  'POST /api/chats/:id/messages',
  'POST /api/chats/:id/read',
  'DELETE /api/chats/:id/messages/:messageId',
  'POST /api/chats/:id/stop',
  'POST /api/chats/:id/turns/:turn/retry',
  'GET /api/projects/:key/chat-settings',
  'PUT /api/projects/:key/chat-settings',
  // DKT-441: owner worker storage and holds.
  'GET /api/workers',
  'GET /api/worker-machines',
  'POST /api/worker-machines',
  'PUT /api/worker-machines/:id',
  'GET /api/projects/:key/worker-machines/:id/sandbox',
  'PUT /api/projects/:key/worker-machines/:id/sandbox',
  'GET /api/projects/:key/worker-settings',
  'PUT /api/projects/:key/worker-settings',
  'PUT /api/projects/:key/hold',
  'PUT /api/items/:id/hold',
  'POST /api/dispatches/:id/messages',
  'POST /api/dispatches/:id/stop',
  'POST /api/dispatches/:id/box-gone',
  'POST /api/session/unlock',
  'POST /api/session/lock',
  'POST /api/session/rotate-key',
  'GET /api/bootstrap',
  'GET /api/needs-you',
  'GET /api/overview',
  'GET /api/overview/items',
  'GET /api/brief',
  'GET /api/usage',
  'GET /api/notices',
  'GET /api/notices/:id',
  'POST /api/notices/:id/acknowledge',
  'POST /api/notices/:id/undo',
  'POST /api/notices/:id/useful',
  'GET /api/usage/items/:id',
  'GET /api/usage/limits',
  'GET /api/usage/settings',
  'PUT /api/usage/settings',
  'GET /api/sync/usage',
  'POST /api/sync/usage',
  'GET /api/work',
  'GET /api/burndown',
  'GET /api/items/:id',
  'GET /api/items/:id/activity',
  'GET /api/runs/:id/custody',
  'GET /api/items/:id/critical-path',
  'GET /api/projects/:key/no-epic',
  'GET /api/projects/:key/pick-epic',
  'POST /api/items',
  'PATCH /api/items/:id',
  'GET /api/diagnostics/calls',
  'POST /api/items/:id/archive',
  'POST /api/items/:id/unarchive',
  'POST /api/archive',
  'POST /api/items/:id/cancel',
  // DKT-153: Start planning and Withdraw on an epic.
  'POST /api/items/:id/planning-request',
  'DELETE /api/items/:id/planning-request',
  // DKT-303: the owner's roadmap gestures.
  'POST /api/roadmap/reorder',
  'POST /api/roadmap/promote',
  // DKT-301: the bounded ranked/candidate read and next to start.
  'GET /api/roadmap',
  'DELETE /api/items/:id/status-pin',
  'POST /api/items/:id/work',
  'POST /api/items/:id/workers',
  'DELETE /api/items/:id/work/:stepId',
  'POST /api/items/:id/checks',
  'DELETE /api/items/:id/checks/:checkId',
  'POST /api/items/:id/human-review',
  'PATCH /api/items/:id/human-review/:hrId',
  'DELETE /api/items/:id/human-review/:hrId',
  'POST /api/items/:id/notes',
  'POST /api/items/:id/owner-steps/preapprove',
  'POST /api/items/:id/split',
  'POST /api/items/:id/answer',
  'POST /api/items/:id/release',
  'POST /api/items/:id/handoff-epic',
  'POST /api/items/:id/return-to-ready',
  'POST /api/items/:id/idle',
  'DELETE /api/links/:linkId',
  'GET /api/reports/delivery',
  'GET /api/reports/estimates',
  'GET /api/review/:id',
  'POST /api/review/:id/decisions',
  'POST /api/review/:id/decisions-with-failed-checks',
  'POST /api/review/:id/failed-check-waivers',
  'POST /api/review/:id/refresh',
  // DKT-60 FR-107 (UI_SPEC §6.1): the owner's review-move card.
  'POST /api/review-moves/:moveId/decision',
  'POST /api/projects/:key/review-moves/approve-all',
  // DKT-60 FR-207, FR-306 (contract DKT-73): Approve and install, and the self-ready card.
  'POST /api/onboarding/:id/kit',
  'POST /api/items/:id/self-ready/acknowledge',
  'POST /api/deferred/:hrId/follow-up',
  'GET /api/labels/:project/:name',
  'POST /api/labels/:project/:name/move-to-ready',
  'GET /api/agents',
  'GET /api/settings',
  'GET /api/settings/agent-token',
  'PATCH /api/projects/:key',
  'DELETE /api/projects/:key',
  'POST /api/projects/:key/pause',
  'POST /api/projects/:key/resume',
  'GET /api/decisions',
  'GET /api/grants',
  'GET /api/grants/history',
  'POST /api/grants',
  'POST /api/grants/:id/withdraw',
  'POST /api/decisions',
  'POST /api/decisions/:id/build',
  'POST /api/decisions/:id/confirm',
  'POST /api/decisions/:id/withdraw',
  'GET /api/search',
  'GET /api/documents/:versionId',
  'GET /api/documents/:versionId/content',
  'POST /api/import/jira/dry-run',
  'GET /api/import/jira/:id',
  'POST /api/import/jira/:id/commit',
  'DELETE /api/import/jira/:id',
  'POST /api/mutations/:id/undo',
  'GET /api/workspaces',
  'GET /api/workspaces/cleanup',
  'POST /api/resources/:id/release',
  'GET /api/resource-register',
  'GET /api/resource-register/host-list',
  'GET /api/resource-register/coverage',
  'POST /api/resource-register/intents',
  'POST /api/resource-register/host-intents',
  'POST /api/resource-register/coverage/host-observation',
  'POST /api/resource-register/:id/receipt',
  'POST /api/resource-register/:id/host-receipt',
  'POST /api/resource-register/:id/outcome',
  'POST /api/resource-register/:id/host-outcome',
  'POST /api/resource-register/:id/renew',
  'POST /api/resource-register/:id/host-renew',
  'POST /api/resource-register/:id/transfer',
  'POST /api/resource-register/:id/release',
  'POST /api/resource-register/:id/host-release',
  'POST /api/resource-register/:id/host-settle',
  'POST /api/resource-register/:id/owner-disposition',
  'GET /api/runs/:runId/task-budget',
  'POST /api/runs/:runId/budget-stop',
  'POST /api/runs/:runId/unpushed-handled',
  // Agent setup (decision 29; BUILD_SPEC §7; B21).
  'GET /api/agent-files',
  'GET /api/agent-files/:key',
  'PUT /api/agent-files/:key',
  'PUT /api/chats/:id/agent',
  'POST /api/agent-files/:key/revert',
  'GET /api/projects/:key/workflow',
  'PUT /api/projects/:key/workflow',
  'POST /api/installs',
  'GET /api/installs',
  'POST /api/installs/:id/check',
  'GET /api/install-state',
  'GET /api/push-target',
  'POST /api/push-target/test',
  'POST /api/questions/:id/dismiss',
  // DKT-306: several questions, answered one at a time.
  'GET /api/items/:id/questions',
  'POST /api/items/:id/questions/send',
  'POST /api/items/:id/questions/recommend',
  'POST /api/questions/:id/answer',
  'POST /api/questions/:id/undo',
  'POST /api/questions/:id/later',
  'POST /api/questions/discuss',
  'POST /api/questions/:id/successor',
  'GET /api/questions/:id/successor',
  'GET /install/:token',
  'GET /api/install-overview',
  'POST /api/installs/:id/uninstall',
  'POST /api/installs/:id/mark-removed',
  'GET /uninstall/:token',
  'POST /uninstall/:token/report',
  // Decision 30 (BUILD_SPEC §7): proposals and drift
  'GET /api/agent-file-proposals',
  'POST /api/agent-file-proposals/:id/approve',
  'POST /api/agent-file-proposals/:id/decline',
  'GET /api/drift',
  'POST /api/drift/:id/adopt',
  'POST /api/drift/:id/restore',
  'POST /api/drift/:id/keep-local',
  // Decision 31 (BUILD_SPEC §7): new project and the onboarding review
  'POST /api/projects',
  'GET /api/onboarding',
  'POST /api/onboarding/:id/reviewed',
  // Decision 36 (B38): shared changes and the conflict radar.
  'GET /api/projects/:key/shared-parts',
  'POST /api/projects/:key/shared-parts',
  'PATCH /api/shared-parts/:id',
  'GET /api/items/:id/shared',
  'PUT /api/items/:id/shared',
  // B40: the owner sets or clears the item's branch for the radar; B41: adds or removes one.
  'POST /api/items/:id/shared/branches',
  'POST /api/overlaps/:id/decide',
  // Decision 39 (B46): the owner's overrule, and Settings → Overlap handling.
  'POST /api/overlaps/:id/overrule',
  'POST /api/design-reviews/:id/decide',
  'GET /api/settings/overlap-handling',
  'PUT /api/settings/overlap-handling',
  // Decision 49 (B62): the host collector and the GitHub connection.
  'GET /api/sync/:source',
  'POST /api/sync/:source',
  'GET /api/settings/github',
  'PUT /api/settings/github',
  'PUT /api/settings/github/projects/:key',
  'GET /api/items/:id/github',
  'POST /api/undeclared-holds/:id/decide',
  'POST /api/leases/:id/release',
  'GET /api/projects/:key/radar',
  'PUT /api/projects/:key/radar',
  'POST /api/projects/:key/radar/run',
  // Decision 37 (B42): acknowledging a problem, and the owner's choice on a proposed resolution
  'POST /api/problems/acknowledge',
  'POST /api/resolutions/:id/decide',
  // Decision 38 (B44): acknowledging agents' project decisions on Needs you
  'POST /api/decisions/acknowledge',
  // Decision 33 (BUILD_SPEC §7; UI_SPEC §6.3.1a): the step dialog's details editor
  'PATCH /api/items/:id/work/:stepId/details',
  // Decision 33 (B34): the step dialog's contents
  'GET /api/items/:id/work/:stepId',
  'GET /api/stream',
  'POST /agent-upload',
  // DKT-100: updating Docket from its UI (BUILD_SPEC §5.50).
  'GET /api/updater',
  'POST /api/updater/request',
  'POST /api/updater/cancel',
  'POST /api/updater/acknowledge',
  'GET /api/updater/next',
  'POST /api/updater/report',
];

const keysOf = (schema: z.ZodType): string[] => {
  const def = (
    schema as unknown as { _zod: { def: { type: string; shape?: object; in?: z.ZodType } } }
  )._zod.def;
  if (def.type === 'pipe' && def.in) return keysOf(def.in);
  return def.shape ? Object.keys(def.shape) : [];
};

describe('the route table', () => {
  it('has every BUILD_SPEC §7 route, the clarification, recovery, agent setup, proposals and drift, onboarding, shared changes, problem and decision-review routes and /agent-upload, once each', () => {
    const labels = ROUTE_IDS.map((id) => routeLabel(API_ROUTES[id]));
    expect(new Set(labels).size).toBe(labels.length);
    expect([...labels].sort()).toEqual([...EXPECTED].sort());
    expect(labels).toHaveLength(223);
  });

  it('puts each route in a known group, and every group has a route', () => {
    for (const id of ROUTE_IDS) expect(API_GROUPS).toContain(API_ROUTES[id].group);
    for (const group of API_GROUPS) {
      expect(
        ROUTE_IDS.some((id) => API_ROUTES[id].group === group),
        group,
      ).toBe(true);
    }
  });

  it.each(ROUTE_IDS)('%s: params match the path, GET has no body, mutations have one', (id) => {
    const r = API_ROUTES[id as RouteId];
    expect(keysOf(r.params).sort()).toEqual(pathParams(r.path).sort());
    if (r.method === 'GET') expect(r.body).toBeNull();
    else expect(r.body).not.toBeNull();
    expect(isMutation(r)).toBe(r.method !== 'GET');
  });

  it.each(ROUTE_IDS)('%s: params, query and body are strict', (id) => {
    const r = API_ROUTES[id as RouteId];
    for (const schema of [r.params, r.query, r.body]) {
      if (!schema) continue;
      const result = schema.safeParse({ zz_unknown: 1 });
      expect(result.success).toBe(false);
      expect(result.error!.issues.some((i) => i.code === 'unrecognized_keys')).toBe(true);
    }
  });

  it.each(ROUTE_IDS)('%s: an undoable route returns a mutation_id', (id) => {
    const r = API_ROUTES[id as RouteId];
    if (!r.undoable) return;
    expect(r.response.kind).toBe('json');
    if (r.response.kind === 'json') expect(keysOf(r.response.schema)).toContain('mutation_id');
  });

  it('auth: host register routes use the host capability; other routes retain their credentials', () => {
    for (const id of ROUTE_IDS) {
      const r = API_ROUTES[id];
      const expected =
        r.path === '/api/session/unlock'
          ? 'none'
          : r.path === '/agent-upload'
            ? 'bearer'
            : r.path === '/install/:token' || r.path.startsWith('/uninstall/')
              ? 'token'
              : id.startsWith('resourceRegister.host') ||
                  id === 'runs.taskBudget' ||
                  id === 'runs.budgetStop'
                ? 'host'
                : 'session';
      expect(r.auth, id).toBe(expected);
      expect(needsCsrf(r), id).toBe(expected === 'session' && r.method !== 'GET');
    }
  });

  it('upload routes are multipart; every other body is JSON', () => {
    for (const id of ROUTE_IDS) {
      expect(API_ROUTES[id].bodyKind, id).toBe(
        id === 'agentUpload.post' || id === 'chats.uploadAttachment' ? 'multipart' : 'json',
      );
    }
  });
});

describe('strict inputs reuse the MCP did-you-mean message', () => {
  it('names an unknown body key and suggests the closest field', () => {
    const r = patchItemBody.safeParse({ expected_verison: 3, title: 'x' });
    const err = validationError('PATCH /api/items/:id', patchItemBody, r.error!);
    expect(err.code).toBe('validation');
    expect(err.message).toContain(
      'Unknown field "expected_verison"; did you mean "expected_version"?',
    );
    expect(err.details?.unknown).toEqual([
      { field: 'expected_verison', suggestion: 'expected_version' },
    ]);
  });

  it('names an unknown query key too', () => {
    const r = workQuery.safeParse({ layuot: 'map' });
    const err = validationError('GET /api/work', workQuery, r.error!);
    expect(err.message).toContain('Unknown field "layuot"; did you mean "layout"?');
  });
});

describe('field rules', () => {
  it('agent files: a key is agents_block or skill:<name>; a project layer needs a project, service takes none', () => {
    const key = (v: string) => agentFileParams.safeParse({ key: v }).success;
    expect(key('agents_block')).toBe(true);
    expect(key('skill:docket-worker')).toBe(true);
    for (const bad of ['readme', 'skill:', 'skill:Worker', `skill:${'a'.repeat(61)}`]) {
      expect(key(bad), bad).toBe(false);
    }
    const put = { content: '# Worker\n', expected_version: 0 };
    expect(putAgentFileBody.safeParse({ ...put, layer: 'service' }).success).toBe(true);
    expect(putAgentFileBody.safeParse({ ...put, layer: 'project', project: 'RCP' }).success).toBe(
      true,
    );
    expect(putAgentFileBody.safeParse({ ...put, layer: 'project' }).success).toBe(false);
    expect(putAgentFileBody.safeParse({ ...put, layer: 'service', project: 'RCP' }).success).toBe(
      false,
    );
    expect(putAgentFileBody.safeParse({ ...put, layer: 'bundled' }).success).toBe(false);
    expect(putAgentFileBody.safeParse({ ...put, layer: 'service', content: '' }).success).toBe(
      false,
    );
    expect(
      putAgentFileBody.safeParse({ ...put, layer: 'service', content: 'x'.repeat(50_001) }).success,
    ).toBe(false);
    // Content is kept exactly as written: not trimmed.
    expect(putAgentFileBody.parse({ ...put, layer: 'service', content: ' x \n' }).content).toBe(
      ' x \n',
    );
    expect(revertAgentFileBody.safeParse({ layer: 'project' }).success).toBe(false);
    for (const id of ['agentFiles.put', 'agentFiles.revert', 'workflow.put'] as const) {
      expect(API_ROUTES[id].undoable, id).toBe(true);
    }
  });

  it('workflow notes: 0–10,000 characters, so an empty version clears them', () => {
    expect(putWorkflowBody.safeParse({ content_md: '', expected_version: 3 }).success).toBe(true);
    expect(
      putWorkflowBody.safeParse({ content_md: 'x'.repeat(10_000), expected_version: 0 }).success,
    ).toBe(true);
    expect(
      putWorkflowBody.safeParse({ content_md: 'x'.repeat(10_001), expected_version: 0 }).success,
    ).toBe(false);
    expect(putWorkflowBody.safeParse({ content_md: 'x' }).success).toBe(false);
  });

  it('installs: push needs a path; the token is 43 base64url characters', () => {
    const base = {
      client: 'codex',
      target_kind: 'repo',
      project: 'RCP',
      method: 'command',
    } as const;
    // Decision 50: installs are per project.
    expect(createInstallBody.safeParse({ ...base, target_kind: 'user' }).success).toBe(false);
    expect(
      createInstallBody.safeParse({ client: 'codex', target_kind: 'repo', method: 'command' })
        .success,
    ).toBe(false);
    expect(createInstallBody.safeParse(base).success).toBe(true);
    expect(createInstallBody.safeParse({ ...base, method: 'push' }).success).toBe(false);
    expect(
      createInstallBody.safeParse({ ...base, method: 'push', path: 'C:/Users/me/code/recipes' })
        .success,
    ).toBe(true);
    expect(createInstallBody.safeParse({ ...base, client: 'cursor' }).success).toBe(false);
    expect(installTokenParams.safeParse({ token: 'A'.repeat(43) }).success).toBe(true);
    expect(installTokenParams.safeParse({ token: `${'a'.repeat(41)}-_` }).success).toBe(true);
    for (const bad of ['A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}=`]) {
      expect(installTokenParams.safeParse({ token: bad }).success, bad).toBe(false);
    }
    expect(API_ROUTES['install.download'].response.kind).toBe('file');
    expect(API_ROUTES['installs.create'].undoable).toBe(false);
  });

  it('proposals and drift (decision 30): filters, decision bodies, and which actions are undoable', () => {
    expect(proposalsQuery.safeParse({}).success).toBe(true);
    expect(proposalsQuery.safeParse({ project: 'RCP', state: 'pending' }).success).toBe(true);
    expect(proposalsQuery.safeParse({ state: 'open' }).success).toBe(false);
    expect(driftQuery.safeParse({ project: 'RCP', state: 'kept_local' }).success).toBe(true);
    expect(driftQuery.safeParse({ state: 'pending' }).success).toBe(false);
    expect(approveProposalBody.safeParse({}).success).toBe(true);
    const content = '  edited by the owner\n';
    expect(approveProposalBody.parse({ content, note: 'Tightened.' }).content).toBe(content);
    expect(approveProposalBody.safeParse({ content: 'x'.repeat(50_001) }).success).toBe(false);
    expect(approveProposalBody.safeParse({ note: 'n'.repeat(501) }).success).toBe(false);
    expect(declineProposalBody.safeParse({ note: 'Not this way.' }).success).toBe(true);
    expect(declineProposalBody.safeParse({ content: 'x' }).success).toBe(false);
    const undoable = (id: RouteId) => API_ROUTES[id].undoable;
    expect(undoable('proposals.approve')).toBe(true);
    expect(undoable('drift.adopt')).toBe(true);
    expect(undoable('proposals.decline')).toBe(false);
    expect(undoable('drift.restore')).toBe(false);
    expect(undoable('drift.keepLocal')).toBe(false);
  });

  it('existing responses gain optional decision 30 fields (needs-you count, drift problem, run instructions)', () => {
    expect(problemSchema.shape.kind.options).toContain('agent_files_drift');
    expect(problemSchema.shape.drift_id.safeParse(undefined).success).toBe(true);
    expect(needsYouResponse.shape.agent_file_proposals.safeParse(undefined).success).toBe(true);
    expect(itemDetailResponse.shape.run_instructions.safeParse(undefined).success).toBe(true);
    expect(
      itemDetailResponse.shape.run_instructions.safeParse([
        {
          run_id: 'run_1',
          install_id: 'ins_1',
          files: [
            {
              key: 'skill:docket-worker',
              name: 'docket-worker',
              source: 'project',
              version_no: 2,
              edited_locally: true,
              drift_id: 'dft_1',
            },
          ],
        },
      ]).success,
    ).toBe(true);
  });

  it('new project and onboarding (decision 31): bodies, filters, and nothing undoable', () => {
    const body = { key: 'GF', name: 'Gameflow' };
    expect(createProjectBody.safeParse(body).success).toBe(true);
    expect(
      createProjectBody.safeParse({ ...body, color: '#2b8a3e', default_satisfied_when: 'merged' })
        .success,
    ).toBe(true);
    expect(createProjectBody.safeParse({ key: 'GF' }).success).toBe(false);
    expect(createProjectBody.safeParse({ ...body, key: 'gf' }).success).toBe(false);
    expect(createProjectBody.safeParse({ ...body, name: 'x'.repeat(101) }).success).toBe(false);
    expect(createProjectBody.safeParse({ ...body, color: 'green' }).success).toBe(false);
    expect(
      createProjectBody.safeParse({ ...body, default_satisfied_when: 'shipped' }).success,
    ).toBe(false);
    expect(onboardingQuery.safeParse({}).success).toBe(true);
    expect(onboardingQuery.safeParse({ project: 'GF', state: 'ready_for_review' }).success).toBe(
      true,
    );
    expect(onboardingQuery.safeParse({ state: 'pending' }).success).toBe(false);
    expect(API_ROUTES['projects.create'].undoable).toBe(false);
    expect(API_ROUTES['projects.create'].group).toBe('settings');
    expect(API_ROUTES['onboarding.reviewed'].undoable).toBe(false);
  });

  it('step details (decision 33): details ≤ 10,000 or null, expected_version required, undoable', () => {
    expect(stepDetailsBody.safeParse({ details: '## Notes', expected_version: 0 }).success).toBe(
      true,
    );
    expect(stepDetailsBody.safeParse({ details: null, expected_version: 3 }).success).toBe(true);
    expect(
      stepDetailsBody.safeParse({ details: 'x'.repeat(10_000), expected_version: 1 }).success,
    ).toBe(true);
    expect(
      stepDetailsBody.safeParse({ details: 'x'.repeat(10_001), expected_version: 1 }).success,
    ).toBe(false);
    expect(stepDetailsBody.safeParse({ details: 'x' }).success).toBe(false);
    expect(stepDetailsBody.safeParse({ expected_version: 1 }).success).toBe(false);
    expect(
      stepDetailsBody.safeParse({ details: 'x', expected_version: 1, source: 'GF-1' }).success,
    ).toBe(false);
    const route = API_ROUTES['steps.details'];
    expect([route.method, route.group, route.undoable]).toEqual(['PATCH', 'steer', true]);
    expect(Object.keys(stepDetailsResponse.shape)).toEqual(
      expect.arrayContaining(['mutation_id', 'step']),
    );
  });

  it('existing responses gain optional decision 31 fields (onboarding reviews, created_by)', () => {
    expect(needsYouResponse.shape.onboarding_reviews.safeParse(undefined).success).toBe(true);
    const session = {
      id: 'onb_1',
      project: 'GF',
      project_name: 'Gameflow',
      started_by: 'claude · orca-w3',
      run_id: null,
      state: 'ready_for_review',
      summary: 'Created 12 items in Planning.',
      questions: ['Is the editor in scope?'],
      changes: { created: 12, enriched: 7, documents: 3, decisions: 2, proposals: 1 },
      workflow_proposal_id: 'afp_1',
      started_at: '2026-11-18T10:00:00Z',
      finished_at: '2026-11-18T10:40:00Z',
      reviewed_at: null,
    };
    expect(onboardingSessionSchema.safeParse(session).success).toBe(true);
    expect(needsYouResponse.shape.onboarding_reviews.safeParse([session]).success).toBe(true);
    const project = {
      key: 'GF',
      name: 'Gameflow',
      short_name: 'Gameflow',
      color: '#2b8a3e',
      default_satisfied_when: 'done',
      version: 1,
    };
    expect(projectSchema.safeParse(project).success).toBe(true);
    expect(projectSchema.safeParse({ ...project, created_by: null }).success).toBe(true);
    expect(projectSchema.safeParse({ ...project, created_by: 'claude · orca-w3' }).success).toBe(
      true,
    );
  });

  it('recovery: workspaces filter by scope and one state; release takes an optional note ≤ 500', () => {
    expect(workspacesQuery.parse({})).toEqual({ scope: 'all' });
    expect(workspacesQuery.parse({ scope: 'RCP', state: 'at_risk' })).toEqual({
      scope: 'RCP',
      state: 'at_risk',
    });
    expect(workspacesQuery.safeParse({ state: 'pruned' }).success).toBe(false);
    expect(releaseResourceBody.parse({})).toEqual({});
    expect(releaseResourceBody.parse({ note: 'Stopped it.' })).toEqual({ note: 'Stopped it.' });
    expect(releaseResourceBody.safeParse({ note: 'x'.repeat(501) }).success).toBe(false);
    expect(API_ROUTES['resources.release'].undoable).toBe(true);
    expect(API_ROUTES['runs.unpushedHandled'].undoable).toBe(true);
  });

  it('recovery problems name the run and the resources their actions need', () => {
    const row = {
      kind: 'orphaned_resources',
      item_id: 'RCP-21',
      title: 'Unit conversion table',
      reason: "RCP-21's run ended 03:12 but left: dev server :5173",
      related: [],
      link_id: null,
      run_id: 'run_21',
      resource_ids: ['rsc_1'],
    };
    expect(problemSchema.parse(row)).toEqual(row);
    for (const kind of ['unpushed_work', 'parked_too_long', 'resume_unattended']) {
      expect(problemSchema.safeParse({ ...row, kind }).success, kind).toBe(true);
    }
  });

  it('PATCH /api/items/:id needs expected_version and at least one change', () => {
    expect(patchItemBody.safeParse({ expected_version: 3 }).success).toBe(false);
    expect(patchItemBody.safeParse({ title: 'x' }).success).toBe(false);
    expect(patchItemBody.safeParse({ expected_version: 3, title: 'New title' }).success).toBe(true);
    expect(patchItemBody.safeParse({ expected_version: 3, status: 'done' }).success).toBe(true);
    expect(
      patchItemBody.safeParse({
        expected_version: 3,
        status: 'done',
        override_reason: 'Owner accepts the manual verification.',
      }).success,
    ).toBe(true);
    expect(
      patchItemBody.safeParse({ expected_version: 3, override_reason: 'No status move' }).success,
    ).toBe(false);
    expect(patchItemBody.safeParse({ expected_version: 3, title: 't'.repeat(201) }).success).toBe(
      false,
    );
  });

  it('review verdicts: changes needs a note and into; approve takes an optional note', () => {
    const ok = (v: object) => decideBody.safeParse({ round: 1, verdicts: [v] }).success;
    expect(ok({ hr_item_id: 'hr_a', kind: 'approve' })).toBe(true);
    // Owner decision 35: approve with a note, kept for the item, the epic or the project.
    expect(ok({ hr_item_id: 'hr_a', kind: 'approve', note: 'x' })).toBe(true);
    for (const keep of ['item', 'epic', 'project']) {
      expect(ok({ hr_item_id: 'hr_a', kind: 'approve', note: 'x', keep })).toBe(true);
    }
    expect(ok({ hr_item_id: 'hr_a', kind: 'approve', note: 'x', keep: 'label' })).toBe(false);
    expect(ok({ hr_item_id: 'hr_a', kind: 'approve', keep: 'epic' })).toBe(false);
    expect(ok({ hr_item_id: 'hr_a', kind: 'approve', note: 'n'.repeat(4_001) })).toBe(false);
    expect(ok({ hr_item_id: 'hr_a', kind: 'defer', note: 'x', keep: 'project' })).toBe(false);
    expect(ok({ hr_item_id: 'hr_a', kind: 'changes', note: 'x', into: 'bug', keep: 'item' })).toBe(
      false,
    );
    expect(ok({ hr_item_id: 'hr_a', kind: 'changes', note: 'Fix it' })).toBe(false);
    expect(ok({ hr_item_id: 'hr_a', kind: 'changes', note: 'Fix it', into: 'bug' })).toBe(true);
    expect(ok({ hr_item_id: 'hr_a', kind: 'defer', follow: 'ticket' })).toBe(false);
    expect(
      ok({
        hr_item_id: 'hr_a',
        kind: 'defer',
        move: {
          reason: 'Needs a separate phone pass',
          destination: { create_ticket: true },
        },
      }),
    ).toBe(true);
    expect(ok({ hr_item_id: 'hr_a', kind: 'approve', follow: 'ticket' })).toBe(false);
  });

  it('query values arrive as strings and are typed on the way in', () => {
    expect(diagnosticsQuery.parse({})).toEqual({ days: 7 });
    expect(diagnosticsQuery.parse({ days: '3' })).toEqual({ days: 3 });
    expect(diagnosticsQuery.safeParse({ days: '8' }).success).toBe(false);
    expect(decisionsQuery.parse({ project: 'RCP', include_inactive: 'true' })).toMatchObject({
      include_inactive: true,
    });
    expect(decisionsQuery.parse({ project: 'RCP', include_inactive: 'false' })).toMatchObject({
      include_inactive: false,
    });
    expect(decisionsQuery.safeParse({ project: 'RCP', scope_kind: 'epic' }).success).toBe(false);
    expect(workQuery.parse({})).toEqual({ scope: 'all', layout: 'board' });
  });

  it('shared changes (decision 36): bodies, normalised keys, the Ready override, what is undoable', () => {
    const part = createSharedPartBody.parse({
      key: 'Table: Decks',
      paths: ['./db/migrations/**'],
      single_writer: true,
    });
    expect(part).toMatchObject({ key: 'table:decks', paths: ['db/migrations/**'] });
    expect(createSharedPartBody.safeParse({ key: 'table:decks', kind: 'model' }).success).toBe(
      false,
    );
    expect(createSharedPartBody.safeParse({ key: 'decks' }).success).toBe(false);
    expect(patchSharedPartBody.safeParse({ expected_version: 1, archived: true }).success).toBe(
      true,
    );
    expect(patchSharedPartBody.safeParse({ expected_version: 1, note: null }).success).toBe(true);
    expect(patchSharedPartBody.safeParse({ expected_version: 1 }).success).toBe(false);
    expect(patchSharedPartBody.safeParse({ expected_version: 1, key: 'model:X' }).success).toBe(
      false,
    );
    expect(sharedPartsQuery.parse({ include_archived: 'true' })).toEqual({
      include_archived: true,
    });
    // The owner's declaration: the agent rules, and new parts may be single-writer.
    expect(putItemSharedBody.safeParse({ none: true }).success).toBe(true);
    expect(
      putItemSharedBody.safeParse({
        changes: [{ part: 'model:Token', change: 'change' }],
        new_parts: [{ key: 'model:Token', single_writer: true }],
      }).success,
    ).toBe(true);
    expect(putItemSharedBody.safeParse({}).success).toBe(false);
    expect(
      decideOverlapBody.safeParse({ decision: 'compatible', note: 'Disjoint fields' }).success,
    ).toBe(true);
    expect(decideOverlapBody.safeParse({ decision: 'sequence' }).success).toBe(true);
    expect(decideOverlapBody.safeParse({ decision: 'sequence', note: 'x' }).success).toBe(false);
    expect(decideOverlapBody.safeParse({ decision: 'merge' }).success).toBe(false);
    expect(decideHoldBody.safeParse({ decision: 'add' }).success).toBe(true);
    expect(decideHoldBody.safeParse({ decision: 'send_back', note: 'Split it' }).success).toBe(
      true,
    );
    expect(putRadarBody.safeParse({ repo_path: null }).success).toBe(true);
    expect(putRadarBody.safeParse({ repo_path: 'gameflow', main_branch: 'develop' }).success).toBe(
      true,
    );
    expect(putRadarBody.safeParse({}).success).toBe(false);
    // The Ready gate's owner override (BUILD_SPEC §5.21).
    expect(
      patchItemBody.safeParse({
        expected_version: 3,
        status: 'ready',
        override_reason: 'Docs only',
      }).success,
    ).toBe(true);
    expect(
      patchItemBody.safeParse({ expected_version: 3, priority: 1, override_reason: 'x' }).success,
    ).toBe(false);
    // B41: the owner adds or removes one of the item's branches for the radar, undoable.
    for (const op of ['add', 'remove']) {
      expect(
        postItemBranchesBody.safeParse({ op, branch: 'eps5000/gf-239-visual-shell' }).success,
      ).toBe(true);
    }
    expect(postItemBranchesBody.safeParse({ op: 'add' }).success).toBe(false);
    expect(postItemBranchesBody.safeParse({ op: 'set', branch: 'a' }).success).toBe(false);
    expect(postItemBranchesBody.safeParse({ op: 'add', branch: null }).success).toBe(false);
    expect(postItemBranchesBody.safeParse({ op: 'add', branch: 'x'.repeat(201) }).success).toBe(
      false,
    );
    const undoable = [
      'sharedParts.create',
      'sharedParts.update',
      'itemShared.put',
      'itemShared.branches',
      // Decision 39: overruling an automatic outcome.
      'overlaps.overrule',
      'designReviews.decide',
    ] as const;
    for (const id of ROUTE_IDS.filter((r) => API_ROUTES[r].group === 'shared')) {
      expect(API_ROUTES[id].undoable, id).toBe((undoable as readonly string[]).includes(id));
    }
  });
});

describe('roadmap gesture bodies (DKT-303)', () => {
  const base = { expected_revision: 3, epic_id: 'DKT-3' };
  const ok = (schema: z.ZodType, body: object) => schema.safeParse({ ...base, ...body }).success;

  it('reorder takes exactly one global-neighbour anchor, never the epic itself', () => {
    expect(ok(roadmapReorderBody, { before_id: 'GF-1' })).toBe(true);
    expect(ok(roadmapReorderBody, { after_id: 'GF-1' })).toBe(true);
    expect(ok(roadmapReorderBody, {})).toBe(false);
    expect(ok(roadmapReorderBody, { before_id: 'GF-1', after_id: 'DKT-1' })).toBe(false);
    expect(ok(roadmapReorderBody, { before_id: 'DKT-3' })).toBe(false);
    expect(ok(roadmapReorderBody, { after_id: 'DKT-3' })).toBe(false);
  });

  it('promote takes at most one anchor (none appends), never the epic itself', () => {
    expect(ok(roadmapPromoteBody, {})).toBe(true);
    expect(ok(roadmapPromoteBody, { before_id: 'GF-1' })).toBe(true);
    expect(ok(roadmapPromoteBody, { after_id: 'GF-1' })).toBe(true);
    expect(ok(roadmapPromoteBody, { before_id: 'GF-1', after_id: 'DKT-1' })).toBe(false);
    expect(ok(roadmapPromoteBody, { before_id: 'DKT-3' })).toBe(false);
    expect(ok(roadmapPromoteBody, { after_id: 'DKT-3' })).toBe(false);
  });

  it('a move that changes nothing answers unchanged, without a mutation_id to undo', () => {
    const order = { epic_id: 'DKT-3', rank: 1, revision: 3, order: ['DKT-3'] };
    expect(roadmapMutationResult.safeParse({ ...order, unchanged: true }).success).toBe(true);
    expect(roadmapMutationResult.safeParse({ ...order, mutation_id: 'mut_1' }).success).toBe(true);
    // Exactly one of the two: a change is undoable, an unchanged answer is not.
    expect(roadmapMutationResult.safeParse(order).success).toBe(false);
    expect(
      roadmapMutationResult.safeParse({ ...order, mutation_id: 'mut_1', unchanged: true }).success,
    ).toBe(false);
  });
});

describe('roadmap read (DKT-301)', () => {
  const parse = (q: object) => roadmapQuery.safeParse(q);

  it('is a strict read route with defaults and bounded limits', () => {
    expect(API_ROUTES['roadmap.get']).toMatchObject({ method: 'GET', path: '/api/roadmap' });
    expect(parse({})).toMatchObject({
      success: true,
      data: { project: 'all', limit: 20, candidate_limit: 20 },
    });
    expect(parse({ project: 'GF', limit: '1', candidate_limit: '2' })).toMatchObject({
      success: true,
      data: { project: 'GF', limit: 1, candidate_limit: 2 },
    });
    expect(parse({ limit: '0' }).success).toBe(false);
    expect(parse({ limit: '101' }).success).toBe(false);
    expect(parse({ candidate_limit: '0' }).success).toBe(false);
    expect(parse({ rank: '1' }).success).toBe(false);
    expect(parse({ cursor: '' }).success).toBe(false);
  });

  it('answers a typed page of two independent lists and one suggestion', () => {
    const page = { total: 0, rows: [], next_cursor: null };
    const res = { revision: 1, project: 'all', ranked: page, candidates: page };
    expect(roadmapResponse.safeParse({ ...res, next_to_start: null }).success).toBe(true);
    expect(
      roadmapResponse.safeParse({
        ...res,
        next_to_start: { id: 'DKT-3', rank: 5, reason: 'needs a producer' },
      }).success,
    ).toBe(true);
    expect(roadmapResponse.safeParse(res).success).toBe(false);
  });
});

const example = {
  amount: 3,
  laterAmount: 5,
  tickets: 16,
  laterTickets: 25,
  usualTickets: 6,
  share: 17,
  outsideShare: 18,
  agentShare: 22,
  session: 'The coordinator',
  ticket: 'DKT-486',
  contextTokens: '850,000',
  bug: 'DKT-9540',
  readTime: '5:30 am',
  provider: 'Codex',
  limitPoints: 13,
  usualPoints: 3,
  acknowledgedAt: '8:20 pm',
  acknowledgedAmount: 3,
  combinedAmount: 4,
  repeatInterval: 'this week',
  agentTokensUsed: '0.2M',
  agentTokenLimit: '1M',
  limitWindow: 'weekly',
};

const cases = {
  busy: [
    'Busier than usual.',
    'Agents used about 3 times the typical amount in the last 3 hours, because 16 tickets are being worked on instead of about 6. Nothing looks wrong.',
  ],
  grew: [
    'Still getting busier.',
    'Agents used about 5 times the typical amount in the last 3 hours, because more sessions are working. Nothing looks wrong. You acknowledged this at 8:20 pm, when it was about 3 times.',
  ],
  look: [
    'One session is using far more than usual.',
    'The coordinator used 17% of everything in the last 3 hours. Docket is reading its log to find out why.',
  ],
  bug: [
    'One session is using far more than usual.',
    'The coordinator used 17% of everything in the last 3 hours, because each step re-reads a conversation of about 850,000 tokens. Docket filed DKT-9540 for you to triage.',
  ],
  both: [
    'One session is using far more than usual.',
    'The coordinator used 17% of everything in the last 3 hours, because each step re-reads a conversation of about 850,000 tokens. Docket filed DKT-9540 for you to triage. It’s also busy: about 4 times the typical amount, with 25 tickets being worked on instead of about 6.',
  ],
  again: [
    'It happened again.',
    'The coordinator is re-reading a very long conversation on every step, for the second time this week. Docket added it to DKT-9540, which is still in the Inbox.',
  ],
  agent: [
    'One session is using far more than usual.',
    'DKT-486 used 22% of everything in the last 3 hours. Its log doesn’t show why, so one agent is looking into it. It has used 0.2M of its 1M tokens.',
  ],
  unclear: [
    'One session is using far more than usual.',
    'DKT-486 used 22% of everything in the last 3 hours. Docket and one agent looked and couldn’t tell why. What they found is on DKT-9540 for you to triage.',
  ],
  miss: [
    'Usage isn’t known since 5:30 am.',
    'Docket isn’t getting usage from this PC. It fills in the gap when the reader is back.',
  ],
  outside: [
    'One session outside your tickets is using far more than usual.',
    'It used 18% of everything in the last 3 hours. Docket only counts sessions it can’t place, so it doesn’t look inside them or file a bug.',
  ],
  limit: [
    'The weekly Codex limit is going faster than the work explains.',
    'It rose 13 points in 3 hours; 3 is typical. Docket counted no extra work, so something it can’t see may be using the limit.',
  ],
} as const;

describe('prototype notice wording', () => {
  it.each([
    ['quiet', null, 'ok'],
    ['expected', 'busy', 'ok'],
    ['looking', 'look', 'ok'],
    ['bug', 'bug', 'ok'],
    ['again', 'again', 'ok'],
    ['grew', 'grew', 'ok'],
    ['two', 'both', 'ok'],
    ['ack', null, 'run'],
    ['missing', 'miss', 'miss'],
    ['agent', 'agent', 'ok'],
    ['unclear', 'unclear', 'ok'],
    ['limit', 'limit', 'ok'],
    ['outside', 'outside', 'ok'],
    ['learning', null, 'learn'],
    ['part', null, 'part'],
    ['off', null, 'off'],
  ])('%s uses its prototype notice and health states', (state, notice, health) => {
    expect(OVERVIEW_STATES[state as keyof typeof OVERVIEW_STATES]).toMatchObject({
      notice,
      health,
    });
  });

  it('keeps the approved kind, reason and role vocabulary fixed', () => {
    expect(NOTICE_KINDS).toEqual(['expected', 'unexpected', 'missing']);
    expect(NOTICE_REASONS).toEqual([
      'more_work',
      'longer_conversations',
      'more_steps',
      'very_long_conversation',
      'same_call_repeated',
      'very_large_outputs',
      'many_failures_in_a_row',
      'many_helpers_started',
      'outside_your_tickets',
      'limit_faster_than_work',
      'not_clear',
    ]);
    expect(NOTICE_ROLES).toContain('coordinator');
    expect(NOTICE_ROLES).toContain('verifier');
    expect(NOTICE_ROLES).toContain('outside');
  });

  it('streams exactly three notice updates, none waking owner or agents by default', () => {
    const events = EVENT_TYPES.filter((type) => type.startsWith('notice.'));
    expect(events).toEqual(['notice.raised', 'notice.updated', 'notice.acknowledged']);
    for (const event of events) {
      expect(FOR_YOU_EVENT_TYPES).not.toContain(event);
      expect(QUIET_EVENT_TYPES).toContain(event);
    }
  });

  it('keeps the looking, no-bug-yet and unclear states honest', () => {
    expect(noticeWords('look', example).detail).toContain('reading its log to find out why');
    expect(NOTICE_ACTION_WORDS.noBug).toBe('No bug');
    expect(noticeWords('agent', example).detail).toContain('one agent is looking into it');
    expect(noticeWords('unclear', example).detail).toContain('couldn’t tell why');
  });

  it('covers every notice state', () => {
    expect([...NOTICE_STATES].sort()).toEqual(Object.keys(cases).sort());
  });

  it.each(Object.entries(cases))('%s matches the approved prototype', (state, [title, detail]) => {
    expect(noticeWords(state as keyof typeof cases, example)).toEqual({ title, detail });
  });

  it('uses a single health wording module for quiet, running, learning, off and missing states', () => {
    expect(healthWords('ok', { age: '2 min' })).toBe('Usage checked 2 min ago');
    expect(healthWords('run', { age: '2 min' })).toBe(
      'Usage checked 2 min ago. One notice is still running',
    );
    expect(healthWords('learn', { seen: 31 })).toBe(
      'Learning your usual usage: 31 of 48 working hours seen',
    );
    expect(healthWords('off', {})).toBe('Usage isn’t tracked. Turn it on in Settings');
    expect(healthWords('miss', { readTime: '5:30 am' })).toBe('Usage last read 5:30 am');
    expect(healthWords('part', { age: '2 min', provider: 'Claude' })).toBe(
      'Usage checked 2 min ago. Claude’s plan limit isn’t available',
    );
  });
});
