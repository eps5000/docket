/**
 * The UI API route contract (tasks.md T046; BUILD_SPEC §3, §7).
 *
 * For every route in the shared route table:
 * - it exists (a valid request never gets the "No API route" 404);
 * - without an owner session it gets 401 (`/agent-upload`: without the
 *   bearer token); unlock is the one route that needs neither, and
 *   `GET /install/:token` (decision 29) needs no session at all: its token
 *   is the credential, so it answers the same with or without one;
 * - a mutation without the CSRF header gets 403;
 * - a bad request gets 400 `validation`: an unknown query key and, for
 *   routes with a body, an unknown body key, each with a did-you-mean when
 *   one is near; a malformed path parameter too;
 * - a valid request gets 501 `unavailable` "Not implemented yet: <METHOD path>"
 *   until a slice implements it, except B2's routes, which keep working.
 *
 * A summary table is printed at the end (PR evidence).
 */
import {
  API_ROUTES,
  ROUTE_IDS,
  needsCsrf,
  routeLabel,
  type ApiRouteDef,
  type RouteId,
} from '@docket/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedId } from '../../src/db/seed/loader.js';
import { syncBundledFiles } from '../../src/jobs/bundled.js';
import {
  ORIGIN,
  PROTECTED_MODE,
  createTestServer,
  parseSetCookies,
  type TestServer,
} from './harness.js';

/** These routes are implemented; the generic route probe supplies no question. */
const QUESTION_ROUTES_WITH_NO_FIXTURE: readonly RouteId[] = [
  'questions.sendNow',
  'questions.recommend',
  'questions.later',
  'questions.discuss',
];

/**
 * Routes that already work, and must keep their behaviour, not answer 501:
 * B2's, quick capture, which calls `items.create` (US1, B7) like `create_item`,
 * US2's read routes (B8, T080; content in us2-api.test.ts), US3's review
 * routes (B9, T094; content in the US3 tests), US11's recovery routes
 * (B10, T100; content in the US11 tests), US5's decisions routes (B12,
 * T115; content in us5-context.test.ts), US6's steer routes (B13, T120;
 * content in the US6 tests), US8's burn-down (B16, T136), US9's Jira
 * import (B17, T141), US13's agent files and Workflow notes (B23, T153,
 * T157; content in agent-files.test.ts and us13-agent-files.test.ts), and
 * US13's install and check (B24, T155, T156; content in installs.test.ts,
 * install-shell.test.ts and push-root.test.ts).
 */
