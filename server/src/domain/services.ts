/**
 * Wires every domain service (contracts.ts) from its own file. The runtime
 * builds one `Services` and hands it to both adapters, MCP and the UI API.
 */
import { createAgentFilesService } from './agent-files.js';
import { createAdvisorMemoryService } from './advisor-memory.js';
import { createAgentProposalsService } from './agent-proposals.js';
import { createArchiveService } from './archive.js';
import { createBackupService } from './backup.js';
import { createChecklistService } from './checklist.js';
import { createContextService } from './context.js';
import { chatsService } from './chats.js';
import { createChatAttachmentsService } from './chat-attachments.js';
import { chatTurnsService } from './chat-turns.js';
import { workerMachinesService } from './worker-machines.js';
import { dispatchesService } from './dispatches.js';
import { ownerStart } from './owner-start.js';
import { readWorkers } from './dispatcher.js';
import { leftBoxes, otherBoxes, ownerBoxGone } from './left-boxes.js';
import { workerStops } from './stuck-tickets.js';
import type { ServiceDeps, Services } from './contracts.js';
import { createDecisionsService } from './decisions.js';
import { createDiagnosticsService } from './diagnostics.js';
import { createDigestService } from './digest.js';
import { createDocumentsService } from './documents.js';
import { createDriftService } from './drift.js';
import { createEvidenceService } from './evidence.js';
import { createForecastService } from './forecast.js';
import { createHumanReviewService } from './human-review.js';
import { createItemsService } from './items.js';
import { createInstallsService } from './installs.js';
import { createJiraImportService } from './jira-import.js';
import { createLinksService } from './links.js';
import { createMessagesService } from './messages.js';
import { createOnboardingService } from './onboarding.js';
import { createPacketsService } from './packets.js';
import { createProblemsService } from './problems.js';
import { createProjectsService } from './projects.js';
import { createQuestionsService } from './questions/service.js';
import { createRecoveryService } from './recovery.js';
import { createResourceRegisterService } from './resource-register.js';
import { createReviewDecisionsService } from './review-decisions.js';
import { createRunsService } from './runs.js';
import { createTaskBudgetStopService } from './task-budget-stop.js';
import { createSearchService } from './search.js';
import { createSharedChangesService } from './shared-changes.js';
import { createSubgraphService } from './subgraph.js';
import { createSyncService } from './sync.js';
import { createUpdaterService } from './updater.js';
import { createEpicPlanningService } from './epic-planning.js';
import { createUsageService } from './usage.js';
import { readUsageShares } from './usage-shares.js';
import { answer, listNotices, readNotice, scheduleNotices } from './notices/service.js';
import { withUsageSlots } from './usage-ingest/slots.js';
import { rebuildChatSession, archiveChatLogs, refreshChatAliases } from './usage-slots.js';
import { createDeliveryService } from './delivery-metrics.js';
import { createEstimateTrendsService } from './estimate-trends.js';
import { createUndoService } from './undo.js';
import { createRoadmapService } from './roadmap-write.js';
import { createKnownService } from './workflow/known.js';
import { createViewsService } from './views.js';
import type { LiveQuestionSession } from './contracts.js';
import { cardGithubOf } from './sync.js';
import {
  activityFactsOf,
  withCardActivity,
  withDetailActivity,
  withLabelActivity,
} from './work-card-activity.js';

/** Replace some methods of some services (tests only). */
export type ServiceOverrides = { [K in keyof Services]?: Partial<Services[K]> };

