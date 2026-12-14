/**
 * One entry per epic for Needs you, the headers and the counts (DKT-306): what
 * is needed now (each counts), what can wait and what is being discussed
 * (listed, not counted). DKT-659 fills it; with the switch off it says what is
 * shown today.
 */
import type { QuestionGroup } from '@docket/shared';
import { notImplemented, type ReadContext, type ServiceDeps } from '../contracts.js';

/** `project`: one project, or null for all of them. */
export function questionEntries(
  _r: ReadContext,
  _deps: ServiceDeps,
  _project: string | null,
): QuestionGroup[] {
  return notImplemented('questions.questionEntries')();
}