const B2_ROUTES: readonly RouteId[] = [
  'advisorMemory.get',
  'advisorMemory.save',
  'workers.list',
  'workers.message',
  'workers.start',
  'workers.stop',
  'workers.boxGone',
  'workers.machines',
  'workers.createMachine',
  'workers.updateMachine',
  'workers.sandbox',
  'workers.saveSandbox',
  'workers.settings',
  'workers.saveSettings',
  'workers.holdProject',
  'workers.holdEpic',
  'chats.advisor',
  'chats.epic',
  'chats.messages',
  'chats.uploadAttachment',
  'chats.attachmentContent',
  'chats.mentions',
  'chats.status',
  'chats.selectAgent',
  'chats.markRead',
  'chats.send',
  'chats.deleteMessage',
  'chats.stop',
  'chats.retry',
  'chats.settings',
  'chats.weeklyCost',
  'chats.saveSettings',
  'session.unlock',
  'session.lock',
  'session.rotateKey',
  'mutations.undo',
  'stream.get',
  'items.create',
  'bootstrap.get',
  'needsYou.get',
  // DKT-60 FR-107 (DKT-66): an unknown move answers 404.
  'reviewMoves.decide',
  'reviewMoves.approveAll',
  'overview.get',
  'delivery.get',
  'estimateTrends.get',
  'overview.items',
  'brief.get',
  'work.get',
  'items.get',
  'projects.noEpic',
  'items.activity',
  'items.criticalPath',
  'projects.pickEpic',
  'agents.list',
  'runs.custody',
  'runs.taskBudget',
  'runs.budgetStop',
  'search.get',
  // US3 (B9, T094): the packet screen, the deferred follow-up and human review items.
  'review.get',
  'review.decide',
  'review.decideWithFailedChecks',
  'review.failedCheckWaivers',
  'review.refresh',
  'deferred.followUp',
  'humanReview.add',
  'humanReview.update',
  'humanReview.remove',
  // US11 (B10, T100): Agents → Workspaces and the two recovery Problems actions.
  'workspaces.list',
  'workspaces.cleanup',
  'resources.release',
  'resourceRegister.list',
  'resourceRegister.hostList',
  'resourceRegister.coverage',
  'resourceRegister.hostCoverage',
  'resourceRegister.intent',
  'resourceRegister.hostIntent',
  'resourceRegister.receipt',
  'resourceRegister.outcome',
  'resourceRegister.renew',
  'resourceRegister.transfer',
  'resourceRegister.release',
  'resourceRegister.hostReceipt',
  'resourceRegister.hostOutcome',
  'resourceRegister.hostRenew',
  'resourceRegister.hostRelease',
  'resourceRegister.hostSettle',
  'resourceRegister.ownerDisposition',
  'runs.unpushedHandled',
  // US4 (B11, T107): removing a link, the project's blocker rule, and Settings (its project rows).
  'links.delete',
  'projects.patch',
  'settings.get',
  // US5 (B12, T115): the Decisions sections.
  'decisions.list',
  'decisions.create',
  'decisions.setBuild',
  'decisions.confirm',
  'decisions.withdraw',
  'grants.list',
  'grants.history',
  'grants.confirm',
  'ownerSteps.preapprove',
  'grants.withdraw',
  'questionSuccessors.review',
  'questionSuccessors.list',
  // US8 (B16, T136): the burn-down card (content in tests/unit/forecast.test.ts and us2-api.test.ts).
  'burndown.get',
  // US6 (B13, T120): steering a ticket (content in the US6 tests).
  'items.answer',
  'questions.dismiss',
  // DKT-668: the question set, answering and taking an answer back work without the switch.
  'questions.set',
  'questions.answer',
  'questions.undo',
  'items.split',
  'items.addNote',
  'items.release',
  'items.handoffEpic',
  'items.returnToReady',
  // Decision 62 (B79): settling an idle ticket (content in b79-midflight.test.ts).
  'items.settleIdle',
  // DKT-88: acknowledging a self-readied ticket (content in dkt88-midflight-record.test.ts).
  'items.acknowledgeSelfReady',
  // DKT-78: Approve and install on the onboarding kit (content in dkt78-kit-approve.test.ts).
  'onboarding.kit',
  'steps.add',
  'steps.remove',
  'checks.add',
  'checks.remove',
  // Decision 33 (B33, T170): the step dialog's details editor (content in checklist-details.test.ts).
  'steps.details',
  // Decision 33 (B34, T172): the step dialog's contents (content in step-dialog-api.test.ts).
  'steps.get',
  // US7 (B14, T124–T125): planning, archive, cancel, the label page and documents
  // (content in us7-planning.test.ts and us7-documents.test.ts).
  'items.patch',
  'items.clearStatusPin',
  'items.archive',
  'items.unarchive',
  'archive.many',
  'items.cancel',
  'labels.get',
  'labels.moveToReady',
  'documents.get',
  'documents.content',
  'agentUpload.post',
  // US10 (B15, T131): Reveal token, deleting a project and the diagnostic log
  // (content in us10-ops.test.ts).
  'settings.agentToken',
  'projects.pause',
  'projects.resume',
  'projects.delete',
  'diagnostics.calls',
  // US9 (B17, T141): the Jira import (content in us9-jira.test.ts and jira-map.test.ts).
  'jira.dryRun',
  'jira.get',
  'jira.commit',
  'jira.cancel',
  // US13 (B23, T153, T157): agent files and Workflow notes.
  'agentFiles.list',
  'agentFiles.get',
  'agentFiles.put',
  'agentFiles.revert',
  'workflow.get',
  'workflow.put',
  // US13 (B24, T155, T156): install and check (content in installs.test.ts).
  'installs.create',
  'installs.list',
  'installs.check',
  // Decision 34 (B36, T175): install state (content in installs.test.ts).
  'installs.state',
  'pushTarget.get',
  'pushTarget.test',
  'install.download',
  // Decision 50 (B64): every project's state, uninstall, and marking a legacy install removed.
  'installs.overview',
  'installs.uninstall',
  'installs.markRemoved',
  'uninstall.download',
  'uninstall.report',
  // US14 (B27a, T160): proposals (content in us14-proposals.test.ts).
  'proposals.list',
  'proposals.approve',
  'proposals.decline',
  // US14 (B27b, T161): drift (content in us14-drift.test.ts).
  'drift.list',
  'drift.adopt',
  'drift.restore',
  'drift.keepLocal',
  // US15 (B30, T164–T165): new project and the onboarding review.
  'projects.create',
  'onboarding.list',
  'onboarding.reviewed',
  // Decision 36 (B38, T182; B39, T183–T184): the registry, the declaration, the reads, the
  // decisions, lease release and the radar (content in us18-shared-contracts.test.ts).
  'sharedParts.list',
  'sharedParts.create',
  'sharedParts.update',
  'itemShared.get',
  'itemShared.put',
  // B40, B41: the item's branches for the radar.
  'itemShared.branches',
  'radar.get',
  'overlaps.decide',
  // Decision 39 (B46): overrule and Settings → Overlap handling (content in b46-overlaps.test.ts).
  'overlaps.overrule',
  'designReviews.decide',
  'overlapHandling.get',
  'overlapHandling.set',
  'undeclaredHolds.decide',
  'leases.release',
  'radar.settings',
  'radar.run',
  // Decision 37 (B42, T186–T188): acknowledging a problem and deciding a proposed resolution
  // (content in b42-problems.test.ts).
  'problems.acknowledge',
  'resolutions.decide',
  // Decision 38 (B44, T193): acknowledging agents' project decisions (content in
  // project-decision-review.test.ts).
  'decisions.acknowledge',
  // Decision 49 (B62): the host collector and the GitHub connection (content in
  // b62-github.test.ts).
  'sync.source',
  'sync.ingest',
  'github.get',
  'github.set',
  'github.setProject',
  'items.github',
  // Decision 48 (B63): token use (content in b63-usage.test.ts).
  'usage.get',
  'usage.limits',
  'notices.list',
  'notices.read',
  'notices.acknowledge',
  'notices.undo',
  'notices.useful',
  'usage.item',
  'usageSettings.get',
  'usageSettings.set',
  'usageSync.config',
  'usageSync.post',
  // DKT-100: updating Docket from its UI (content in server/tests/contract/updater.test.ts).
  'updater.get',
  'updater.request',
  'updater.cancel',
  'updater.acknowledge',
  'updater.next',
  'updater.report',
  // DKT-153: the owner's planning request on an epic (content in dkt151-planning-request.test.ts).
  'items.planningRequest',
  'items.planningWithdraw',
  // DKT-303: the owner's roadmap gestures (content in server/tests/contract/roadmap-write.test.ts).
  'roadmap.reorder',
  'roadmap.promote',
  // DKT-301: the ranked read (content in server/tests/contract/roadmap-read.test.ts).
  'roadmap.get',
];

interface Req {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
}

/** A well-formed install token (43 base64url characters) that no install holds. */
const TOKEN = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0-_x';

