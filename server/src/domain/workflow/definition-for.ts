import { DOCKET_DEFAULT, type WorkflowDefinition } from '@docket/shared';
import type { Db } from '../../db/client.js';

/** T7 will read project switches here; all projects use the one definition today. */
export function definitionFor(_db: Db, _project: string): WorkflowDefinition {
  return DOCKET_DEFAULT;
}
