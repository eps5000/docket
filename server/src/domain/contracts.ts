/**
 * Domain service signatures (tasks.md T047; constitution Principle II).
 *
 * There is one write path and one set of rules. The MCP tools
 * (`server/src/mcp/tools/*.ts`) and the UI API routes
 * (`server/src/api/routes/*.ts`) are thin adapters: they validate input,
 * build a context, call a method declared here, and shape the result.
 * Every BUILD_SPEC §5 rule lives behind one of these methods.
 *
 * Contexts:
 * - `WriteContext` (write.ts) for mutations: built by the adapter through
 *   the write path (`ctx.mutate` in MCP, `api.mutate` in the API), so it
 *   carries the actor (with `run_id`), the mutation ID, the idempotency key
 *   and one open transaction. Every mutation must append an event.
 * - `ReadContext` for reads: the database, the caller and the time.
 * - `ReceiptContext` for the bookkeeping writes that are deliberately not
 *   events (BUILD_SPEC §5.4, §5.7; contracts/events.md: "heartbeats are not
 *   events"): run signals and lease renewal, heartbeats, and delivery
 *   receipts (`read_by_agent_at`). The write path refuses a mutation that
 *   records no event, so these run outside it, each in its own short
 *   transaction.
 *
 * Errors: a method throws a `ToolError` (errors.ts) rather than returning
 * one. Inside the write path a throw rolls the whole transaction back,
 * which a returned error would not; adapters turn the throw into an MCP
 * error result or an HTTP status.
 *
 * Stubs: each service's implementation lives in its own file
 * (`server/src/domain/<service>.ts`) and starts as a stub whose methods throw
 * `NotImplementedError`. Adapters show that as `unavailable` "Not implemented
 * yet: <tool>" (MCP) or `501` "Not implemented yet: <METHOD path>" (API).
 * A slice replaces the stub methods in its file; it does not edit this one.
 *
 * Shared contract file (tasks.md, Slice rules).
 */
import { notAvailableYet as sharedNotAvailableYet } from '@docket/shared';
import type { Runtime } from '../runtime.js';
import type { ConditionalInput, ConditionalResult } from './conditional-wait.js';
import type { createTaskBudgetStopService } from './task-budget-stop.js';
import type { chatsService } from './chats.js';
import type { chatTurnsService } from './chat-turns.js';
import type { workerMachinesService } from './worker-machines.js';
import type { dispatchesService } from './dispatches.js';
import type { ownerStart } from './owner-start.js';
import type { ownerBoxGone } from './left-boxes.js';
import {
  ToolError,
  type ActivityPhase,
  type UnpushedOutcome,
  type AgentFileDetail,
  type AgentFilesResponse,
  type AgentsResponse,
  type RunCustodyResponse,
  type Artifact,
  type BootstrapResponse,
  type BurndownResponse,
  type Check,
  type CreateInstallResponse,
  type ContextBundle,
  type CriticalPathResponse,
  type PickEpicResponse,
  type WorktreeCleanupResponse,
  type ContextShared,
  type ItemSharedResponse,
  type LeaseRow,
  type DesignReviewRow,
  type OverlapHandlingResponse,
  type OverlapRow,
  type PutItemSharedResponse,
  type RadarResponse,
  type SharedPartOwnerRow,
  type SharedPartsResponse,
  type UndeclaredHoldRow,
  type DecideResponse,
  type Drift,
  type DriftListResponse,
  type InstructionReportSource,
  type InstructionsInput,
  type Proposal,
  type ProposalsResponse,
  type RestoreDriftResponse,
  type DecisionRecord,
  type OwnerDecisionRead,
  type OwnerGrant,
  type EventRow,
  type Forecast,
  type HumanReviewItem,
  type InstallCheckResponse,
  type InstallClient,
  type InstallClientResult,
  type InstallStateResponse,
  type InstallsResponse,
  type ItemDetailResponse,
  type NoEpicResponse,
  type ItemActivityPageResponse,
  type ItemResume,
  type ItemSummary,
  type ItemText,
  type ItemView,
  type JiraImport,
  type LabelPageResponse,
  type NeedsYouResponse,
  type RoadmapRead,
  type BriefResponse,
  type OverviewItemsResponse,
  type InstallOverviewResponse,
  type InstallRow,
  type UninstallResponse,
  type OverviewResponse,
  type OnboardingKitResponse,
  type OnboardingListResponse,
  type OnboardingSession,
  type OnboardPromptArgs,
  type Project,
  type PushTargetResponse,
  type PushTargetTestResponse,
  type Question,
  type QuestionSet,
  type Resource,
  type ReviewResponse,
  type ReviewMoveDecideResponse,
  type ReviewMovesApproveAllResponse,
  type RouteBody,
  type RouteParams,
  type RouteQuery,
  type RouteResult,
  type RecommendInput,
  type SaveAnswerInput,
  type SearchResponse,
  type SettingsResponse,
  type StepResponse,
  type SignalKind,
  type Timeline,
  type ToolInput,
  type ToolName,
  type ToolOutput,
  type WorkResponse,
  type WorkspaceState,
  type WorkspacesResponse,
  type Workflow,
  type WorkStep,
  type Problem,
  type UpdateAttempt,
  type UpdateRequest,
  type UpdateRequestBody,
  type UpdaterNextResponse,
  type UpdaterReportBody,
  type UpdaterReportResponse,
  type UpdaterStatusResponse,
  type RoadmapMutation,
  type RoadmapPromoteInput,
  type RoadmapReorderInput,
} from '@docket/shared';
import { computeRunSessionRoutes } from './run-session-routes.js';
import type { Config, SecretStore } from '../config.js';
import type { UsageService } from './usage.js';
import type { answer, listNotices, readNotice, scheduleNotices } from './notices/service.js';
import type { createDeliveryService } from './delivery-metrics.js';
import type { createEstimateTrendsService } from './estimate-trends.js';
import type { createKnownService } from './workflow/known.js';
import type { Db } from '../db/client.js';
import type { CallLog } from '../jobs/logs.js';
import type { Actor, WriteContext, WritePath } from './write.js';
import type { RadarApplied, RadarPlan, RadarRunInput, RadarRunResult } from './radar.js';
import type { ActivityFinding } from './run-activity.js';
import type { SplitInput } from './split.js';
import type { DigestService } from './digest.js';
import type { createAdvisorMemoryService } from './advisor-memory.js';
import type { createChatAttachmentsService } from './chat-attachments.js';
import type { FoundProblem, ProblemsService } from './problems.js';
import type { SyncService } from './sync.js';
import type { ResourceRegisterService } from './resource-register.js';
import type {
  ConfirmGrantInput,
  preapproveOwnerStep,
  reserveGrant,
  reconcileGrant,
  recordDelegatedChoice,
  grantHistory,
} from './owner-grants.js';

export type { Actor, WriteContext } from './write.js';

// ---- Contexts ----

export interface ReadContext {
  readonly db: Db;
  /** Who is asking: the owner, or an agent (client, label, session, run). */
  readonly actor: Actor;
  /** ISO-8601 UTC. */
  readonly now: string;
}

/** A read context used for the non-event bookkeeping writes (see the header). */
export type ReceiptContext = ReadContext;

export function readContext(db: Db, actor: Actor, now: Date | string): ReadContext {
  return { db, actor, now: typeof now === 'string' ? now : now.toISOString() };
}

export type RunSessionRoute =
  | { kind: 'ended' | 'live' | 'recover' | 'replaceChild' | 'takeover' }
  | { kind: 'child' | 'replaceProducer'; itemId: string }
  | { kind: 'claim'; claimant: string; expires: string; sameProducer: boolean }
  | { kind: 'release'; itemId: string; producer: boolean }
  | { kind: 'review'; claimant: string };

/** §5.88. Ordered guidance for a refused write, without signalling the run. */
export function runSessionRoutes(
  read: ReadContext,
  runId: string,
  config: Config,
  hasStream: (sessionId: string) => boolean,
): RunSessionRoute[] {
  return computeRunSessionRoutes(read, runId, config, hasStream);
}

// ---- Not implemented yet ----

/**
 * Thrown by a stub. Adapters replace the message with their own name for
 * the operation: the tool (MCP) or `METHOD path` (API, as a 501).
 */
export class NotImplementedError extends ToolError {
  readonly operation: string;
  constructor(operation: string) {
    super('unavailable', `Not implemented yet: ${operation}`);
    this.name = 'NotImplementedError';
    this.operation = operation;
  }
}

export function isNotImplemented(err: unknown): err is NotImplementedError {
  return err instanceof NotImplementedError;
}

/**
 * DKT-60 slice 1: a field whose contract has landed before its behaviour
 * (the contract ticket DKT-63 adds the schema; the ticket that owns the rule
 * replaces the call). Answers `unavailable` "<field> is not available yet",
 * naming the field, unlike a stub method, whose message the adapter replaces
 * with the tool's name. Nothing is written: the throw rolls the write back.
 */
export function notAvailableYet(field: string): never {
  return sharedNotAvailableYet(field);
}