/** A valid request for every route. */
const VALID: Record<RouteId, Req> = {
  'advisorMemory.get': { params: { key: 'RCP' } },
  'advisorMemory.save': {
    params: { key: 'RCP' },
    body: {
      content_md: '- RCP-1 is active (owner, 2026-12-12)\n',
      expected_version: 0,
      idempotency_key: 'route-matrix-advisor-memory',
    },
  },
  'workers.list': { query: { project: 'RCP' } },
  'workers.message': {
    params: { id: 'dp_01M9M5AYQSCZJQQGFS34W6SFNP' },
    body: { text: 'Please check the edge case.', idempotency_key: 'route-matrix-worker-message' },
  },
  'workers.start': {
    params: { id: 'RCP-1' },
    body: { idempotency_key: 'route-matrix-worker-start' },
  },
  'workers.stop': {
    params: { id: 'dp_01M9M5AYQSCZJQQGFS34W6SFNP' },
    body: { idempotency_key: 'route-matrix-worker-stop' },
  },
  'workers.boxGone': {
    params: { id: 'dp_01M9M5AYQSCZJQQGFS34W6SFNP' },
    body: { idempotency_key: 'route-matrix-box-gone' },
  },
  'workers.machines': { query: { project: 'RCP' } },
  'workers.createMachine': {
    body: {
      name: 'This PC',
      kind: 'local',
      config: {},
      slots: 1,
      sort: 0,
      idempotency_key: 'route-matrix-worker-create',
    },
  },
  'workers.updateMachine': {
    params: { id: 'wm_01M9M5AYQSCZJQQGFS34W6SFNP' },
    body: {
      name: 'This PC',
      kind: 'local',
      config: {},
      slots: 1,
      sort: 0,
      expected_version: 1,
      idempotency_key: 'route-matrix-worker-update',
    },
  },
  'workers.sandbox': { params: { key: 'RCP', id: 'wm_test' } },
  'workers.saveSandbox': {
    params: { key: 'RCP', id: 'wm_test' },
    body: {
      settings: {
        size: { vcpu: 1, ram_gib: 2, disk_gib: 10 },
        setup: 'true',
        auto_delete_min: 'never',
      },
      expected_version: 0,
      idempotency_key: 'sandbox-save',
    },
  },
  'workers.settings': { params: { key: 'RCP' } },
  'workers.saveSettings': {
    params: { key: 'RCP' },
    body: {
      started_by: 'orca',
      total_workers: null,
      role_agents: {},
      own_starts: 'over_cap_after_confirm',
      remote_sign_in: {},
      memory_threshold_mb: null,
      held: false,
      expected_version: 1,
      idempotency_key: 'route-matrix-worker-settings',
    },
  },
  'workers.holdProject': {
    params: { key: 'RCP' },
    body: { held: true, expected_version: 1, idempotency_key: 'route-matrix-worker-project-hold' },
  },
  'workers.holdEpic': {
    params: { id: 'RCP-1' },
    body: { held: true, expected_version: 1, idempotency_key: 'route-matrix-worker-epic-hold' },
  },
  'chats.advisor': { params: { key: 'RCP' } },
  'chats.epic': { params: { id: 'RCP-1' } },
  'chats.messages': { params: { id: 'ch_a_RCP' } },
  'chats.uploadAttachment': { params: { id: 'ch_a_RCP' }, body: {} },
  'chats.attachmentContent': {
    params: { id: 'ch_a_RCP', attachmentId: 'ca_01M9M5AYQSCZJQQGFS34W6SFNP' },
  },
  'chats.mentions': { params: { id: 'ch_a_RCP' }, query: { q: '' } },
  'chats.status': { params: { id: 'ch_a_RCP' } },
  'chats.selectAgent': {
    params: { id: 'ch_a_RCP' },
    body: {
      agent: 'codex',
      expected_version: 0,
      idempotency_key: 'route-matrix-agent',
    },
  },
  'chats.markRead': {
    params: { id: 'ch_a_RCP' },
    body: {
      message_id: 'cm_01M9M5AYQSCZJQQGFS34W6SFNP',
      expected_version: 0,
      idempotency_key: 'route-matrix-read',
    },
  },
  'chats.send': {
    params: { id: 'ch_a_RCP' },
    body: { body: 'Hello', expected_version: 0, idempotency_key: 'route-matrix-send' },
  },
  'chats.deleteMessage': {
    params: { id: 'ch_a_RCP', messageId: 'cm_01M9M5AYQSCZJQQGFS34W6SFNP' },
    body: { expected_version: 0, idempotency_key: 'route-matrix-delete' },
  },
  'chats.stop': {
    params: { id: 'ch_a_RCP' },
    body: { expected_version: 0, idempotency_key: 'route-matrix-stop' },
  },
  'chats.retry': {
    params: { id: 'ch_a_RCP', turn: 'ct_01M9M5AYQSCZJQQGFS34W6SFNP' },
    body: { expected_version: 0, idempotency_key: 'route-matrix-retry' },
  },
  'chats.settings': { params: { key: 'RCP' } },
  'chats.weeklyCost': { params: { key: 'RCP' } },
  'chats.saveSettings': {
    params: { key: 'RCP' },
    body: {
      agent: 'codex',
      model: 'default',
      fallback: [],
      access: 'full',
      wakes_per_hour: 6,
      expected_version: 0,
      idempotency_key: 'route-matrix-settings',
    },
  },
  'questionSuccessors.list': { params: { id: 'q_01M8TTEY8C6X4M6FRC6PC5XC27' } },
  'questionSuccessors.review': {
    params: { id: 'q_01M8TTEY8C6X4M6FRC6PC5XC27' },
    body: { handle: 'A'.repeat(43) },
  },
  'session.unlock': { body: { key: '(owner key)' } },
  'session.lock': {},
  'session.rotateKey': {},
  'bootstrap.get': {},
  'delivery.get': {
    query: { project: 'RCP', start: '2026-11-01T00:00:00.000Z', end: '2026-11-02T00:00:00.000Z' },
  },
  'estimateTrends.get': {
    query: { project: 'RCP', start: '2026-11-01T00:00:00.000Z', end: '2026-11-02T00:00:00.000Z' },
  },
  'projects.pause': { params: { key: 'RCP' }, body: { reason: 'Synthetic pause' } },
  'projects.resume': { params: { key: 'RCP' }, body: {} },
  'needsYou.get': { query: { scope: 'RCP' } },
  'overview.get': { query: { scope: 'RCP', window: '30d' } },
  'overview.items': { query: { scope: 'RCP', window: '7d', metric: 'in_flight' } },
  'brief.get': { query: { scope: 'RCP', day: '2026-11-20' } },
  'work.get': { query: { scope: 'all', layout: 'board', filter: 'blocked' } },
  'items.get': { params: { id: 'RCP-14' } },
  'projects.noEpic': { params: { key: 'RCP' } },
  'items.activity': { params: { id: 'RCP-14' }, query: { limit: '20' } },
  'items.criticalPath': { params: { id: 'RCP-14' } },
  'projects.pickEpic': { params: { key: 'RCP' } },
  'agents.list': { query: { scope: 'all' } },
  'runs.custody': { params: { id: 'run_example' } },
  'runs.taskBudget': { params: { runId: 'run_example' } },
  'runs.budgetStop': {
    params: { runId: 'run_example' },
    body: {
      dispatch_id: 'ctx_example',
      contract_document_version_id: 'dv_example',
      observed_at: '2026-12-07T00:00:00.000Z',
      stop_request_id: 'budget-stop-run_example',
      stop_latency_ms: 0,
    },
  },
  'search.get': { query: { q: 'pantry' } },
  'stream.get': {},
  'review.get': { params: { id: 'RCP-12' }, query: { round: '2' } },
  'review.failedCheckWaivers': {
    params: { id: 'RCP-12' },
    body: {
      packet_id: seedId('pkt', 'RCP-12', 0),
      token: 'snapshot',
      expected_decision_version: 0,
      check_ids: [seedId('chk', 'RCP-12', 0)],
      decision: 'confirm',
    },
  },
  'review.decide': {
    params: { id: 'RCP-12' },
    body: {
      round: 2,
      verdicts: [
        { hr_item_id: seedId('hr', 'RCP-12', 0), kind: 'approve' },
        {
          hr_item_id: seedId('hr', 'RCP-12', 1),
          kind: 'changes',
          note: 'Drag fails on touch.',
          into: 'bug',
        },
      ],
    },
  },
  'review.decideWithFailedChecks': {
    params: { id: 'RCP-12' },
    body: {
      round: 2,
      verdicts: [{ hr_item_id: seedId('hr', 'RCP-12', 0), kind: 'approve' }],
      accepted_failed_check_ids: [seedId('chk', 'RCP-12', 0)],
      waiver_token: 'snapshot',
      expected_waiver_decision_version: 0,
    },
  },
  'review.refresh': { params: { id: 'RCP-12' }, body: { packet_id: 'pkt_1' } },
  'deferred.followUp': { params: { hrId: 'hr_a' }, body: {} },
  // DKT-60 FR-107: the owner's review-move card (DKT-66).
  'reviewMoves.decide': { params: { moveId: 'rvm_a' }, body: { decision: 'keep' } },
  'reviewMoves.approveAll': { params: { key: 'RCP' }, body: { move_ids: ['rvm_a'] } },
  // DKT-60 FR-207, FR-306 (contract DKT-73): built by DKT-78 and DKT-88.
  'onboarding.kit': { params: { id: 'onb_a' }, body: { mode: 'fresh' } },
  'items.acknowledgeSelfReady': { params: { id: 'RCP-12' }, body: {} },
  'links.delete': { params: { linkId: 'lnk_1' }, body: {} },
  'projects.patch': { params: { key: 'RCP' }, body: { default_satisfied_when: 'merged' } },
  'decisions.list': {
    query: { project: 'RCP', scope_kind: 'epic', scope_id: 'RCP-1', include_inactive: 'true' },
  },
  'decisions.create': {
    body: {
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Units are metric internally',
      decision: 'Convert on display.',
    },
  },
  'decisions.setBuild': {
    params: { id: 'dec_2' },
    body: { building_ticket_id: 'RCP-17', expected_version: 1 },
  },
  'decisions.confirm': { params: { id: 'dec_2' }, body: { expected_version: 1 } },
  'decisions.withdraw': { params: { id: 'dec_3' }, body: { reason: 'No longer applies.' } },
  'grants.list': { query: { item_id: 'RCP-14' } },
  'grants.history': { query: { item_id: 'RCP-14' } },
  'grants.confirm': {
    body: {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-14' },
      descendants: [],
      source_event_seq: 1,
      source_version: 1,
      source_ref: 'dec_2',
      source_kind: 'decision',
      operation: 'deploy',
      target: 'image:abc',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Deploy reviewed build.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: '2030-01-01T00:00:00Z',
    },
  },
  'grants.withdraw': { params: { id: 'grt_1' }, body: { expected_version: 1 } },
  'ownerSteps.preapprove': {
    params: { id: 'RCP-14' },
    body: {
      kind: 'host_install',
      target: 'tools/docket-sync',
      declared_at: '2026-11-06T11:00:00.000Z',
    },
  },
  'items.answer': {
    params: { id: 'RCP-14' },
    body: { question_id: 'q_1', text: 'Per serving.' },
  },
  'questions.dismiss': { params: { id: 'q_1' }, body: {} },
  'questions.set': { params: { id: 'RCP-14' } },
  'questions.answer': {
    params: { id: 'q_1' },
    body: { expected_version: 1, option: 'Per serving' },
  },
  'questions.undo': { params: { id: 'q_1' }, body: { expected_version: 1 } },
  'questions.sendNow': { params: { id: 'RCP-14' }, body: {} },
  'questions.recommend': {
    params: { id: 'RCP-14' },
    body: {
      questions: [
        { id: 'q_1', expected_version: 1 },
        { id: 'q_2', expected_version: 1 },
      ],
    },
  },
  'questions.later': {
    params: { id: 'q_1' },
    body: { expected_version: 1, ticket_id: 'RCP-15' },
  },
  'questions.discuss': {
    body: { request: { kind: 'question', id: 'q_1' }, expected_version: 1 },
  },
  'items.split': {
    params: { id: 'RCP-14' },
    body: {
      expected_version: 7,
      type: 'Implementation',
      title: 'Split part',
      move: [1],
      relation: 'none',
    },
  },
  'items.addNote': { params: { id: 'RCP-14' }, body: { text: 'Check the units table first.' } },
  'items.release': { params: { id: 'RCP-14' }, body: {} },
  'items.handoffEpic': { params: { id: 'RCP-14' }, body: {} },
  'items.returnToReady': { params: { id: 'RCP-14' }, body: { reason: 'Re-plan first.' } },
  'items.settleIdle': { params: { id: 'RCP-14' }, body: { action: 'planning' } },
  'steps.add': { params: { id: 'RCP-14' }, body: { text: 'Test with a 3-week plan' } },
  'steps.remove': { params: { id: 'RCP-14', stepId: 'wst_a' }, body: {} },
  'steps.get': { params: { id: 'RCP-14', stepId: 'wst_a' } },
  'steps.details': {
    params: { id: 'RCP-14', stepId: 'wst_a' },
    body: { details: '## Notes', expected_version: 0 },
  },
  'checks.add': { params: { id: 'RCP-14' }, body: { text: 'Export opens in Notes' } },
  'checks.remove': { params: { id: 'RCP-14', checkId: 'chk_a' }, body: {} },
  'humanReview.add': { params: { id: 'RCP-14' }, body: { text: 'Read the export on a phone.' } },
  'humanReview.update': {
    params: { id: 'RCP-14', hrId: 'hr_a' },
    body: { expected_version: 1, text: 'Read the export.' },
  },
  'humanReview.remove': { params: { id: 'RCP-14', hrId: 'hr_a' }, body: {} },
  'items.create': { body: { title: 'Pantry inventory schema', type: 'Story', project: 'RCP' } },
  'items.patch': {
    params: { id: 'RCP-14' },
    body: { expected_version: 7, title: 'Generate the shopping list', acceptance: ['One list'] },
  },
  'items.clearStatusPin': { params: { id: 'RCP-14' }, body: {} },
  'items.archive': { params: { id: 'RCP-3' }, body: {} },
  'items.unarchive': { params: { id: 'RCP-3' }, body: {} },
  'archive.many': { body: { ids: ['RCP-3', 'RCP-4'] } },
  'items.cancel': { params: { id: 'RCP-31' }, body: { expected_version: 1 } },
  'items.planningRequest': { params: { id: 'RCP-2' }, body: { expected_version: 1 } },
  'items.planningWithdraw': { params: { id: 'RCP-2' }, body: { expected_version: 1 } },
  'roadmap.reorder': { body: { expected_revision: 999999, epic_id: 'RCP-2', before_id: 'RCP-1' } },
  'roadmap.promote': { body: { expected_revision: 999999, epic_id: 'RCP-2' } },
  'roadmap.get': { query: { project: 'RCP', limit: '5', candidate_limit: '5' } },
  'labels.get': { params: { project: 'RCP', name: 'ui-refresh' } },
  'labels.moveToReady': { params: { project: 'RCP', name: 'ui-refresh' }, body: {} },
  'documents.get': { params: { versionId: 'dv_1' } },
  'documents.content': { params: { versionId: 'dv_1' } },
  'burndown.get': { query: { scope: 'RCP', epic: 'RCP-1' } },
  'jira.dryRun': {
    body: {
      site_url: 'https://example.atlassian.net',
      email: 'owner@example.test',
      api_token: 'jira-token-for-the-test',
      jira_project: 'ABC',
      target: { kind: 'new', key: 'ABC', name: 'Imported' },
    },
  },
  'jira.get': { params: { id: 'imp_1' } },
  'jira.commit': { params: { id: 'imp_1' }, body: {} },
  'jira.cancel': { params: { id: 'imp_1' }, body: {} },
  'settings.get': {},
  'settings.agentToken': {},
  'projects.delete': { params: { key: 'RCP' }, body: { confirm_key: 'RCP' } },
  'diagnostics.calls': { query: { days: '7' } },
  'mutations.undo': { params: { id: 'mut_01JAAAAAAAAAAAAAAAAAAAAAAA' }, body: {} },
  'workspaces.list': { query: { scope: 'RCP', state: 'at_risk' } },
  'workspaces.cleanup': { query: { project: 'RCP' } },
  'resources.release': { params: { id: 'rsc_1' }, body: { note: 'Stopped the dev server.' } },
  'resourceRegister.list': {},
  'resourceRegister.hostList': {},
  'resourceRegister.coverage': {},
  'resourceRegister.hostCoverage': {
    body: {
      kind: 'worktree',
      source: 'orca',
      observed_at: '2026-12-02T00:00:00.000Z',
      complete: false,
      unmatched_count: 1,
      next_actor: 'producer',
    },
  },
  'resourceRegister.intent': {
    body: {
      request_key: 'request_1',
      item_id: 'RCP-1',
      run_id: 'run_1',
      kind: 'worktree',
      host_id: 'host_1',
      receipt_boundary: 'before_use',
      lease_seconds: 3600,
    },
  },
  'resourceRegister.hostIntent': {
    body: {
      request_key: 'request_1',
      item_id: 'RCP-1',
      run_id: 'run_1',
      kind: 'worktree',
      host_id: 'host_1',
      receipt_boundary: 'before_use',
      lease_seconds: 3600,
    },
  },
  'resourceRegister.receipt': {
    params: { id: 'rrg_1' },
    body: {
      request_key: 'request_1',
      identity: {
        kind: 'worktree',
        host: 'host_1',
        instance: 'instance_1',
        repo: { repo_id: 'repo_1', root: 'workspaces', relative_path: 'task-lite/hydra' },
        worktree: { root: 'workspaces', relative_path: 'task-lite/tree' },
      },
      observed_at: '2026-12-02T00:00:00.000Z',
    },
  },
  'resourceRegister.outcome': {
    params: { id: 'rrg_1' },
    body: { request_key: 'request_1', outcome: 'unknown' },
  },
  'resourceRegister.renew': {
    params: { id: 'rrg_1' },
    body: { request_key: 'request_1', lease_seconds: 3600 },
  },
  'resourceRegister.transfer': {
    params: { id: 'rrg_1' },
    body: { request_key: 'request_1', target_run_id: 'run_2', lease_seconds: 3600 },
  },
  'resourceRegister.release': { params: { id: 'rrg_1' }, body: { request_key: 'request_1' } },
  'resourceRegister.hostReceipt': {
    params: { id: 'rrg_1' },
    body: {
      request_key: 'request_1',
      identity: {
        kind: 'worktree',
        host: 'host_1',
        instance: 'instance_1',
        repo: { repo_id: 'repo_1', root: 'workspaces', relative_path: 'task-lite/hydra' },
        worktree: { root: 'workspaces', relative_path: 'task-lite/tree' },
      },
      observed_at: '2026-12-02T00:00:00.000Z',
    },
  },
  'resourceRegister.hostOutcome': {
    params: { id: 'rrg_1' },
    body: { request_key: 'request_1', outcome: 'failed' },
  },
  'resourceRegister.hostRenew': {
    params: { id: 'rrg_1' },
    body: {
      request_key: 'request_2',
      lease_seconds: 3600,
      observed_at: '2026-12-02T00:00:00.000Z',
    },
  },
  'resourceRegister.hostRelease': { params: { id: 'rrg_1' }, body: { request_key: 'request_1' } },
  'resourceRegister.hostSettle': {
    params: { id: 'rrg_1' },
    body: {
      request_key: 'request_1',
      observed_at: '2026-12-02T00:00:00.000Z',
      proof: { result: 'never_created', ledger: 'action_not_started' },
    },
  },
  'resourceRegister.ownerDisposition': {
    params: { id: 'rrg_1' },
    body: { action: 'keep', triage_seq: 1 },
  },
  'runs.unpushedHandled': { params: { runId: 'run_21' }, body: {} },
  'agentUpload.post': { body: { item_id: 'RCP-2', kind: 'planning' } },
  // Agent setup (decision 29): agent files and Workflow notes (B23), installs (B24).
  'agentFiles.list': { query: { project: 'RCP' } },
  'agentFiles.get': { params: { key: 'skill:docket-worker' }, query: { project: 'RCP' } },
  'agentFiles.put': {
    params: { key: 'skill:docket-worker' },
    body: {
      layer: 'project',
      project: 'RCP',
      content: '# Worker\n',
      expected_version: 0,
      note: 'Our branch names.',
    },
  },
  'agentFiles.revert': { params: { key: 'agents_block' }, body: { layer: 'service' } },
  'workflow.get': { params: { key: 'RCP' } },
  'workflow.put': {
    params: { key: 'RCP' },
    body: { content_md: '- Branch per item: rcp-<n>.', expected_version: 0, note: 'First notes.' },
  },
  'installs.create': {
    body: { client: 'claude', target_kind: 'repo', project: 'RCP', method: 'command' },
  },
  'installs.list': { query: { project: 'RCP' } },
  'installs.check': { params: { id: 'ins_1' }, body: {} },
  'installs.state': { query: { project: 'RCP' } },
  'pushTarget.get': {},
  'pushTarget.test': { body: {} },
  'install.download': { params: { token: TOKEN } },
  'installs.overview': {},
  'installs.uninstall': { params: { id: 'ins_1' }, body: {} },
  'installs.markRemoved': { params: { id: 'ins_1' }, body: {} },
  'uninstall.download': { params: { token: TOKEN } },
  'uninstall.report': { params: { token: TOKEN }, body: { removed: [], kept: [], gone: [] } },
  // Proposals and drift (decision 30; B26 placeholders until US14, T160–T161).
  'proposals.list': { query: { project: 'RCP', state: 'pending' } },
  'proposals.approve': {
    params: { id: 'afp_1' },
    body: { content: '# Worker\n', note: 'Tightened the wording.' },
  },
  'proposals.decline': { params: { id: 'afp_1' }, body: { note: 'Not this way.' } },
  'drift.list': { query: { project: 'RCP', state: 'open' } },
  'drift.adopt': { params: { id: 'dft_1' }, body: {} },
  'drift.restore': { params: { id: 'dft_1' }, body: {} },
  'drift.keepLocal': { params: { id: 'dft_1' }, body: {} },
  // New project and onboarding (decision 31; B29 placeholders until US15, T164–T165).
  'projects.create': {
    body: { key: 'GF', name: 'Gameflow', color: '#2b8a3e', default_satisfied_when: 'merged' },
  },
  'onboarding.list': { query: { project: 'RCP', state: 'ready_for_review' } },
  'onboarding.reviewed': { params: { id: 'onb_1' }, body: {} },
  // Shared changes (decision 36; B38).
  'sharedParts.list': { params: { key: 'RCP' }, query: { include_archived: 'true' } },
  'sharedParts.create': {
    params: { key: 'RCP' },
    body: { key: 'model:Recipe', paths: ['server/src/models/recipe.ts'], single_writer: false },
  },
  'sharedParts.update': { params: { id: 'spt_1' }, body: { expected_version: 1, archived: true } },
  'itemShared.get': { params: { id: 'RCP-14' } },
  'itemShared.put': { params: { id: 'RCP-14' }, body: { none: true } },
  'itemShared.branches': { params: { id: 'RCP-14' }, body: { op: 'add', branch: 'feat/rcp-14' } },
  'overlaps.decide': {
    params: { id: 'pov_1' },
    body: { decision: 'compatible', note: 'Disjoint' },
  },
  'overlaps.overrule': { params: { id: 'pov_1' }, body: { decision: 'parallel' } },
  'designReviews.decide': {
    params: { id: 'drv_1' },
    body: { expected_version: 1, decision: 'approve' },
  },
  'overlapHandling.get': {},
  'overlapHandling.set': { body: { mode: 'ask_every' } },
  'sync.source': { params: { source: 'github' } },
  'sync.ingest': {
    params: { source: 'github' },
    body: { records: [], run: { ok: true, interval_ms: 300_000 } },
  },
  'github.get': {},
  'github.set': { body: { enabled: false } },
  'github.setProject': {
    params: { key: 'RCP' },
    body: { github_repo: null, branch_rule: 'warn', branch_exempt: [] },
  },
  'items.github': { params: { id: 'RCP-1' } },
  'undeclaredHolds.decide': { params: { id: 'udh_1' }, body: { decision: 'add' } },
  'leases.release': { params: { id: 'pls_1' }, body: {} },
  'radar.get': { params: { key: 'RCP' } },
  'radar.settings': {
    params: { key: 'RCP' },
    body: { repo_path: 'recipe-app', main_branch: 'main' },
  },
  'radar.run': { params: { key: 'RCP' }, body: {} },
  'problems.acknowledge': { body: { problem_id: 'stale_run:run_01JNOSUCHRUN' } },
  'decisions.acknowledge': { body: { decision_ids: ['dec_01JNOSUCHDECISION'] } },
  'resolutions.decide': {
    params: { id: 'prs_01JNOSUCHPROPOSAL' },
    body: { decision: 'acknowledge' },
  },
  'usage.get': { query: { scope: 'RCP', window: '7d' } },
  'usage.limits': {},
  'notices.list': { query: { scope: 'RCP' } },
  'notices.read': { params: { id: 'ntc_missing' } },
  'notices.acknowledge': { params: { id: 'ntc_missing' }, body: { expected_version: 0 } },
  'notices.undo': { params: { id: 'ntc_missing' }, body: { expected_version: 0 } },
  'notices.useful': { params: { id: 'ntc_missing' }, body: { expected_version: 0, useful: true } },
  'usage.item': { params: { id: 'RCP-1' } },
  'usageSettings.get': {},
  'usageSettings.set': { body: { enabled: false } },
  'usageSync.config': {},
  'usageSync.post': { body: { records: [], run: { ok: true, interval_ms: 300_000 } } },
  'updater.get': {},
  'updater.request': { body: { version: '99.0.0', when: 'quiet' } },
  'updater.cancel': { body: {} },
  'updater.acknowledge': { body: {} },
  'updater.next': {},
  'updater.report': { body: { updater: { version: '0.1.0', host: 'windows' } } },
};

