/**
 * Startup housekeeping (BUILD_SPEC §5.10, §5.12, §5.48), run by `index.ts`
 * before the server listens:
 * - uploads left in `docs/.staging` by the restart are removed (no upload
 *   survives one);
 * - the documents folder of every deleted project (tombstone) is removed,
 *   retrying any removal that failed after its delete committed;
 * - each project whose saved Workflow notes have no Switches block gets one
 *   proposal adding it, once per project (DKT-60 FR-102);
 * - each project whose notes are non-empty and not based on a Docket default
 *   gets its reconciliation ticket in Planning, once per project (DKT-60
 *   FR-205, FR-210);
 * - active children of already ended lead runs are interrupted once, with
 *   their parent named in the event (DKT-408).
 */
import { readContext } from '../domain/contracts.js';
import { repairOrphanedChildren } from '../domain/run-children.js';
import { reconcileExistingProjects } from '../domain/reconciliation.js';
import { proposeSwitchesBlocks } from '../domain/switches-proposal.js';
import { DOCKET_ACTOR } from '../domain/release-migration.js';
import { SYSTEM_ACTOR } from '../domain/write.js';
import { withdrawClosedQuestions } from '../domain/closed-questions.js';
import type { Runtime } from '../runtime.js';
import { clearStaging } from './backup.js';

export async function startupHousekeeping(
  runtime: Pick<Runtime, 'config' | 'db' | 'services' | 'clock' | 'write'>,
): Promise<{
  staged: number;
  removed: string[];
  switches: string[];
  reconciliations: string[];
  orphanChildren: string[];
  closedQuestions: string[];
}> {
  const staged = clearStaging(runtime.config.paths.docs);
  const removed = await runtime.services.projects.removeDeletedDocs(
    readContext(runtime.db, SYSTEM_ACTOR, runtime.clock()),
  );
  const { result: switches } = runtime.write.run(
    { actor: DOCKET_ACTOR, operation: 'switches_proposal', args: {}, idempotencyKey: null },
    (w) => proposeSwitchesBlocks(w),
  );
  const { result: reconciliations } = runtime.write.run(
    { actor: DOCKET_ACTOR, operation: 'reconciliation_upgrade', args: {}, idempotencyKey: null },
    (w) => reconcileExistingProjects(w, runtime.services),
  );
  const { result: orphanChildren } = runtime.write.run(
    { actor: DOCKET_ACTOR, operation: 'orphan_child_repair', args: {}, idempotencyKey: null },
    (w) => repairOrphanedChildren(w),
  );
  const closedQuestions: string[] = [];
  for (;;) {
    const { result: withdrawn } = runtime.write.run(
      { actor: DOCKET_ACTOR, operation: 'closed_question_cleanup', args: {}, idempotencyKey: null },
      (w) => withdrawClosedQuestions(w, runtime.config),
    );
    closedQuestions.push(...withdrawn);
    if (withdrawn.length < 100) break;
  }
  return { staged, removed, switches, reconciliations, orphanChildren, closedQuestions };
}