/** A stub method: throws `NotImplementedError` for `service.method`. */
export const notImplemented = (operation: string) => (): never => {
  throw new NotImplementedError(operation);
};

// ---- Input and result types ----

/** A tool's arguments as a service receives them: the idempotency key is the write path's. */
export type In<N extends ToolName> = Omit<ToolInput<N>, 'idempotency_key'>;

/** A tool's result as a service returns it: `replayed` and `warnings` are added by the adapter. */
export type Out<N extends ToolName> = Omit<ToolOutput<N>, 'replayed' | 'warnings'>;

/** An owner mutation's result without the `mutation_id` (the API adds it from the write path). */
export type OwnerOut<T> = Omit<T, 'mutation_id'>;

/** Notes and an answer `get_item` delivered, to be marked read after the response is built (§5.7). */
export interface DeliveryReceipt {
  item_id: string;
  owner_note_ids: string[];
  /** The questions whose answers were delivered. */
  question_ids: string[];
  /** DKT-608: the discussions this read showed; their agent counts as told. */
  discussion_ids?: string[];
  coordinator_dispatch_id?: string;
}

/** What `get_item` reads, and what it delivered. */
export interface ItemRead {
  item: ItemView;
  delivery: DeliveryReceipt | null;
}

/** A run signal (BUILD_SPEC §5.4): any call naming a run. */
export interface RunSignalInput {
  run_id: string;
  kind: SignalKind;
  session_id: string | null;
}

/** A file to store as a document version (BUILD_SPEC §5.10). `Blob` satisfies it. */
export interface UploadFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

/** Bytes streamed to the docs volume before the database write (nothing is overwritten). */
export interface StagedFile {
  path: string;
  size: number;
  sha256: string;
  mime: string;
  original_name: string;
}

/** A stored version, ready to stream back with the right headers (§5.10). */
export interface DocumentContent {
  document_version_id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  /** Absolute path on the docs volume. */
  path: string;
  /** `inline` for the preview formats, else `attachment`. */
  disposition: 'inline' | 'attachment';
}

/** Stored version fields used to choose a safe preview without reading its bytes. */
export interface DocumentMetadata {
  document_version_id: string;
  name: string;
  mime: string;
  size: number;
}

export type UploadFields = RouteBody<'agentUpload.post'>;

export interface BlockState {
  blocked: boolean;
  /** Unresolved blockers. */
  blocked_by: string[];
  /** What each unresolved blocker is waiting for. */
  waiting_for: Record<string, 'done' | 'merge' | 'verification'>;
}

export interface BackupLocationStatus {
  location: 'volume' | 'extra';
  path: string;
  last_success_at: string | null;
  keep_days: number;
  last_error: string | null;
}

/** Why the nightly backup needs the owner (decision 41); it clears on the next success. */
export interface BackupTrouble {
  state: 'failed' | 'overdue';
  /** The last run's error, for `failed`. */
  error: string | null;
  last_success_at: string | null;
  /** The scheduled time that should have a backup by now. */
  due_at: string;
}

export interface BackupResult {
  archive_path: string;
  extra_copy: { path: string; ok: boolean; error: string | null } | null;
}

// ---- Services (BUILD_SPEC §5) ----

/** Items: create, edit, status (§5.1), labels, the owner's field and text edits (decision 22). */
export interface ItemsService {
  create(w: WriteContext, input: In<'create_item'>): ItemSummary;
  /** Decision 48: split a ticket in one write. `create_item` with `split_from` lands here too. */
  split(w: WriteContext, input: SplitInput): { item: ItemSummary; source: ItemSummary };
  update(w: WriteContext, input: In<'update_item'>): ItemSummary;
  /** `PATCH /api/items/:id`: priority, planning/ready moves, and inline text edits. */
  ownerPatch(w: WriteContext, input: { id: string } & RouteBody<'items.patch'>): ItemText;
  clearStatusPin(w: WriteContext, input: { id: string }): ItemText;
  /** Transitions with their guards; an invalid one is `validation` listing the allowed ones. */
  setStatus(w: WriteContext, input: In<'set_status'>): ItemSummary;
  /** `get_item`: the view, trimmed by `view` and `fields`, plus what it delivered. */
  get(r: ReadContext, input: In<'get_item'>): ItemRead;
  upsertLabel(w: WriteContext, input: In<'upsert_label'>): Out<'upsert_label'>;
  /** *Move N to Ready* on the label page; returns the moved IDs. */
  moveLabelToReady(w: WriteContext, input: RouteParams<'labels.moveToReady'>): string[];
}

export type ResumePurpose = 'work' | 'exit' | 'heartbeat';

/** Lead claims, leases and runs (§5.3, §5.4). */
export interface RunsService {
  claim(w: WriteContext, input: In<'claim_lead'>, resumeToken?: string): Out<'claim_lead'>;
  release(w: WriteContext, input: In<'release_lead'>): ItemSummary;
  /** The owner's *Release lead claim*. */
  ownerRelease(w: WriteContext, input: { id: string } & RouteBody<'items.release'>): ItemSummary;
  /** Hand an In progress Epic to another producer without restarting its readiness gates. */
  ownerHandoffEpic(
    w: WriteContext,
    input: { id: string } & RouteBody<'items.handoffEpic'>,
  ): ItemSummary;
  /** The owner's *Return to Ready*. */
  returnToReady(
    w: WriteContext,
    input: { id: string } & RouteBody<'items.returnToReady'>,
  ): ItemSummary;
  /**
   * Claim and start record the recovery fields (§5.16): workspace,
   * orchestrator, `external`, and the brief, stored as an immutable `brief`
   * document version (`brief-<run_id>.md`) unless a `brief_document_version_id`
   * is given.
   */
  requestInvestigator(w: WriteContext, bugId: string): void;
  startRun(w: WriteContext, input: In<'start_run'>, resumeToken?: string): Out<'start_run'>;
  /** Rebind an unexpired same run using its rotating credential or old session proof. */
  recoverSession(
    w: WriteContext,
    input: In<'recover_run_session'>,
    nextResumeDigest?: string,
  ): Out<'recover_run_session'>;
  /**
   * Not an event: renews the lease, records the signal, and applies the
   * workspace patch, `note`, `current_step_id` and `external`. Returns the
   * run's `resources`. Declaring or releasing resources is an event, so the
   * adapter does that first, through `updateResources`.
   */
  heartbeat(r: ReceiptContext, input: In<'heartbeat'>): Out<'heartbeat'>;
  /**
   * A heartbeat's `resources_started` (new `rsc_…` IDs; event
   * `resource.declared`) and `resources_released` (event `resource.released`).
   * A later run of the same item may release an earlier run's resources.
   */
  updateResources(w: WriteContext, input: ResourceChanges): { resources: ResourceRef[] };
  /**
   * DKT-134: a heartbeat's `phase` and `check_in_minutes` (event
   * `run.activity_declared`). The adapter calls it through the write path with
   * any resource changes, after the heartbeat's own step and `external` checks;
   * it never signals, parks or renews the run.
   */
  declareActivity(
    w: WriteContext,
    input: {
      run_id: string;
      phase: ActivityPhase;
      check_in_minutes?: number;
      current_step_id?: string;
      external?: Record<string, unknown>;
    },
  ): Record<string, never>;
  /** Ends the run with `end_reason` `finished` or `failed`; warns on unreleased resources and unpushed commits. */
  finish(w: WriteContext, input: In<'finish_run'>): Out<'finish_run'>;
  /** `park_run` (§5.16): state `parked`, lease suspended, claim kept; event `run.parked`. */
  park(w: WriteContext, input: In<'park_run'>): Out<'park_run'>;
  /**
   * A later mutating call with a parked run's `run_id` resumes it (state
   * `open`, lease renewed; event `run.resumed`). The MCP signal hook calls it;
   * read-only tools never do (decision 42).
   */
  resume(w: WriteContext, input: { run_id: string; purpose?: ResumePurpose }): { resumed: boolean };
  /**
   * Decision 42 (`update_run_status`): a named coordinator sets the item's lead
   * run's current action, park reason or waiting-on, or resumes it. Never the
   * run's own signal; grants no claim, close, review or owner power.
   */
  updateStatus(w: WriteContext, input: In<'update_run_status'>): Out<'update_run_status'>;
  /**
   * Decision 44: coordinator parks past their deadline go back to `open` (or
   * `needs_input`) on a restart-grace lease, one `run.park_expired` each. The
   * normal lease path then ends a run that never returns.
   */
  expireCoordinatorParks(w: WriteContext, runId?: string): { expired: string[] };
  /** Decision 42: raise the flags the activity check found; one event each. */
  recordActivity(w: WriteContext, findings: readonly ActivityFinding[]): { raised: string[] };
  /** Decision 42: newer counts on flags already raised. Bookkeeping: no event, no version. */
  refreshActivity(r: ReceiptContext, findings: readonly ActivityFinding[]): void;
  /** Decision 42: holds past their time end; a story with no worker on it returns to Ready. */
  expireProducerHolds(w: WriteContext, runId?: string): { returned: string[] };
  /** Decision 53: what a write on this run is told when a paused project keeps it parked; else null. */
  pausedParkNote(r: ReadContext, runId: string): string | null;
  /** Every call carrying `run_id` (the MCP signal hook): renew the lease, record the signal. */
  recordSignal(r: ReceiptContext, signal: RunSignalInput): void;
  /** The sweeper: expired leases → run `interrupted`, item back to Ready. */
  expireLeases(w: WriteContext, runId?: string): { interrupted: string[] };
  /**
   * Service start (decision 41): open runs stay open with their claim, and each
   * lead's lease runs at least `graceMs` from now. A child, which has no lease,
   * gets a deadline to signal instead; a deadline from an earlier restart stands.
   * One `service.restarted` event when any were kept; none on a quiet database.
   */
  keepOpenRuns(w: WriteContext, input: { graceMs: number }): { kept: string[] };
  /**
   * Child runs still silent at their restart deadline → `interrupted`
   * (`service_restart`), one `run.ended` each. Their parent and item are untouched.
   */
  endSilentChildren(w: WriteContext, runId?: string): { ended: string[] };
  /** Sessions of open runs, for the 60 s ping. */
  openRunSessions(r: ReadContext): { run_id: string; session_id: string }[];
}