export function createServices(
  deps: Omit<ServiceDeps, 'services'>,
  overrides: ServiceOverrides = {},
  liveSessions: () => LiveQuestionSession[] = () => [],
): Services {
  // Late-bound, so a service can call another (e.g. evidence → packets.markStale).
  const full: ServiceDeps = { ...deps, services: () => services };
  const baseViews = createViewsService(full, liveSessions, (db, now) =>
    workerStops(db, deps.config, now),
  );
  const projects = createProjectsService(full);
  const services: Services = {
    advisorMemory: createAdvisorMemoryService(full),
    chats: chatsService,
    chatAttachments: createChatAttachmentsService(full),
    chatTurns: {
      ...chatTurnsService,
      finish(w, id, input, token) {
        if (input.cost_usd != null) archiveChatLogs(w.db, id);
        const result = chatTurnsService.finish(w, id, input, token);
        if (!rebuildChatSession(w.db, w.now, id)) {
          const aliases = w.db.sqlite
            .prepare(
              'SELECT agent_session_id FROM chat_turns WHERE id=? UNION SELECT mcp_session_id FROM chat_turns WHERE id=?',
            )
            .pluck()
            .all(id, id)
            .filter(Boolean) as string[];
          refreshChatAliases(w.db, w.now, aliases);
        }
        return result;
      },
    },
    workerMachines: {
      ...workerMachinesService,
      workers: (read, project) => ({
        ...readWorkers(read.db, deps.config, read.now, project),
        // DKT-701: the boxes left behind, this Docket's only; DKT-793: another's, named only.
        left_boxes: leftBoxes(read.db, read.now, project),
        other_boxes: otherBoxes(read.db, project),
      }),
      boxGone: (w, id) => ownerBoxGone(w, id, deps.secrets.instanceId()),
      start: (w, itemId, overCap) => ownerStart(w, deps.config, itemId, overCap),
    },
    dispatches: dispatchesService,
    known: createKnownService(full),
    items: createItemsService(full),
    runs: createRunsService(full),
    taskBudget: createTaskBudgetStopService(full),
    checklist: createChecklistService(full),
    humanReview: createHumanReviewService(full),
    packets: createPacketsService(full),
    reviewDecisions: createReviewDecisionsService(full),
    evidence: createEvidenceService(full),
    search: createSearchService(full),
    digest: createDigestService(full),
    views: {
      ...baseViews,
      // DKT-135: one activity reading for Work, Map and item detail (work-card-activity.ts).
      work: (read, query) => {
        const work = baseViews.work(read, query);
        const facts = activityFactsOf(read.db, deps.config, read.now, [
          ...work.items,
          ...work.epics,
        ]);
        const github = cardGithubOf(
          read.db,
          read.now,
          work.items.map((item) => item.id),
          work.epics.map((epic) => epic.id),
        );
        return withCardActivity(work, facts, github, read.now);
      },
      itemDetail: (read, query) => {
        const detail = baseViews.itemDetail(read, query);
        const subjects = [detail.item, ...detail.children, ...detail.outside];
        const facts = activityFactsOf(read.db, deps.config, read.now, subjects);
        const github = cardGithubOf(
          read.db,
          read.now,
          subjects.map((s) => s.id),
          [],
        ).tickets;
        return withDetailActivity(detail, facts, github, read.now);
      },
      labelPage: (read, query) => {
        const page = baseViews.labelPage(read, query);
        const subjects = page.by_epic.flatMap((group) => group.items);
        const facts = activityFactsOf(read.db, deps.config, read.now, subjects);
        const github = cardGithubOf(
          read.db,
          read.now,
          subjects.filter((item) => item.type !== 'Epic').map((item) => item.id),
          subjects.filter((item) => item.type === 'Epic').map((item) => item.id),
        );
        return withLabelActivity(page, facts, github, read.now);
      },
    },
    links: createLinksService(full),
    subgraph: createSubgraphService(full),
    decisions: createDecisionsService(full),
    context: createContextService(full),
    messages: createMessagesService(full),
    questions: createQuestionsService(full),
    documents: createDocumentsService(full),
    archive: createArchiveService(full),
    projects: {
      ...projects,
      delete(w, input) {
        const aliases = w.db.sqlite
          .prepare(
            `WITH removed AS (SELECT t.* FROM chat_turns t JOIN chats c ON c.id=t.chat_id WHERE c.project_key=?)
 SELECT agent_session_id FROM removed UNION SELECT mcp_session_id FROM removed
 UNION SELECT mcp_session_id FROM chat_turns WHERE agent_session_id IN (SELECT agent_session_id FROM removed)`,
          )
          .pluck()
          .all(input.key)
          .filter(Boolean) as string[];
        const result = projects.delete(w, input);
        w.db.sqlite.prepare('DELETE FROM usage_chat_logs WHERE project_key=?').run(input.key);
        refreshChatAliases(w.db, w.now, aliases);
        return result;
      },
    },
    backup: createBackupService(full),
    forecast: createForecastService(full),
    jiraImport: createJiraImportService(full),
    diagnostics: createDiagnosticsService(full),
    recovery: createRecoveryService(full),
    resourceRegister: createResourceRegisterService(),
    agentFiles: createAgentFilesService(full),
    installs: createInstallsService(full),
    agentProposals: createAgentProposalsService(full),
    drift: createDriftService(full),
    onboarding: createOnboardingService(full),
    sharedChanges: createSharedChangesService(full),
    problems: createProblemsService(full),
    sync: createSyncService(full),
    updater: createUpdaterService(full),
    epicPlanning: createEpicPlanningService(full),
    usage: withUsageSlots(createUsageService(full, readUsageShares)),
    notices: {
      list: listNotices,
      read: readNotice,
      answer,
      schedule: (r) => scheduleNotices(r, services),
    },
    delivery: createDeliveryService(full),
    estimateTrends: createEstimateTrendsService(),
    roadmap: createRoadmapService(full),
    undo: createUndoService(full),
  };
  for (const [name, methods] of Object.entries(overrides)) {
    Object.assign(services[name as keyof Services], methods);
  }
  return services;
}
