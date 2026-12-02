/**
 * Wires every domain service (contracts.ts) from its own file. The runtime
 * builds one `Services` and hands it to both adapters, MCP and the UI API.
 */
import { createAgentFilesService } from './agent-files.js';
import { createAgentProposalsService } from './agent-proposals.js';
import { createArchiveService } from './archive.js';
import { createBackupService } from './backup.js';
import { createChecklistService } from './checklist.js';
import { createContextService } from './context.js';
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
import { createRecoveryService } from './recovery.js';
import { createResourceRegisterService } from './resource-register.js';
import { createReviewDecisionsService } from './review-decisions.js';
import { createRunsService } from './runs.js';
import { createSearchService } from './search.js';
import { createSharedChangesService } from './shared-changes.js';
import { createSubgraphService } from './subgraph.js';
import { createSyncService } from './sync.js';
import { createUpdaterService } from './updater.js';
import { createEpicPlanningService } from './epic-planning.js';
import { createUsageService } from './usage.js';
import { createDeliveryService } from './delivery-metrics.js';
import { createUndoService } from './undo.js';
import { createViewsService } from './views.js';
import { pendingReviewMoves } from './human-review.js';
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
): Services {
  // Late-bound, so a service can call another (e.g. evidence → packets.markStale).
  const full: ServiceDeps = { ...deps, services: () => services };
  const baseViews = createViewsService(full);
  const services: Services = {
    items: createItemsService(full),
    runs: createRunsService(full),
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
      // DKT-60 FR-107: agents' pending review moves are cards on Needs you, counted as for you.
      needsYou: (read, query) => {
        const view = baseViews.needsYou(read, query);
        const moves = pendingReviewMoves(read.db, query.scope);
        return moves.length > 0 ? { ...view, review_moves: moves } : view;
      },
      bootstrap: (read) => {
        const boot = baseViews.bootstrap(read);
        const moves = pendingReviewMoves(read.db, 'all').length;
        return moves > 0
          ? { ...boot, counts: { ...boot.counts, for_you: boot.counts.for_you + moves } }
          : boot;
      },
    },
    links: createLinksService(full),
    subgraph: createSubgraphService(full),
    decisions: createDecisionsService(full),
    context: createContextService(full),
    messages: createMessagesService(full),
    documents: createDocumentsService(full),
    archive: createArchiveService(full),
    projects: createProjectsService(full),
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
    usage: createUsageService(full),
    delivery: createDeliveryService(full),
    undo: createUndoService(full),
  };
  for (const [name, methods] of Object.entries(overrides)) {
    Object.assign(services[name as keyof Services], methods);
  }
  return services;
}