/** A heartbeat's resource changes (MCP_SPEC §5.4). */
export interface ResourceChanges {
  run_id: string;
  resources_started?: In<'heartbeat'>['resources_started'];
  resources_released?: In<'heartbeat'>['resources_released'];
}

/** A resource as a heartbeat returns it. */
export interface ResourceRef {
  id: string;
  label: string;
}

/**
 * Recovery (owner decision 26; BUILD_SPEC §5.16; MCP_SPEC §5.9): workspace
 * state, `Item.resume`, the restart list, and the owner's two Problems
 * actions. Docket only records: nothing here touches the host.
 */
export interface RecoveryService {
  /** `recovery_report`: read-only. */
  report(r: ReadContext, input: In<'recovery_report'>): Out<'recovery_report'>;
  /** Derived state per worktree path, from reported data only (decision T23). */
  workspaceStates(r: ReadContext, input: { paths: string[] }): Record<string, WorkspaceState>;
  /** `Item.resume` for `get_item`: null unless the item is resumable or its last run was interrupted. */
  itemResume(r: ReadContext, input: { item_id: string }): ItemResume | null;
  /** `GET /api/workspaces`: Agents → Workspaces. */
  workspaces(r: ReadContext, input: RouteQuery<'workspaces.list'>): WorkspacesResponse;
  /**
   * `GET /api/workspaces/cleanup` (decision 48): every worktree of the project's
   * repository with a verdict, from the host helper's facts (B68, B76).
   */
  worktreeCleanup(r: ReadContext, input: RouteQuery<'workspaces.cleanup'>): WorktreeCleanupResponse;
  /** *Mark released* on an orphaned resource (owner; event `resource.released`). */
  ownerReleaseResource(
    w: WriteContext,
    input: RouteParams<'resources.release'> & RouteBody<'resources.release'>,
  ): Resource;
  /**
   * *Keep for later* or *Safe to discard* on unpushed work (owner; decision 41;
   * sets `unpushed_handled_at` and `unpushed_outcome`; event
   * `run.unpushed_handled`). Records a choice: nothing is committed, pushed,
   * saved or deleted.
   */
  markUnpushedHandled(
    w: WriteContext,
    input: RouteParams<'runs.unpushedHandled'> & RouteBody<'runs.unpushedHandled'>,
  ): { run_id: string; unpushed_handled_at: string; outcome: UnpushedOutcome };
}

/** One agent file as shipped in the image (`skills/<name>/SKILL.md`, `skills/<name>/references/<topic>.md`, `docs/templates/AGENTS-docket.md`). */
export interface BundledAgentFile {
  /** `skill:<name>`, `skill:<name>--<topic>` (a reference, decision 66) or `agents_block`. */
  key: string;
  content: string;
}

/**
 * Agent files and Workflow notes (owner decision 29; BUILD_SPEC §5.17;
 * FR-121–FR-123). For a project, a file's effective version is its project
 * override, else the service-wide edit, else bundled. Every edit is a new
 * immutable version; an upgrade never overwrites an owner edit.
 */
export interface AgentFilesService {
  /**
   * At startup: add a bundled version for each file whose image copy differs
   * from the newest bundled version (event `agent_file.updated`, actor system),
   * and retire each bundled skill reference the image no longer ships (decision 66).
   */
  syncBundled(
    w: WriteContext,
    input: { files: BundledAgentFile[] },
  ): { added: string[]; retired: string[] };
  /** `GET /api/agent-files`: the effective set, for a project or service-wide. */
  list(r: ReadContext, input: RouteQuery<'agentFiles.list'>): AgentFilesResponse;
  /** `GET /api/agent-files/:key`: every layer with its history, and the bundled-updated flag. */
  get(
    r: ReadContext,
    input: RouteParams<'agentFiles.get'> & RouteQuery<'agentFiles.get'>,
  ): AgentFileDetail;
  /** *Edit*: a new version in the service or project layer (event `agent_file.updated`). */
  put(
    w: WriteContext,
    input: RouteParams<'agentFiles.put'> & RouteBody<'agentFiles.put'>,
  ): AgentFileDetail;
  /** *Revert to …*: back to the layer below (event `agent_file.reverted`). */
  revert(
    w: WriteContext,
    input: RouteParams<'agentFiles.revert'> & RouteBody<'agentFiles.revert'>,
  ): AgentFileDetail;
  /** `GET /api/projects/:key/workflow`: the current notes (version 0 and empty when none) and history. */
  workflow(r: ReadContext, input: RouteParams<'workflow.get'>): Workflow;
  /** A new Workflow notes version (event `workflow.updated`); `get_context` delivers the newest (§5.15). */
  putWorkflow(
    w: WriteContext,
    input: RouteParams<'workflow.put'> & RouteBody<'workflow.put'>,
  ): Workflow;
}

/** An install ready to record: built (and, for push, written) outside any transaction. */
export interface PreparedInstall {
  input: RouteBody<'installs.create'>;
  /** One part per client, Claude Code first (decision 34): each is its own install. */
  parts: {
    client: InstallClient;
    install_id: string;
    /** The effective files' versions, as in `.docket-manifest.json`. */
    manifest: { key: string; version_id: string; sha256: string }[];
    /** Command installs: the files the bundle will write, for the summary. */
    paths: InstallClientResult['files'];
    /** Push only: what was written into the push root. */
    files?: InstallClientResult['files'];
  }[];
}

/** What `docket-update` sends (decision 56): this checkout's hashes, never file text. */
export interface AgentUpdateRequest {
  project: string;
  client: InstallClient;
  /** The install ID in this checkout's manifest. */
  from?: string | undefined;
  files: {
    key: string;
    /** The file here, hashed as the check hashes it. */
    sha256: string;
    /** What the manifest here says Docket sent; absent when it doesn't list the file. */
    sent?: string | undefined;
    version_id?: string | undefined;
  }[];
}

/** `removed`: a skill reference Docket no longer ships, unmodified, which the install step deletes (decision 66). */
export type UpdateChange = 'added' | 'updated' | 'same' | 'kept' | 'retired' | 'removed';

/** One update, planned against a checkout's hashes. Nothing is stored until `recordUpdate`. */
export interface PreparedUpdate {
  input: AgentUpdateRequest;
  /** False when this checkout already holds all it can take. */
  changed: boolean;
  /** The folder recorded for the install it replaces. */
  path: string | null;
  plan: { change: UpdateChange; path: string; note?: string }[];
  copied: { path: string; text: string; mode: number }[];
  /** The Docket section to merge; null keeps what's there. */
  block: string | null;
  /** The connection entry to merge; null keeps what's there. */
  connection: string | null;
  manifest: { key: string; path: string; version_id: string; sha256: string }[];
}

/** A command install's bundle, ready to stream (`GET /install/:token`). */
export interface InstallBundle {
  install_id: string;
  /** Every client's install in the bundle (decision 34); the download marks each one used. */
  install_ids: string[];
  /** For `Content-Disposition`, e.g. `docket-<install_id>.tar.gz`. */
  filename: string;
  bytes: Uint8Array;
}

/**
 * Installs (owner decision 29; BUILD_SPEC §5.17; FR-124–FR-127): the bundle,
 * the single-use download token, push into the opt-in push root, the log
 * and the check. Never runs anything on the host, follows symlinks out of
 * the push root, or reads outside it. Host I/O happens outside the write
 * transaction, so the routes call these in two steps (like `/agent-upload`).
 */