/** A path parameter value that fails its schema: a lower-cased item ID or key, a bad label, or blank. */
function badParam(name: string, valid: string): string {
  if (/^[A-Z]{2,5}(-\d+)?$/.test(valid)) return valid.toLowerCase();
  if (name === 'name') return 'Not A Label';
  return ' ';
}

// ---- Plumbing ----

let s: TestServer;
beforeEach(() => {
  // No network: the Jira dry run (US9) reads its site in the background.
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed: no network in tests')));
  // The route matrix checks the session and CSRF guards: protected mode (decision 32).
  // Local trust has its own matrix in trust-mode.test.ts.
  s = createTestServer({
    env: { ...PROTECTED_MODE, DOCKET_HOST_RECEIPT_KEY: 'host_test_capability_1234567890123456' },
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await s.cleanup();
});

type Check = 'exists' | '401' | '403' | '400 query' | '400 body' | '400 param' | 'valid';
const results = new Map<RouteId, Partial<Record<Check, string>>>();
const record = (id: RouteId, check: Check, outcome: string) => {
  results.set(id, { ...results.get(id), [check]: outcome });
};

interface Session {
  cookie: string;
  csrf: string;
}

async function unlock(): Promise<Session> {
  const res = await s.request('/api/session/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: s.runtime.secrets.ownerKey() }),
  });
  expect(res.status).toBe(200);
  const cookies = parseSetCookies(res);
  return {
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
    csrf: cookies.docket_csrf!.value,
  };
}

function urlFor(route: ApiRouteDef, req: Req): string {
  const path = route.path.replace(/:([A-Za-z_]+)/g, (_, name: string) =>
    encodeURIComponent(req.params?.[name] ?? ''),
  );
  const qs = new URLSearchParams(req.query ?? {}).toString();
  return qs ? `${path}?${qs}` : path;
}

async function send(
  id: RouteId,
  req: Req,
  auth: { session?: Session; csrf?: boolean; bearer?: boolean; host?: boolean } = {},
): Promise<Response> {
  const route = API_ROUTES[id];
  const headers: Record<string, string> = {};
  if (auth.session) {
    headers.cookie = auth.session.cookie;
    if (auth.csrf !== false) headers['x-docket-csrf'] = auth.session.csrf;
  }
  if (auth.bearer) headers.authorization = `Bearer ${s.runtime.secrets.agentToken()}`;
  if (auth.host) headers['x-docket-host-capability'] = 'host_test_capability_1234567890123456';
  let body: FormData | string | undefined;
  if (route.method !== 'GET') {
    const fields =
      req.body?.key === '(owner key)'
        ? { ...req.body, key: s.runtime.secrets.ownerKey() }
        : req.body;
    if (route.bodyKind === 'multipart') {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields ?? {})) form.set(k, String(v));
      form.set('file', new Blob(['# Pantry PRD\n'], { type: 'text/markdown' }), 'pantry-prd.md');
      body = form;
    } else if (fields !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(fields);
    }
  }
  return s.request(urlFor(route, req), { method: route.method, headers, body });
}

