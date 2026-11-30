/**
 * Startup housekeeping (BUILD_SPEC §5.10, §5.12, §5.48), run by `index.ts`
 * before the server listens:
 * - uploads left in `docs/.staging` by the restart are removed (no upload
 *   survives one);
 * - the documents folder of every deleted project (tombstone) is removed,
 *   retrying any removal that failed after its delete committed;
 * - each project whose saved Workflow notes have no Switches block gets one
 *   proposal adding it, once per project (DKT-60 FR-102).
 */
import { readContext } from '../domain/contracts.js';
import { proposeSwitchesBlocks } from '../domain/switches-proposal.js';
import { DOCKET_ACTOR } from '../domain/release-migration.js';
import { SYSTEM_ACTOR } from '../domain/write.js';
import type { Runtime } from '../runtime.js';
import { clearStaging } from './backup.js';

export async function startupHousekeeping(
  runtime: Pick<Runtime, 'config' | 'db' | 'services' | 'clock' | 'write'>,
): Promise<{ staged: number; removed: string[]; switches: string[] }> {
  const staged = clearStaging(runtime.config.paths.docs);
  const removed = await runtime.services.projects.removeDeletedDocs(
    readContext(runtime.db, SYSTEM_ACTOR, runtime.clock()),
  );
  const { result: switches } = runtime.write.run(
    { actor: DOCKET_ACTOR, operation: 'switches_proposal', args: {}, idempotencyKey: null },
    (w) => proposeSwitchesBlocks(w),
  );
  return { staged, removed, switches };
}