export interface InstallsService {
  /** `POST /api/installs`, step 1: resolve the effective set and build the bundle; push writes the files. */
  prepare(r: ReadContext, input: RouteBody<'installs.create'>): Promise<PreparedInstall>;
  /**
   * Step 2: record the install. A command install stores its token's sha256
   * and expiry and returns the commands; a push install is logged now
   * (event `install.recorded`).
   */
  record(w: WriteContext, input: PreparedInstall): CreateInstallResponse;
  /** `GET /api/install-state`: each client's install state there (decision 34). */
  state(r: ReadContext, input: RouteQuery<'installs.state'>): Promise<InstallStateResponse>;
  /** `GET /api/installs`: the install log, newest first. */
  list(r: ReadContext, input: RouteQuery<'installs.list'>): InstallsResponse;
  /** `POST /api/installs/:id/check`: diff a pushed install's files against its manifest. */
  check(r: ReadContext, input: RouteParams<'installs.check'>): Promise<InstallCheckResponse>;
  /** `GET /install/:token`, step 1: the bundle for a valid, unused, unexpired token, else `not_found`. */
  bundleForToken(r: ReadContext, input: RouteParams<'install.download'>): Promise<InstallBundle>;
  /** Step 2: mark the token used and log the install (event `install.recorded`). */
  markDownloaded(w: WriteContext, input: { install_id: string }): void;
  /** `GET /api/install-overview`: every project's repo installs (decision 50). */
  overview(r: ReadContext): InstallOverviewResponse;
  /** `POST /api/installs/:id/uninstall`: a single-use uninstall command and its script. */
  issueUninstall(w: WriteContext, input: RouteParams<'installs.uninstall'>): UninstallResponse;
  /** `GET /uninstall/:token`, step 1: the uninstall step for a valid, unused token. */
  uninstallBundle(r: ReadContext, input: RouteParams<'uninstall.download'>): Promise<InstallBundle>;
  /** Step 2: mark the uninstall token downloaded; its report is accepted once after that. */
  markUninstallDownloaded(w: WriteContext, input: { install_id: string }): void;
  /** `POST /uninstall/:token/report`: record what the step did, so status updates. */
  recordUninstall(
    w: WriteContext,
    input: { token: string; report: RouteBody<'uninstall.report'> },
  ): { recorded: true };
  /** `POST /api/installs/:id/mark-removed`: a legacy user-wide install removed by hand; undoable. */
  markRemoved(w: WriteContext, input: RouteParams<'installs.markRemoved'>): InstallRow;
  /** `POST /agent/update`, step 1 (decision 56): compare a checkout's hashes with the current files. */
  prepareUpdate(r: ReadContext, input: AgentUpdateRequest): PreparedUpdate;
  /** Step 2: the install this update will be, unconfirmed until it reaches the main branch. */
  recordUpdate(w: WriteContext, input: PreparedUpdate): string | null;
  /** Step 3: the tar.gz the updater unpacks. */
  updateBundle(input: PreparedUpdate, installId: string | null, now: string): Promise<Buffer>;
  /** The one line for an agent whose project's installed files are behind; null otherwise. */
  updateNoticeFor(r: ReadContext, input: { project: string; reported?: string }): string | null;
  /** Fetched updates the main branch now holds (read-only git, outside any write). */
  landedUpdates(r: ReadContext): Promise<string[]>;
  /** Mark those updates as what the repo has installed. */
  confirmLanded(w: WriteContext, input: { ids: readonly string[] }): void;
  /** `GET /api/push-target`: whether `DOCKET_PUSH_ROOT` is set and writable, with both paths. */
  pushTarget(r: ReadContext): Promise<PushTargetResponse>;
  /** `POST /api/push-target/test`: write and remove a probe file. Not an event. */
  testPushTarget(r: ReadContext): Promise<PushTargetTestResponse>;
}

// ---- Agent proposals and drift (owner decision 30; BUILD_SPEC §5.19) ----

/**
 * Agents' proposed changes to agent files and Workflow notes (FR-128–FR-130).
 * A proposal changes nothing until the owner approves it; approval saves a
 * new version of the target (author "proposed by <client · label> · approved
 * by owner") and is undoable like any owner edit.
 */
export interface AgentProposalsService {
  /** `get_agent_files`: the files in effect for a project; full content only for `file`. */
  files(r: ReadContext, input: In<'get_agent_files'>): Out<'get_agent_files'>;
  /**
   * `propose_agent_file_change`: store a pending proposal (event
   * `agent_file.proposed`). At most 5 pending per file and project; a newer
   * proposal from the same run replaces its own older one. Write checks apply.
   */
  propose(
    w: WriteContext,
    input: In<'propose_agent_file_change'>,
  ): Out<'propose_agent_file_change'>;
  /** `GET /api/agent-file-proposals`: newest first. */
  list(r: ReadContext, input: RouteQuery<'proposals.list'>): ProposalsResponse;
  /** *Approve* or *Edit, then approve* (event `agent_file.proposal_decided`). */
  approve(
    w: WriteContext,
    input: RouteParams<'proposals.approve'> & RouteBody<'proposals.approve'>,
  ): Proposal;
  /** *Decline…*, with an optional note (event `agent_file.proposal_decided`). */
  decline(
    w: WriteContext,
    input: RouteParams<'proposals.decline'> & RouteBody<'proposals.decline'>,
  ): Proposal;
  /** Proposer-only retraction of a pending proposal through withdraw_decision. */
  withdraw(w: WriteContext, input: { proposal_id: string; reason: string }): Proposal;
}

/** One instruction report, as `claim_lead` or the push-folder check produced it. */
export interface InstructionReportInput {
  source: InstructionReportSource;
  /** The claiming run (source `agent`). */
  run_id?: string;
  install_id?: string;
  project?: string;
  /** The workspace or install path. */
  location?: string;
  /**
   * The reported files. `withheld: 'secret'` marks a file whose text looked
   * like a secret: the adapter (or the push check) removed the text before
   * the write check, so the report still counts and nothing secret is stored.
   */
  files: (InstructionsInput['files'][number] & { withheld?: 'secret' })[];
}

/** A *Restore* ready to record: the reinstall, built (and for push written) outside any transaction. */
export interface PreparedRestore {
  drift_id: string;
  install: PreparedInstall;
}

/**
 * Drift: installed agent files that differ from what was sent (FR-131–FR-133).
 * Reports come from agents on `claim_lead` and from the scheduled check of
 * push installs (`DOCKET_DRIFT_CHECK_INTERVAL`, and at startup). A report
 * that differs from its install's manifest raises one open record per
 * install and file (event `drift.detected`); a remedy resolves it (event
 * `drift.resolved`). *Keep local* accepts the hash: no new alert until it
 * changes again.
 */
export interface DriftService {
  /** Decision 50: an uninstalled install's open records are closed; there's nothing left to compare. */
  closeForRemovedInstall(w: WriteContext, installId: string): void;
  /** Store a report and raise or refresh drift against its install's manifest. Runs inside `claim_lead`'s write. */
  recordReport(
    w: WriteContext,
    input: InstructionReportInput,
  ): { report_id: string; drift_ids: string[] };
  /** The scheduled check, step 1: read every push install's files (host I/O, outside any transaction). */
  checkPushInstalls(r: ReadContext): Promise<InstructionReportInput[]>;
  /** Step 2: record what the check found (`recordReport` for each). */
  recordChecks(
    w: WriteContext,
    input: { reports: InstructionReportInput[] },
  ): { drift_ids: string[] };
  /** `GET /api/drift`: open first, newest first. */
  list(r: ReadContext, input: RouteQuery<'drift.list'>): DriftListResponse;
  /** *Adopt as <project>'s copy* (the default for a user-wide install): an owner edit; undoable. */
  adopt(w: WriteContext, input: RouteParams<'drift.adopt'>): Drift;
  /** *Restore Docket's version*, step 1: rebuild the install (push writes the files). */
  restorePrepare(r: ReadContext, input: RouteParams<'drift.restore'>): Promise<PreparedRestore>;
  /** Step 2: record the reinstall and resolve the drift. */
  restoreRecord(
    w: WriteContext,
    input: PreparedRestore,
  ): Omit<OwnerOut<RestoreDriftResponse>, 'warnings'>;
  /** *Keep local*: accept the local hash. */
  keepLocal(w: WriteContext, input: RouteParams<'drift.keepLocal'>): Drift;
}

// ---- Onboarding (owner decision 31; BUILD_SPEC §5.20) ----

/**
 * Onboarding sessions (FR-135–FR-140). An agent starts one with
 * `onboard_project` (creating the project when the key is free, with
 * `created_by` set, or adopting it; events `project.created` and
 * `onboarding.started`) and finishes it with `finish_onboarding` (event
 * `onboarding.finished`, for you). The same client calling `onboard_project`
 * again while its session is in progress gets that session back; another
 * client's session in progress is `forbidden` (B29). Events written during a
 * session carry `data.onboarding_session`, so the card can count them. The
 * owner marks it reviewed (event `onboarding.reviewed`).
 */