async function errorOf(res: Response) {
  const json = (await res.json()) as {
    error: { code: string; message: string; details?: Record<string, unknown> };
  };
  return json.error;
}

/** Sign in the way the route expects. */
async function authFor(id: RouteId) {
  const route = API_ROUTES[id];
  if (route.auth === 'bearer') return { bearer: true };
  if (route.auth === 'host') return { host: true };
  if (route.auth === 'none' || route.auth === 'token') return {};
  return { session: await unlock() };
}

/** A near-miss of the first key, which closestField will suggest back. */
const typo = (key: string) => `${key}x`;

const firstKey = (schema: unknown): string | null => {
  const def = (schema as { _zod: { def: { shape?: Record<string, unknown> } } })._zod.def;
  return def.shape ? (Object.keys(def.shape)[0] ?? null) : null;
};

// ---- The checks ----

const routePart = Number(process.env.DOCKET_ROUTE_PART ?? 0);
if (![0, 1, 2].includes(routePart)) throw new Error('DOCKET_ROUTE_PART must be 1 or 2');
const routeIds = routePart
  ? ROUTE_IDS.filter((_, index) => index % 2 === routePart - 1)
  : ROUTE_IDS;

describe.each(routeIds)('%s', (id) => {
  const route = API_ROUTES[id];
  const label = routeLabel(route);

  it('rejects a request without credentials', async () => {
    if (route.auth === 'none') {
      // Unlock is reachable without a session: a wrong key is 403, not 401.
      const res = await s.request(route.path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'WRONG' }),
      });
      expect(res.status).toBe(403);
      record(id, '401', 'n/a (no session needed)');
      return;
    }
    if (route.auth === 'token') {
      // GET /install/:token: no session, CSRF or bearer. Without any it reaches the
      // handler (an unknown token is 404), and an owner session changes nothing.
      const res = await send(id, VALID[id]);
      expect(res.status, label).toBe(404);
      const session = await unlock();
      expect((await send(id, VALID[id], { session })).status, label).toBe(404);
      record(id, '401', 'n/a (token route: no session; 404 for an unknown token)');
      return;
    }
    if (route.auth === 'host') {
      const res = await send(id, VALID[id]);
      expect(res.status, label).toBe(403);
      expect((await errorOf(res)).code).toBe('forbidden');
      record(id, '401', '403 (no host capability)');
      return;
    }
    const res = await send(id, VALID[id]);
    expect(res.status, label).toBe(401);
    const err = await errorOf(res);
    expect(err.code).toBe('forbidden');
    if (route.auth === 'bearer') {
      expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
      // The owner session is not a substitute for the bearer token.
      const session = await unlock();
      expect((await send(id, VALID[id], { session })).status).toBe(401);
      record(id, '401', '401 (no bearer; session refused)');
    } else {
      // The agents' bearer token is not a substitute for the owner session.
      expect((await send(id, VALID[id], { bearer: true })).status).toBe(401);
      record(id, '401', '401');
    }
  });

  it('needs the CSRF header if it is a mutation', async () => {
    if (!needsCsrf(route)) {
      record(id, '403', 'n/a');
      return;
    }
    const session = await unlock();
    const res = await send(id, VALID[id], { session, csrf: false });
    expect(res.status, label).toBe(403);
    expect((await errorOf(res)).message).toMatch(/X-Docket-CSRF/);
    record(id, '403', '403');
  });

  it('rejects an unknown query key with validation', async () => {
    const auth = await authFor(id);
    const key = firstKey(route.query);
    const bad = key ? typo(key) : 'zz';
    const res = await send(id, { ...VALID[id], query: { ...VALID[id].query, [bad]: '1' } }, auth);
    expect(res.status, label).toBe(400);
    const err = await errorOf(res);
    expect(err.code).toBe('validation');
    expect(err.message).toContain(
      key ? `Unknown field "${bad}"; did you mean "${key}"?` : `Unknown field "${bad}".`,
    );
    record(id, '400 query', key ? '400 + did-you-mean' : '400');
  });

  it('rejects an unknown body key with validation and a did-you-mean', async () => {
    if (!route.body) {
      record(id, '400 body', 'n/a (GET)');
      return;
    }
    const auth = await authFor(id);
    const key = firstKey(route.body);
    const bad = key ? typo(key) : 'zz';
    const res = await send(id, { ...VALID[id], body: { ...VALID[id].body, [bad]: 'x' } }, auth);
    expect(res.status, label).toBe(400);
    const err = await errorOf(res);
    expect(err.code).toBe('validation');
    expect(err.message).toContain(
      key ? `Unknown field "${bad}"; did you mean "${key}"?` : `Unknown field "${bad}".`,
    );
    expect(err.details?.unknown).toEqual([{ field: bad, suggestion: key }]);
    record(id, '400 body', key ? '400 + did-you-mean' : '400');
  });

  it('rejects a malformed path parameter with validation', async () => {
    const names = Object.keys(VALID[id].params ?? {});
    if (names.length === 0) {
      record(id, '400 param', 'n/a');
      return;
    }
    const auth = await authFor(id);
    const first = names[0]!;
    const params = { ...VALID[id].params, [first]: badParam(first, VALID[id].params![first]!) };
    const res = await send(id, { ...VALID[id], params }, auth);
    expect(res.status, label).toBe(400);
    expect((await errorOf(res)).code).toBe('validation');
    record(id, '400 param', '400');
  });

  it('answers a valid request', async () => {
    // An install needs the agent files loaded (they load at startup).
    if (id === 'installs.create') syncBundledFiles(s.runtime);
    const auth = await authFor(id);
    const res = await send(id, VALID[id], auth);
    if (B2_ROUTES.includes(id)) {
      if (id === 'questionSuccessors.review' || id === 'questionSuccessors.list') {
        expect(res.status, label).toBe(404);
        record(id, 'exists', 'yes');
        record(id, 'valid', '404 (implemented: no question)');
        return;
      }
      // DKT-100: with no release reported, a well-formed update request is refused by the
      // service (validation, not the schema), and cancel or acknowledge have nothing to act on.
      if (id === 'updater.request') {
        expect(res.status, label).toBe(400);
        expect((await errorOf(res)).message).not.toMatch(/^Invalid arguments/);
        record(id, 'exists', 'yes');
        record(id, 'valid', '400 (implemented: no release reported)');
        return;
      }
      if (id === 'deferred.followUp') {
        expect(res.status, label).toBe(404);
        expect((await errorOf(res)).code).toBe('not_found');
        record(id, 'exists', 'yes');
        record(id, 'valid', '404 (no deferred item)');
        return;
      }
      if (id === 'chats.saveSettings') {
        expect([400, 404], label).toContain(res.status);
        if (res.status === 400) expect((await errorOf(res)).message).toContain('working');
        record(id, 'exists', 'yes');
        record(id, 'valid', `${res.status} (implemented: no project or configured agent)`);
        return;
      }
      expect(res.status, label).not.toBe(400);
      expect(res.status, label).not.toBe(501);
      // Grant routes are state dependent: a missing pinned source or grant is
      // a valid conflict after authentication and body validation.
      // So is a self-ready acknowledgement: the seed has no self-readied ticket (409).
      expect(
        id.startsWith('grants.') ||
          id.startsWith('updater.') ||
          id === 'items.acknowledgeSelfReady' ||
          // DKT-303: a well-formed gesture against another roadmap revision is a valid conflict.
          id.startsWith('roadmap.') ||
          id === 'resourceRegister.intent' ||
          id.startsWith('resourceRegister.host') ||
          id === 'resourceRegister.coverage' ||
          id === 'chats.stop' ||
          id === 'chats.retry' ||
          id === 'chats.deleteMessage'
          ? [200, 404, 409]
          : [200, 404],
      ).toContain(res.status);
      await res.body?.cancel();
      record(id, 'exists', 'yes');
      record(id, 'valid', `${res.status} (implemented)`);
      return;
    }
    const err = await errorOf(res);
    if (QUESTION_ROUTES_WITH_NO_FIXTURE.includes(id)) {
      // The route works; this request names no stored question.
      expect(res.status, `${label}: ${JSON.stringify(err)}`).toBe(404);
      expect(err.code).toBe('not_found');
      record(id, 'exists', 'yes');
      record(id, 'valid', '404 (implemented: no question)');
      return;
    }
    expect(res.status, `${label}: ${JSON.stringify(err)}`).toBe(501);
    expect(err).toEqual({ code: 'unavailable', message: `Not implemented yet: ${label}` });
    record(id, 'exists', 'yes');
    record(id, 'valid', '501 unavailable');
  });
});

