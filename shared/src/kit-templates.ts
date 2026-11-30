/**
 * DKT-60 FR-201 (DKT-74): the kit's templates as the owner sees them, and
 * their default version labels. Each template names its own version in its
 * text, so an owner edit that keeps that line keeps the label:
 * - `template:workflow`: the title line "Workflow (Docket default 1.0)" →
 *   "Docket default 1.0" (`notesDefaultVersion`);
 * - `template:constitution`: "Docket starter constitution 1.0.0" (or "Based
 *   on: Docket starter 1.0.0") → "starter 1.0.0";
 * - `template:agents-paragraph`: "Docket project paragraph 1.0" in its
 *   leading comment → "paragraph 1.0";
 * - `template:reconciliation`: "Docket reconciliation ticket 1.0" in its
 *   leading comment → "reconciliation 1.0".
 */
import { notesDefaultVersion, type TemplateKey } from './api/agent-setup.js';

/** The names Agent files shows ("Templates for new projects", UI_SPEC §6.7b), in its order. */
export const TEMPLATE_NAMES: Readonly<Record<TemplateKey, string>> = {
  'template:workflow': 'Workflow notes',
  'template:constitution': 'Constitution',
  'template:agents-paragraph': 'AGENTS.md paragraph',
  'template:reconciliation': 'Reconciliation ticket',
};

const VERSION = '([0-9]+(?:\\.[0-9]+)*(?:-[0-9A-Za-z.]+)?)';
const LABELS: Readonly<Record<Exclude<TemplateKey, 'template:workflow'>, [RegExp, string]>> = {
  'template:constitution': [new RegExp(`Docket starter(?: constitution)? ${VERSION}`), 'starter'],
  'template:agents-paragraph': [new RegExp(`Docket project paragraph ${VERSION}`), 'paragraph'],
  'template:reconciliation': [
    new RegExp(`Docket reconciliation ticket ${VERSION}`),
    'reconciliation',
  ],
};

/** A template's version label from its text ("Docket default 1.0", "starter 1.0.0"), or null. */
export function templateVersionLabel(key: TemplateKey, content: string): string | null {
  if (key === 'template:workflow') return notesDefaultVersion(content);
  const [re, word] = LABELS[key];
  const m = re.exec(content);
  return m ? `${word} ${m[1]}` : null;
}