export interface OnboardingService {
  /** `onboard_project`: create or adopt, start (or resume) the session, return the guide. */
  start(w: WriteContext, input: In<'onboard_project'>): Out<'onboard_project'>;
  /** `finish_onboarding`: ready for review, with the session's change counts. */
  finish(w: WriteContext, input: In<'finish_onboarding'>): Out<'finish_onboarding'>;
  /**
   * The effective onboarding guide for a project (agent file `guide:onboarding`;
   * default `docs/templates/ONBOARDING-guide.md`), with the key filled in. The
   * `onboard` prompt returns it as a user message; the project need not exist yet.
   */
  guide(r: ReadContext, input: OnboardPromptArgs): string;
  /** `GET /api/onboarding`: newest first. */
  list(r: ReadContext, input: RouteQuery<'onboarding.list'>): OnboardingListResponse;
  /** *Mark reviewed* (event `onboarding.reviewed`). Not undoable. */
  markReviewed(w: WriteContext, input: RouteParams<'onboarding.reviewed'>): OnboardingSession;
  /**
   * DKT-60 FR-207: *Approve and install* on the Workflow kit: approve the
   * notes proposal, record the project's mode, kit date and constitution
   * path, ready the reconciliation ticket as the owner, and return the
   * install prefill with the seeds (event `onboarding.kit_approved`). Not
   * undoable. A stub until DKT-78.
   */
  approveKit(
    w: WriteContext,
    input: RouteParams<'onboarding.kit'> & RouteBody<'onboarding.kit'>,
  ): OwnerOut<OnboardingKitResponse>;
}

/**
 * Shared changes and conflict guardrails (decision 36; BUILD_SPEC §5.21;
 * FR-158–FR-164; MCP_SPEC §5.15). B38 (T182) implements the registry,
 * declarations and the reads; B39 fills the rest: leases, overlap and hold
 * decisions and `get_context.shared` (T183), and the radar (T184). The Ready
 * gate, the overlap check at the claim and the changed-file check at hand-off
 * land in `items.setStatus`, `runs.claim` and `packets.submit` (T183),
 * calling `overlapsFor` (shared-changes.ts) and this service.
 */
export interface SharedChangesService {
  /**
   * `declare_shared_changes`: replace the item's declaration, or declare none;
   * register `new_parts` (never single-writer); return the informational
   * overlaps. Events `shared.declared` and `shared_part.saved`.
   */
  declare(w: WriteContext, input: In<'declare_shared_changes'>): Out<'declare_shared_changes'>;
  /** `list_shared_parts`: the registry with in-flight declarations and leases. Read-only. */
  listParts(r: ReadContext, input: In<'list_shared_parts'>): Out<'list_shared_parts'>;
  /**
   * `take_lease` when the item already holds the part's live lease: move its
   * expiry, outside the write path (a renewal writes no event, like a
   * heartbeat). Null when it isn't a renewal; then `takeLease` runs.
   */
  renewLease(r: ReadContext, input: In<'take_lease'>): Out<'take_lease'> | null;
  /** `take_lease` (B39): `lease_held` when another item holds it. Event `lease.taken`. */
  takeLease(w: WriteContext, input: In<'take_lease'>): Out<'take_lease'>;
  /** `release_lease` (B39): event `lease.ended`. */
  releaseLease(w: WriteContext, input: In<'release_lease'>): Out<'release_lease'>;
  /** `get_context.shared` (B39), cut to `max_chars` with `truncated` set. */
  contextFor(r: ReadContext, input: { item_id: string; max_chars: number }): ContextShared;
  /** `GET /api/projects/:key/shared-parts`. */
  ownerList(
    r: ReadContext,
    input: RouteParams<'sharedParts.list'> & RouteQuery<'sharedParts.list'>,
  ): SharedPartsResponse;
  /** `POST /api/projects/:key/shared-parts` (undoable). */
  ownerCreate(
    w: WriteContext,
    input: { project: string; part: RouteBody<'sharedParts.create'> },
  ): SharedPartOwnerRow;
  /** `PATCH /api/shared-parts/:id`: paths, single-writer, note, archive and restore (undoable). */
  ownerUpdate(
    w: WriteContext,
    input: RouteParams<'sharedParts.update'> & RouteBody<'sharedParts.update'>,
  ): SharedPartOwnerRow;
  /** `GET /api/items/:id/shared`: the item's Shared changes section. */
  itemShared(r: ReadContext, input: RouteParams<'itemShared.get'>): ItemSharedResponse;
  /** `PUT /api/items/:id/shared`: the owner edits the declaration (undoable). */
  ownerDeclare(
    w: WriteContext,
    input: RouteParams<'itemShared.put'> & RouteBody<'itemShared.put'>,
  ): OwnerOut<PutItemSharedResponse>;
  /**
   * `POST /api/items/:id/shared/branches` (B41): the owner adds a branch to
   * the item's reported branches for the radar, or removes one. Event
   * `branch.reported` (undoable).
   */
  ownerBranches(
    w: WriteContext,
    input: RouteParams<'itemShared.branches'> & RouteBody<'itemShared.branches'>,
  ): ItemSharedResponse;
  /** *Run one after the other* or *They're compatible* (B39): event `overlap.decided`. */
  decideOverlap(
    w: WriteContext,
    input: RouteParams<'overlaps.decide'> & RouteBody<'overlaps.decide'>,
  ): OverlapRow;
  /**
   * Decision 39: the owner overrules an automatic outcome from the ticket
   * (*Run in parallel*, *Run in order*). Undoable. Event `overlap.decided`.
   */
  overruleOverlap(
    w: WriteContext,
    input: RouteParams<'overlaps.overrule'> & RouteBody<'overlaps.overrule'>,
  ): OverlapRow;
  /** Decision 39: *Approve the design change* or *Send back*. Owner only; undoable. */
  decideDesignReview(
    w: WriteContext,
    input: RouteParams<'designReviews.decide'> & RouteBody<'designReviews.decide'>,
  ): DesignReviewRow;
  /** Decision 39: Settings → Overlap handling. Owner only: no MCP tool writes it. */
  overlapHandling(r: ReadContext): OverlapHandlingResponse;
  setOverlapHandling(
    w: WriteContext,
    input: RouteBody<'overlapHandling.set'>,
  ): OverlapHandlingResponse;
  /** *Add to the declaration* or *Send back* (B39): event `undeclared.decided`. */
  decideHold(
    w: WriteContext,
    input: RouteParams<'undeclaredHolds.decide'> & RouteBody<'undeclaredHolds.decide'>,
  ): UndeclaredHoldRow;
  /** *Release lease* (B39): event `lease.ended`, `end_reason: owner_released`. */
  ownerReleaseLease(w: WriteContext, input: RouteParams<'leases.release'>): LeaseRow;
  /** `GET /api/projects/:key/radar`: the settings, state and open findings. */
  radar(r: ReadContext, input: RouteParams<'radar.get'>): RadarResponse;
  /** `PUT /api/projects/:key/radar` (B39, T184): `repo_path` must be inside `DOCKET_PUSH_ROOT`. */
  setRadar(
    w: WriteContext,
    input: RouteParams<'radar.settings'> & RouteBody<'radar.settings'>,
  ): RadarResponse;
  /**
   * A radar run (B39, T184; radar.ts), in three steps so git never holds the
   * write transaction: `planRadar` reads and trial-merges (writes nothing),
   * `recordRadar` writes findings and clearings (events `radar.found` and
   * `radar.cleared`), `finishRadar` stamps the run on the project. B52:
   * `runRadar` does all three, one run per project, and `stopRadar` cancels
   * and waits for them at shutdown.
   */
  planRadar(r: ReadContext, input: RouteParams<'radar.run'>): Promise<RadarPlan>;
  recordRadar(w: WriteContext, plan: RadarPlan): RadarApplied;
  finishRadar(r: ReadContext, plan: RadarPlan, applied: RadarApplied, durationMs: number): void;
  runRadar(input: RouteParams<'radar.run'>, run: RadarRunInput): Promise<RadarRunResult>;
  /** Whether a radar run is in flight for the project. */
  radarRunning(project: string): boolean;
  stopRadar(): Promise<void>;
}

/** Work steps, subagent logs and agent checks (§5.5). */
export interface ChecklistService {
  setPlan(w: WriteContext, input: In<'set_plan'>): Out<'set_plan'>;
  updateStep(w: WriteContext, input: In<'update_step'>): Out<'update_step'>;
  logSubagent(w: WriteContext, input: In<'log_subagent'>): Out<'log_subagent'>;
  setChecks(w: WriteContext, input: In<'set_checks'>): Out<'set_checks'>;
  updateCheck(w: WriteContext, input: In<'update_check'>): Out<'update_check'>;
  ownerAddStep(w: WriteContext, input: { id: string } & RouteBody<'steps.add'>): WorkStep;
  /** The owner's own undone steps only. */
  ownerRemoveStep(w: WriteContext, input: RouteParams<'steps.remove'>): void;
  ownerAddCheck(w: WriteContext, input: { id: string } & RouteBody<'checks.add'>): Check;
  /** The owner's own checks while still todo. */
  ownerRemoveCheck(w: WriteContext, input: RouteParams<'checks.remove'>): void;
  /** `get_step` (decision 33; MCP_SPEC §5.12): one step in full, with its history. */
  getStep(r: ReadContext, input: In<'get_step'>): Out<'get_step'>;
  /**
   * The step dialog (decision 33; B34): `get_step`'s step and history, plus the
   * project's Jira site (the origin its latest Jira import recorded; null otherwise).
   */
  ownerGetStep(r: ReadContext, input: RouteParams<'steps.get'>): StepResponse;
  /** The step dialog's *Edit details*, checked against `details_version` (decision 33). */
  ownerSetStepDetails(
    w: WriteContext,
    input: RouteParams<'steps.details'> & RouteBody<'steps.details'>,
  ): WorkStep;
}