describe('DKT-599 empty notice storage contract', () => {
  it('lists no notices and refuses reads or actions without creating one', async () => {
    const auth = { session: await unlock() };
    const list = await send('notices.list', VALID['notices.list'], auth);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({
      notices: [],
      next_cursor: null,
      health: { state: 'off', attempted_at: null, checked_at: null },
    });
    for (const id of [
      'notices.read',
      'notices.acknowledge',
      'notices.undo',
      'notices.useful',
    ] as const) {
      const response = await send(id, VALID[id], auth);
      expect(response.status, id).toBe(404);
      expect((await errorOf(response)).code).toBe('not_found');
    }
    const again = await send('notices.list', VALID['notices.list'], auth);
    expect(await again.json()).toEqual({
      notices: [],
      next_cursor: null,
      health: { state: 'off', attempted_at: null, checked_at: null },
    });
  });
});

describe('GET /install/:token: no session, loopback only (decision 29)', () => {
  const path = `/install/${TOKEN}`;

  it('answers without a session, CSRF header or bearer token: an unknown token is 404', async () => {
    const res = await s.request(path);
    expect(res.status).toBe(404);
    expect((await errorOf(res)).code).toBe('not_found');
  });

  it('a Host outside the allowlist gets 421, like every route', async () => {
    const res = await s.app.request(`http://evil.test:7420${path}`);
    expect(res.status).toBe(421);
  });

  it('a foreign Origin gets 403', async () => {
    const res = await s.request(path, { headers: { origin: 'http://evil.test' } });
    expect(res.status).toBe(403);
  });

  it.each([
    ['too short', 'A'.repeat(42)],
    ['too long', 'A'.repeat(44)],
    ['not base64url', `${'A'.repeat(42)}=`],
  ])('a malformed token (%s) gets validation', async (_name, token) => {
    const res = await s.request(`/install/${encodeURIComponent(token)}`);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('validation');
  });

  it('is a server path: never the SPA fallback', async () => {
    const res = await s.request('/install');
    expect(res.headers.get('content-type') ?? '').not.toMatch(/text\/html/);
  });

  it('the owner API stays behind the session: /api/installs without one is 401', async () => {
    expect((await s.request('/api/installs')).status).toBe(401);
  });
});