/** Human review items (§5.5): author edits, locked while `ready`, owner-added items are owner-only. */
export interface HumanReviewService {
  declare(w: WriteContext, input: In<'declare_human_review'>): HumanReviewItem[];
  update(w: WriteContext, input: In<'update_human_review'>): HumanReviewItem[];
  ownerAdd(w: WriteContext, input: { id: string } & RouteBody<'humanReview.add'>): HumanReviewItem;
  ownerUpdate(
    w: WriteContext,
    input: RouteParams<'humanReview.update'> & RouteBody<'humanReview.update'>,
  ): HumanReviewItem;
  ownerRemove(
    w: WriteContext,
    input: RouteParams<'humanReview.remove'> & RouteBody<'humanReview.remove'>,
  ): void;
  /**
   * DKT-60 FR-107: the owner's *Approve* (remove the item as the owner and add
   * the check as a pending agent check, one undoable write) or *Keep as review*
   * on a pending move. A stub until DKT-66.
   */
  decideMove(
    w: WriteContext,
    input: RouteParams<'reviewMoves.decide'> & RouteBody<'reviewMoves.decide'>,
  ): OwnerOut<ReviewMoveDecideResponse>;
  /** DKT-60 FR-107: *Approve all*: every listed pending move in the project, one write. A stub until DKT-66. */
  approveAllMoves(
    w: WriteContext,
    input: RouteParams<'reviewMoves.approveAll'> & RouteBody<'reviewMoves.approveAll'>,
  ): OwnerOut<ReviewMovesApproveAllResponse>;
}

/** Packets (§5.6): submit, rounds, staleness, deferred reviews, the packet screen. */
export interface PacketsService {
  submit(w: WriteContext, input: In<'submit_packet'>): Out<'submit_packet'>;
  getReview(r: ReadContext, input: In<'get_review'>): Out<'get_review'>;
  deferredReviews(r: ReadContext, input: In<'deferred_reviews'>): Out<'deferred_reviews'>;
  /** `GET /api/review/:id`. */
  screen(r: ReadContext, input: { id: string; round?: number }): ReviewResponse;
  /** *Ask for a fresh packet*: withdraw, `ready` → `declared`, item → progress, owner note. */
  refresh(w: WriteContext, input: { id: string } & RouteBody<'review.refresh'>): ItemSummary;
  /**
   * DKT-657: the agent withdraws a review the owner is discussing, with a reason the
   * owner sees (`withdraw_decision packet_id`): `ready` → `declared`, item → progress.
   */
  withdraw(w: WriteContext, input: { packet_id: string; reason: string }): ItemSummary;
  /** A reported commit makes open packets stale (called by `evidence.reportCommit`). */
  markStale(
    w: WriteContext,
    input: { item_id: string; sha: string },
  ): Out<'report_commit'>['stale_packets'];
}

/** The owner's packet decision (§5.6), always one atomic call, and deferred follow-ups. */
export interface ReviewDecisionsService {
  decide(
    w: WriteContext,
    input: { id: string } & RouteBody<'review.decide'>,
    allowFailedChecks?: boolean,
  ): OwnerOut<DecideResponse>;
  failedCheckWaivers(
    w: WriteContext,
    input: { id: string } & RouteBody<'review.failedCheckWaivers'>,
  ): ItemSummary;
  /** *Create test ticket* for a deferred item. */
  createFollowUp(
    w: WriteContext,
    input: { hr_item_id: string } & RouteBody<'deferred.followUp'>,
  ): ItemSummary & { moved_live_copy?: { from_item_id: string; to_item_id: string } };
}

/** Notes, artifacts and commits (§5.6 staleness, A08). */
export interface EvidenceService {
  addNote(w: WriteContext, input: In<'add_note'>): EventRow;
  linkArtifact(w: WriteContext, input: In<'link_artifact'>): Artifact;
  /** A repeated SHA is a no-op; marks packets stale. */
  reportCommit(w: WriteContext, input: In<'report_commit'>): Out<'report_commit'>;
}

/** Search, filters and the change feed (§5.11, §13). */
export interface SearchService {
  whoami(r: ReadContext, input: { client: string; session_id: string }): Out<'whoami'>;
  listProjects(r: ReadContext): Out<'list_projects'>;
  searchItems(r: ReadContext, input: In<'search_items'>): Out<'search_items'>;
  getChanges(r: ReadContext, input: In<'get_changes'>): Out<'get_changes'>;
  waitForCondition(
    runtime: Runtime,
    input: ConditionalInput,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ConditionalResult>;
  /** The command palette. */
  palette(r: ReadContext, input: RouteQuery<'search.get'>): SearchResponse;
}

/** The owner's read models (UI_SPEC §6). */
export interface ViewsService {
  bootstrap(r: ReadContext): BootstrapResponse;
  /** Problems needed by hosted producer wakes, without building Needs You cards. */
  producerProblems(
    r: ReadContext,
    project: string,
    hostedEpicIds: readonly string[],
  ): { problems: Problem[]; nextDeadlineAt: number | null };
  needsYou(
    r: ReadContext,
    input: RouteQuery<'needsYou.get'>,
    options?: { workflowStates?: boolean },
  ): NeedsYouResponse;
  /** DKT-301 (BUILD_SPEC §5.65): the bounded ranked and candidate roadmap pages and `next_to_start` (roadmap-read.ts). */
  roadmap(r: ReadContext, input: RouteQuery<'roadmap.get'>): RoadmapRead;
  /** Focused use of Needs You's owner-action router for a run item and its epic. */
  ownerActionsForItems(
    r: ReadContext,
    itemIds: readonly string[],
  ): NonNullable<NeedsYouResponse['owner_actions']>;
  /** Decision 43: the Overview metrics for a project or All projects, over a time window. */
  overview(r: ReadContext, input: RouteQuery<'overview.get'>): OverviewResponse;
  /** Decision 43: the tickets behind an Overview number that no Work filter can show. */
  overviewItems(r: ReadContext, input: RouteQuery<'overview.items'>): OverviewItemsResponse;
  /** Decision 48: one day's brief. Read-only. */
  brief(r: ReadContext, input: RouteQuery<'brief.get'>): BriefResponse;
  /** Board, list and map. For `layout=timeline` the `timeline` section comes from `forecast.timeline`. */
  work(r: ReadContext, input: RouteQuery<'work.get'>): WorkResponse;
  itemDetail(r: ReadContext, input: RouteParams<'items.get'>): ItemDetailResponse;
  noEpic(r: ReadContext, input: RouteParams<'projects.noEpic'>): NoEpicResponse;
  /** Older item history in stable event-sequence order. */
  itemActivity(
    r: ReadContext,
    input: RouteParams<'items.activity'> & RouteQuery<'items.activity'>,
  ): ItemActivityPageResponse;
  /**
   * Decision 37: the open problem with this ID in any project (the owner's,
   * an agent's or one acknowledged), with its project; null when none.
   */
  findProblem(r: ReadContext, id: string): FoundProblem | null;
  /** Decision 37: an item's open problems (`get_context.problems`, the banner). */
  itemProblems(r: ReadContext, id: string): Problem[];
  agents(r: ReadContext, input: RouteQuery<'agents.list'>): AgentsResponse;
  /** Exact owner read; historical ended runs are not bounded by the Agents view. */
  runCustody(r: ReadContext, input: RouteParams<'runs.custody'>): RunCustodyResponse;
  labelPage(r: ReadContext, input: RouteParams<'labels.get'>): LabelPageResponse;
  settings(r: ReadContext): SettingsResponse;
}

/** Links, blocked state and cycles (§5.2). */
export interface LinksService {
  /** Creates, or updates `satisfied_when` on an existing link; a cycle is `validation` with the path. */
  link(w: WriteContext, input: In<'link_items'>): Out<'link_items'>;
  unlink(w: WriteContext, input: In<'unlink_items'>): { removed: true; unblocked: string[] };
  /** Blocked state per item, from each link's effective `satisfied_when`. */
  blockState(r: ReadContext, input: { ids: string[] }): Record<string, BlockState>;
}

/** The dependency subgraph and strongly connected components (§5.2, A11). */
export interface SubgraphService {
  dependencySubgraph(r: ReadContext, input: In<'dependency_subgraph'>): Out<'dependency_subgraph'>;
  /** Cycles (SCCs larger than one node), computed on read. */
  cycles(r: ReadContext, input: { project?: string }): string[][];
  /** Decision 48: the longest chain of open blockers to a goal, and the ticket to move next. */
  criticalPath(r: ReadContext, input: { id: string }): CriticalPathResponse;
  /** Decision 54: which open epic a new agent can take without parking on other work. */
  pickEpic(r: ReadContext, input: { key: string }): PickEpicResponse;
}

/** Decision records (§5.14): authority from the actor; owner records are authoritative. */
export interface DecisionsService {
  /** Owner REST projection only; MCP decision records retain their existing shape. */
  ownerRead(r: ReadContext, records: DecisionRecord[]): OwnerDecisionRead[];
  listGrants(r: ReadContext, itemId: string): OwnerGrant[];
  grantHistory(r: ReadContext, itemId: string, cursor?: string): ReturnType<typeof grantHistory>;
  confirmGrant(w: WriteContext, input: ConfirmGrantInput): OwnerGrant;
  preapproveOwnerStep(
    w: WriteContext,
    input: Parameters<typeof preapproveOwnerStep>[1],
  ): OwnerGrant;
  withdrawGrant(w: WriteContext, id: string, expectedVersion: number): OwnerGrant;
  reserveGrant(
    w: WriteContext,
    input: Parameters<typeof reserveGrant>[1],
  ): ReturnType<typeof reserveGrant>;
  reconcileGrant(
    w: WriteContext,
    input: Parameters<typeof reconcileGrant>[1],
  ): ReturnType<typeof reconcileGrant>;
  recordDelegatedChoice(
    w: WriteContext,
    input: Parameters<typeof recordDelegatedChoice>[1],
  ): ReturnType<typeof recordDelegatedChoice>;
  /**
   * `pausesProject` is set only by the owner's Pause project (decision 53); `questionId` only
   * by the owner's answer it records (DKT-570, `questions/records.ts`).
   */
  publish(
    w: WriteContext,
    input: Omit<In<'publish_decision'>, 'run_id'>,
    opts?: { pausesProject?: boolean; questionId?: string },
  ): DecisionRecord;
  list(r: ReadContext, input: Omit<In<'list_decisions'>, 'run_id'>): Out<'list_decisions'>;
  setBuild(w: WriteContext, input: Omit<In<'set_decision_build'>, 'run_id'>): DecisionRecord;
  withdraw(
    w: WriteContext,
    input: { decision_id: string; reason: string; expected_version?: number },
  ): DecisionRecord;
  /** Owner only: `authority=owner`, `confirmed_at`. */
  confirm(
    w: WriteContext,
    input: { decision_id: string; expected_version?: number },
  ): DecisionRecord;
  /**
   * Owner only (decision 38): keep agents' project-wide records as agent
   * decisions, and take them off Needs you (`acknowledged_at`). One event each.
   */
  acknowledge(w: WriteContext, input: { decision_ids: readonly string[] }): DecisionRecord[];
}

/** The context bundle (§5.15). Read-only: never marks anything delivered. */
export interface ContextService {
  /** `give: false` reads it again without giving the answers it shows (DKT-571). */
  getContext(r: ReadContext, input: In<'get_context'>, opts?: { give?: boolean }): ContextBundle;
}

/** Questions and owner notes (§5.7). */
export interface LiveQuestionSession {
  session_id: string;
  client: string;
  started_at: string;
  last_seen_at?: string;
  stream_open: boolean;
}

export interface MessagesService {
  listQuestionSuccessors(
    r: ReadContext,
    questionId: string,
    sessions: readonly LiveQuestionSession[],
  ): RouteResult<'questionSuccessors.list'>;
  resolveQuestionSuccessor(
    r: ReadContext,
    questionId: string,
    handle: string,
    sessions: readonly LiveQuestionSession[],
  ): { session_id: string; client: string };
  /** Owner-reviewed replacement for a lost no-claim question's exact MCP session. */
  reviewQuestionSuccessor(
    w: WriteContext,
    input: {
      question_id: string;
      session_id: string;
      client: string;
      isSessionActive: (id: string) => boolean;
    },
  ): { question_id: string; successor_client: string; reviewed_at: string };
  askOwner(w: WriteContext, input: In<'ask_owner'>): Out<'ask_owner'>;
  answer(w: WriteContext, input: { id: string } & RouteBody<'items.answer'>): Question;
  /** Withdraw an unanswered question or settle an answered, unread no-lead question. */
  withdraw(
    w: WriteContext,
    input: { question_id: string; reason: string; coordinator?: string | undefined },
  ): { id: string; text: string; withdrawn_at: string };
  addOwnerNote(
    w: WriteContext,
    input: { id: string } & RouteBody<'items.addNote'>,
  ): { id: string; text: string; at: string };
  /** Not an event: sets `read_by_agent_at`, and puts a `needs_input` run back to `open`. */
  markDelivered(r: ReceiptContext, receipt: DeliveryReceipt): void;
  /** Coordinator notification receipt; the answer itself remains unread. */
  acknowledgeRelay(
    w: WriteContext,
    input: { question_id: string; coordinator: string; dispatch_id: string },
  ): { question_id: string; coordinator: string; acknowledged_at: string };
  /** Relay sender's idempotent, privacy-safe record before an Orca send. */
  recordRelayAttempt(
    w: WriteContext,
    input: { relay_id: string; attempt_key: string; dispatch_id: string },
  ): { relay_id: string; attempt_count: number; state: 'pending' | 'acknowledged' | 'withdrawn' };
  /** Host's audited feed boundary; never reads an answer or signals a run. */
  recordRelayDiscard(
    w: WriteContext,
    input: {
      audit_id: string;
      through_cursor: string;
      anchor_at: string | null;
      relay_id?: string | undefined;
      dispatch_id?: string | undefined;
    },
  ): {
    audit_id: string;
    through_cursor: string;
    anchor_at: string | null;
    discarded_count: number;
    detached_count: number;
  };
}

/**
 * Several questions, answered one at a time (DKT-306): what the owner's window
 * reads and saves. Every save replies with the new set. The rules are in
 * `questions/`; agents keep using `MessagesService`.
 */
export interface QuestionsService {
  /** How many answers the calling agent may have now and hasn't been given (DKT-649). */
  ready(
    r: ReadContext,
    input: { item_id: string; coordinator_dispatch_id?: string | undefined },
  ): number;
  /**
   * DKT-608: the notices for discussions the calling run may read and wasn't
   * told of yet, each marked told. A mutating call adds them to its warnings.
   */
  tellDiscussions(r: ReadContext): string[];
  set(r: ReadContext, input: { item_id: string; open?: string | undefined }): QuestionSet;
  /** The first answer, a changed one, or one narrowed to this epic. */
  answer(w: WriteContext, input: { question_id: string } & SaveAnswerInput): QuestionSet;
  undo(w: WriteContext, input: { question_id: string; expected_version: number }): QuestionSet;
  /** `item_id`: the epic, or a ticket without one. */
  sendNow(w: WriteContext, input: { item_id: string }): QuestionSet;
  /**
   * *Take the recommendation* (DKT-652): answers exactly the named plain
   * questions of `item_id`'s set with their recommended choice, or refuses
   * them all and writes nothing.
   */
  recommend(w: WriteContext, input: { item_id: string } & RecommendInput): QuestionSet;
  /**
   * DKT-650, Docket's own clock: whether answers are due to go by themselves
   * (a read), and sending them, as the owner. Returns how many items were told.
   */
  anythingDue(r: ReadContext): boolean;
  sendDue(w: WriteContext): number;
  putOff(
    w: WriteContext,
    input: { question_id: string; expected_version: number; ticket_id: string },
  ): QuestionSet;
  discuss(w: WriteContext, input: RouteBody<'questions.discuss'>): QuestionSet;
}

/** Documents (§5.10): immutable versions, sha256, limits, preview formats. */
export interface DocumentsService {
  /** `put_document` (≤ 25 MB inline). */
  put(w: WriteContext, input: In<'put_document'>): Out<'put_document'>;
  /** `/agent-upload`, step 1: stream the bytes to disk (≤ 500 MB), before any transaction. */
  stage(
    r: ReadContext,
    file: UploadFile,
    limit?: { maxBytes: number; tooLargeMessage?: (name: string, size: number) => string },
  ): Promise<StagedFile>;
  /** `/agent-upload`, step 2: record the version for staged bytes. */
  commitUpload(
    w: WriteContext,
    input: { fields: UploadFields; staged: StagedFile },
  ): Out<'put_document'>;
  content(r: ReadContext, input: { version_id: string }): DocumentContent;
  metadata(r: ReadContext, input: { version_id: string }): DocumentMetadata;
}

/** Archive (§5.8) and cancel (§5.1; owner decision 23). */
export interface ArchiveService {
  archive(w: WriteContext, input: { id: string }): ItemSummary;
  unarchive(w: WriteContext, input: { id: string }): ItemSummary;
  archiveMany(w: WriteContext, input: { ids: string[] }): string[];
  /** Owner cancel (reason optional, undoable); agents cancel through `set_status`. */
  cancel(
    w: WriteContext,
    input: { id: string; expected_version: number; reason?: string },
  ): ItemSummary;
  /** Decision 62: move an idle ticket to Ready, Planning or Inbox, cancel it, or clear its branches. */
  settleIdle(w: WriteContext, input: { id: string } & RouteBody<'items.settleIdle'>): ItemSummary;
  /**
   * DKT-60 FR-306: the owner acknowledges a ticket added mid-flight and
   * readied by its creator (event `item.self_ready_acknowledged`, undoable).
   * A stub until DKT-88.
   */
  acknowledgeSelfReady(
    w: WriteContext,
    input: { id: string } & RouteBody<'items.acknowledgeSelfReady'>,
  ): ItemSummary;
}

/** Projects: the blocker rule (§5.2) and delete together (§5.12). */
export interface ProjectsService {
  setDefaultSatisfiedWhen(
    w: WriteContext,
    input: { key: string } & RouteBody<'projects.patch'>,
  ): { project: Project; reblocked: string[]; unblocked: string[] };
  /** One transaction plus a tombstone; the docs directory goes after commit. */
  delete(
    w: WriteContext,
    input: { key: string; confirm_key: string },
  ): { deleted: true; key: string };
  /** After commit, and at startup from tombstones: remove `/data/docs/<KEY>`. */
  removeDeletedDocs(r: ReadContext): Promise<string[]>;
  /**
   * *New project* (Settings; decision 31): the key and tombstone rules of the
   * Jira import (US9), event `project.created`. Owner only; not undoable.
   */
  create(w: WriteContext, input: RouteBody<'projects.create'>): Project;
  /** Decision 53: owner only. Publishes the pause decision; undoable. */
  pause(w: WriteContext, input: { key: string } & RouteBody<'projects.pause'>): Project;
  /** Decision 53: owner only. Withdraws the pause decision; undoable. */
  resume(w: WriteContext, input: { key: string } & RouteBody<'projects.resume'>): Project;
}

/**
 * Backups (§5.13). `docket restore` runs offline with the server stopped,
 * so it has no service method: it lives in the CLI and `jobs/backup.ts`.
 */
export interface BackupService {
  status(r: ReadContext): BackupLocationStatus[];
  /** Decision 41: whether the nightly backup failed or is overdue; null when it's fine. */
  trouble(r: ReadContext): BackupTrouble | null;
  runNow(r: ReadContext): Promise<BackupResult>;
}

/** Dates, burn-down and forecast (§5.9). Forecasts never overwrite planned dates. */
export interface ForecastService {
  timeline(r: ReadContext, input: RouteQuery<'work.get'>, work?: WorkResponse): Timeline;
  burndown(r: ReadContext, input: RouteQuery<'burndown.get'>): BurndownResponse;
  forecast(r: ReadContext, input: { project: string }): Forecast;
}

/** Jira import (§9): the dry run is in memory; the token never leaves memory. */
export interface JiraImportService {
  dryRun(r: ReadContext, input: RouteBody<'jira.dryRun'>): JiraImport;
  get(r: ReadContext, input: { import_id: string }): JiraImport;
  /** One transaction; attachment bytes download after the commit. */
  commit(w: WriteContext, input: { import_id: string }): JiraImport;
  cancel(r: ReadContext, input: { import_id: string }): void;
}

/** The diagnostic call log (decision T21): metadata only. */
export interface DiagnosticsService {
  /** JSONL lines, oldest first, for the last `days` days. */
  calls(r: ReadContext, input: RouteQuery<'diagnostics.calls'>): Iterable<string>;
}

/** Owner undo (§5.11; implemented in B2). */
/**
 * DKT-303: the owner's roadmap gestures (roadmap-write.ts; BUILD_SPEC §5.65).
 * Owner browser only; each rechecks actor, revision and the active set in the write.
 */
export interface RoadmapService {
  reorder(w: WriteContext, input: RoadmapReorderInput): RoadmapMutation;
  promote(w: WriteContext, input: RoadmapPromoteInput): RoadmapMutation;
}

export interface UndoService {
  undo(w: WriteContext, input: { mutation_id: string }): { undone: string };
}

/**
 * Updating Docket from its UI (DKT-100; BUILD_SPEC §5.50; updater.ts). Docket
 * records the owner's request and the host updater's reports; it never acts on
 * the host.
 */
export interface UpdaterService {
  /** Settings → Updates and the Update notice. */
  status(r: ReadContext): UpdaterStatusResponse;
  /** The host updater's poll: the pending request (not expired) and the census. */
  next(r: ReadContext): UpdaterNextResponse;
  /** The owner's browser only (`forbidden` otherwise); `conflict` while one waits or runs. */
  request(w: WriteContext, input: UpdateRequestBody): { request: UpdateRequest };
  /** Withdraws a request the updater hasn't started (or clears an expired one). */
  cancel(w: WriteContext): { canceled: string };
  /** Dismisses a finished attempt that didn't update (bookkeeping, no event). */
  acknowledge(r: ReceiptContext): { attempt: UpdateAttempt };
  /** Presence, releases, stages and the outcome; idempotent by `attempt_id` and `seq`. */
  report(write: WritePath, body: UpdaterReportBody): UpdaterReportResponse;
}

/**
 * Planning on the epic (DKT-153; BUILD_SPEC §5.52; epic-planning.ts). The
 * owner's request for a producer to plan an epic, and its withdrawal; the
 * owner's browser only. Docket starts no agent.
 */
export interface EpicPlanningService {
  /** Inbox or Planning, no lead, none waiting; Inbox moves to Planning. Undoable. */
  request(
    w: WriteContext,
    input: { id: string; expected_version: number; note?: string | undefined },
  ): ItemSummary;
  /** A request nobody has picked up. Undoable. */
  withdraw(w: WriteContext, input: { id: string; expected_version: number }): ItemSummary;
}

/** Every service. Adapters reach the domain only through this. */
export interface Services {
  advisorMemory: ReturnType<typeof createAdvisorMemoryService>;
  chatAttachments: ReturnType<typeof createChatAttachmentsService>;
  chats: typeof chatsService;
  chatTurns: typeof chatTurnsService;
  workerMachines: typeof workerMachinesService & {
    workers(r: ReadContext, project?: string): RouteResult<'workers.list'>;
    /** DKT-738: the owner's Start. */
    start(w: WriteContext, itemId: string, overCap?: boolean): ReturnType<typeof ownerStart>;
    /** DKT-701: the owner's "This box is gone". */
    boxGone(w: WriteContext, dispatchId: string): ReturnType<typeof ownerBoxGone>;
  };
  dispatches: typeof dispatchesService;
  known: ReturnType<typeof createKnownService>;
  items: ItemsService;
  runs: RunsService;
  taskBudget: ReturnType<typeof createTaskBudgetStopService>;
  checklist: ChecklistService;
  humanReview: HumanReviewService;
  packets: PacketsService;
  reviewDecisions: ReviewDecisionsService;
  evidence: EvidenceService;
  search: SearchService;
  /** Decision 40: `get_digest`, the coordinator's compact snapshot (digest.ts). */
  digest: DigestService;
  views: ViewsService;
  links: LinksService;
  subgraph: SubgraphService;
  decisions: DecisionsService;
  context: ContextService;
  messages: MessagesService;
  /** DKT-306: the owner's window for several questions (questions/service.ts). */
  questions: QuestionsService;
  documents: DocumentsService;
  archive: ArchiveService;
  projects: ProjectsService;
  backup: BackupService;
  forecast: ForecastService;
  jiraImport: JiraImportService;
  diagnostics: DiagnosticsService;
  recovery: RecoveryService;
  agentFiles: AgentFilesService;
  installs: InstallsService;
  agentProposals: AgentProposalsService;
  drift: DriftService;
  onboarding: OnboardingService;
  sharedChanges: SharedChangesService;
  /** Decision 37: acknowledging problems and proposed resolutions (problems.ts). */
  problems: ProblemsService;
  /** Decision 49: the host collector's ingest and the GitHub connection (sync.ts). */
  sync: SyncService;
  /** DKT-174: durable intent, receipt and lease record. */
  resourceRegister: ResourceRegisterService;
  /** DKT-100: the owner's update request and the host updater's reports (updater.ts). */
  updater: UpdaterService;
  /** DKT-153: the owner's planning request on an epic (epic-planning.ts). */
  epicPlanning: EpicPlanningService;
  /** Decision 48 (B63): token use from the local agent logs (usage.ts). */
  usage: UsageService;
  notices: {
    list: typeof listNotices;
    read: typeof readNotice;
    answer: typeof answer;
    schedule: typeof scheduleNotices;
  };
  delivery: ReturnType<typeof createDeliveryService>;
  estimateTrends: ReturnType<typeof createEstimateTrendsService>;
  /** DKT-303: owner reorder and promote on the global roadmap (roadmap-write.ts). */
  roadmap: RoadmapService;
  undo: UndoService;
}

/** What services may use besides their context. `services()` reaches the others (late-bound). */
export interface ServiceDeps {
  config: Config;
  secrets: SecretStore;
  callLog: CallLog;
  clock: () => Date;
  log: (line: string) => void;
  services: () => Services;
  liveSession?: (id: string) => LiveQuestionSession | undefined;
}