describe('the B2 guards cover the new routes', () => {
  it('a foreign Origin gets 403 before the session check', async () => {
    const session = await unlock();
    const res = await s.request('/api/items', {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        'x-docket-csrf': session.csrf,
        origin: 'http://evil.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify(VALID['items.create'].body),
    });
    expect(res.status).toBe(403);
  });

  it('a Host outside the allowlist gets 421', async () => {
    const res = await s.app.request('http://evil.test:7420/api/bootstrap');
    expect(res.status).toBe(421);
  });

  it('a body that is not JSON gets validation', async () => {
    const session = await unlock();
    const res = await s.request('/api/items', {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        'x-docket-csrf': session.csrf,
        'content-type': 'application/json',
      },
      body: '{not json',
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('validation');
  });

  it('a missing required field names it', async () => {
    const session = await unlock();
    const res = await s.request('/api/items', {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        'x-docket-csrf': session.csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ type: 'Task', project: 'RCP' }),
    });
    expect(res.status).toBe(400);
    const err = await errorOf(res);
    expect(err.message).toBe(
      'Invalid arguments for POST /api/items: title is required. Fix it and retry.',
    );
    expect(err.details).toEqual({ fields: { title: 'is required' } });
  });

  it('the absolute URL in tests is on the allowed host', () => {
    expect(ORIGIN).toBe('http://127.0.0.1:7420');
  });
});

afterAll(() => {
  const checks: Check[] = ['exists', '401', '403', '400 query', '400 body', '400 param', 'valid'];
  const rows = routeIds.map(
    (id) =>
      `| ${routeLabel(API_ROUTES[id])} | ${checks.map((c) => results.get(id)?.[c] ?? '—').join(' | ')} |`,
  );
  console.log(
    [
      `Route contract: ${routeIds.length} of ${ROUTE_IDS.length} routes`,
      `| Route | ${checks.join(' | ')} |`,
      `|---|${checks.map(() => '---').join('|')}|`,
      ...rows,
    ].join('\n'),
  );
});
