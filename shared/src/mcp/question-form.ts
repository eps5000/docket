/**
 * The question contract (owner decision 47; MCP_SPEC §5.7): what `ask_owner`
 * must say so the owner can answer without decoding it.
 *
 * The plain-language guard is narrow and deterministic. It finds Docket and
 * tool internals (object IDs, commit hashes, code paths, links), which belong
 * in `details`. It never judges reading level. Ticket keys such as GF-243 are
 * allowed. Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { QUESTION_REACHES } from '../enums.js';
import { itemId, objectId, text } from './common.js';
import { ID_PREFIXES, QUESTION_FORM } from './limits.js';
import { grantProposalFields } from './grant-proposal.js';

export const proposedQuestionGrantSchema = z.strictObject({
  approve_option: text(QUESTION_FORM.label),
  grant: grantProposalFields,
});

export const questionOptionInput = z.strictObject({
  label: text(QUESTION_FORM.label),
  description: text(QUESTION_FORM.option_text),
  consequences: text(QUESTION_FORM.option_text),
  recommended: z.boolean().optional(),
});

export const exactActionField = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((s) => !s.includes('*'));
/**
 * The stored question boundary uses the same validation as ask_owner. Only a
 * permission question has a gap (`action`). The plain half, which every other
 * question needed before DKT-647, is still accepted as it was, and then ignored.
 */
export const ownerGapSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('action'),
    operation: exactActionField,
    target: exactActionField,
    environment: exactActionField,
    role: exactActionField,
    uncovered_field: z.string().trim().min(1).max(100),
  }),
  z.strictObject({
    kind: z.literal('non_action'),
    category: z.enum(['product_behavior', 'work_scope', 'priority', 'review_feedback']),
    choice: z.string().trim().min(1).max(300),
    boundary: z.string().trim().min(1).max(500),
  }),
]);

export type ActionGap = Extract<z.infer<typeof ownerGapSchema>, { kind: 'action' }>;

/**
 * DKT-648: one outcome to confirm and how far it applies: the epic, or one of its
 * tickets (`ticket`). A wider one (`project`, `all`) is refused unless `question`
 * names the rule question the owner answered; it is then shown apart, as a rule
 * agreed on the way. The service checks all of this.
 */
export const outcomeEntryInput = z.strictObject({
  text: text(QUESTION_FORM.outcome),
  reach: z.enum(QUESTION_REACHES),
  ticket: itemId.optional(),
  question: objectId.optional(),
});
export type OutcomeEntryInput = z.infer<typeof outcomeEntryInput>;

/**
 * An outcome as it is stored and shown; a rule agreed on the way says when it was
 * decided. `changed` is never stored: reads add it, in the owner's words, when the
 * outcome's reach is no longer what it was when asked, and then it can't be confirmed.
 */
export const outcomeEntrySchema = z.object({
  text: z.string(),
  reach: z.enum(QUESTION_REACHES),
  ticket: z.string().optional(),
  question: z.string().optional(),
  decided_at: z.string().optional(),
  changed: z.string().optional(),
});
export type OutcomeEntry = z.infer<typeof outcomeEntrySchema>;

/** The outcomes as a list. The old form, one text, applies to the epic (FR-034). */
export const outcomeList = (outcomes: string | readonly OutcomeEntry[]): OutcomeEntry[] =>
  typeof outcomes === 'string' ? [{ text: outcomes, reach: 'epic' }] : [...outcomes];

/** A rule the owner agreed to in its own question, not one of the outcomes. */
export const isAgreedRule = (entry: Pick<OutcomeEntry, 'reach'>): boolean =>
  entry.reach === 'project' || entry.reach === 'all';

/** How the note of an answer to outcomes that changed since the agent asked begins (DKT-648). */
export const OUTCOMES_CHANGED_LEAD = 'These outcomes changed since the agent asked.';

/**
 * Why outcomes can't be confirmed as they are: the lead, then what changed at each,
 * "Outcome 2: …"; empty when nothing changed. Docket puts it at the start of the
 * owner's note when they request changes.
 */
export function outcomesChangedNote(outcomes: string | readonly OutcomeEntry[]): string {
  if (typeof outcomes === 'string') return '';
  const lines = outcomes.flatMap((entry, i) =>
    entry.changed ? [`Outcome ${i + 1}: ${entry.changed}`] : [],
  );
  return lines.length > 0 ? [OUTCOMES_CHANGED_LEAD, ...lines].join('\n') : '';
}

/** `reason` at the start of the owner's `note`, unless it is there already; their words stay. */
export const withChangeNote = (reason: string, note: string): string =>
  !reason || note.includes(reason) ? note : note ? `${reason}\n\n${note}` : reason;

export const planningFormInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('confirm_outcomes'),
    outcomes: z.union([
      z.string().trim().min(1).max(4000),
      z.array(outcomeEntryInput).min(1).max(QUESTION_FORM.outcomes_max),
    ]),
  }),
  z.strictObject({
    kind: z.literal('approve_planning_set'),
    documents: z
      .array(
        z.strictObject({
          name: z.string().trim().min(1).max(200),
          document_version_id: z.string().regex(/^dv_[A-Za-z0-9]+$/),
        }),
      )
      .min(2)
      .max(50),
  }),
]);
export type PlanningFormInput = z.infer<typeof planningFormInputSchema>;

export const planningQuestionFormSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('confirm_outcomes'),
    outcomes: z.union([z.string(), z.array(outcomeEntrySchema)]),
  }),
  planningFormInputSchema.options[1].extend({
    diff: z.string().max(4000).optional(),
    full_versions: z.array(z.object({ name: z.string(), url: z.string() })).optional(),
  }),
]);
export type PlanningQuestionForm = z.infer<typeof planningQuestionFormSchema>;

/** What the answer dialog shows. Absent on questions asked before decision 47. */
export const questionFormSchema = z.object({
  context: z.string(),
  why_it_matters: z.string(),
  options: z.array(
    z.object({
      label: z.string(),
      description: z.string(),
      consequences: z.string(),
      recommended: z.boolean().optional(),
    }),
  ),
  recommendation_reason: z.string(),
  details: z.string().nullable(),
  /**
   * Decision 58: Docket asked this for a Planning ticket with open known gaps.
   * Picking "Approve with these gaps" approves them and moves it to Ready.
   */
  ready_with_gaps: z.object({ gaps: z.array(z.string()) }).optional(),
  gap: ownerGapSchema.optional(),
  proposed_grant: proposedQuestionGrantSchema.optional(),
  form: planningQuestionFormSchema.optional(),
  scope_decision: z
    .object({
      ticket_id: z.string(),
      reasons: z.array(z.enum(['letter', 'spirit', 'clarity', 'pain', 'liberties'])),
    })
    .optional(),
});
export type QuestionForm = z.infer<typeof questionFormSchema>;

/** The option the owner picked, as `get_item` delivers it. Null for a free-text answer. */
export const questionChoiceSchema = z.object({
  option: z.string(),
  recommended: z.boolean(),
  note: z.string().nullable(),
});
export type QuestionChoice = z.infer<typeof questionChoiceSchema>;

/** The readable form of a choice: what a text-only client sees as the answer. */
export function formatChoice(choice: QuestionChoice): string {
  const picked = `Chose: ${choice.option}${choice.recommended ? ' (the recommended option)' : ''}`;
  return choice.note ? `${picked}. Note: ${choice.note}` : picked;
}

const ID_WORDS = [
  ...Object.values(ID_PREFIXES).map((p) => p.slice(0, -1)),
  // Owner notes, and the coordinator's dispatch and task IDs.
  'note',
  'ctx',
  'task',
];
const INTERNAL_ID = new RegExp(`\\b(?:${ID_WORDS.join('|')})_[A-Za-z0-9]+`);
/** 7 to 40 hex characters with at least one digit and one letter, so "defaced" and 1234567 pass. */
const COMMIT_HASH = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\b/i;
const CODE_FOLDERS = new Set(['src', 'node_modules', '.github', '.claude', '__tests__', 'dist']);

/** A file path or link, but not "and/or", "24/7", "11/23/2026" or "React/Node.js". */
function isCodePath(word: string): boolean {
  const t = word.replace(/^[("'`“‘[{<]+/, '').replace(/[)"'`”’\]}>.,;:!?]+$/, '');
  if (!/[\\/]/.test(t)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return true;
  if (/^[A-Za-z]:[\\/]/.test(t)) return true;
  if (/^(?:\.{1,2}|~)[\\/]/.test(t)) return true;
  if (/^[\\/][\w.-]+[\\/]/.test(t)) return true;
  const parts = t.split(/[\\/]/).filter(Boolean);
  if (parts.length < 2) return false;
  if (parts.some((p) => CODE_FOLDERS.has(p))) return true;
  return /^[a-z0-9_.-]+$/.test(parts[0]!) && /\.[a-z][a-z0-9]{1,5}$/i.test(parts.at(-1)!);
}

/** The first Docket or tool internal in `value`, or null when it reads as plain language. */
export function findInternalRef(value: string): string | null {
  const id = INTERNAL_ID.exec(value) ?? COMMIT_HASH.exec(value);
  if (id) return id[0];
  return value.split(/\s+/).find(isCodePath) ?? null;
}

/** The new shape, taught by the error an old single-text call gets. */
export const ASK_OWNER_SHAPE =
  'ask_owner now takes a question the owner can read without knowing this work: { id, question (one plain sentence ending in "?"), context, why_it_matters, options: 2 to 4 of { label, description, consequences, recommended: true on exactly one }, recommendation_reason, reach (how far the answer applies: ticket, epic, project or all; project and all also need rule: { text }), details? (IDs, hashes, paths and links go here) }.';

const NEW_FIELDS = ['context', 'why_it_matters', 'options', 'recommendation_reason'];

/** True when a required field of the contract is missing: the call uses the old shape. */
export function isOldAskOwnerCall(issues: readonly z.core.$ZodIssue[]): boolean {
  return issues.some(
    (i) =>
      i.code === 'invalid_type' &&
      i.input === undefined &&
      i.path.length === 1 &&
      NEW_FIELDS.includes(String(i.path[0])),
  );
}

interface FormInput {
  question: string;
  context: string;
  why_it_matters: string;
  options: { label: string; description: string; consequences: string; recommended?: boolean }[];
  recommendation_reason: string;
  rule?: { text: string } | undefined;
}

/** Short forms whose full stop ends no sentence. */
const SHORT_FORM =
  /(?<![\p{L}\p{N}])(e\.g|i\.e|a\.m|p\.m|etc|vs|cf|approx|max|min|avg|no|incl|excl|st|dr|mr|mrs|ms|prof)\./giu;

/**
 * A sentence ends and another one starts, also with a small letter. After a closing quote or
 * bracket, or after dots, a small letter goes on with the same sentence.
 */
const SECOND_SENTENCE = /[.!?]["'”’)]*\s+\p{Lu}|(?<!\.)[.!?]\s+\p{L}/u;

/** A help for the agent, not a guarantee: the owner reads the rule itself. */
const isOneSentence = (text: string) =>
  !/[\r\n]/.test(text) && !SECOND_SENTENCE.test(text.replace(SHORT_FORM, '$1'));

/** The rules a schema can't state: one sentence, one recommendation, no internals. */
export function checkQuestionForm(value: FormInput, ctx: z.core.$RefinementCtx<FormInput>): void {
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: 'custom', path, message });
  const plain = (path: (string | number)[], field: string) => {
    const found = findInternalRef(field);
    if (found) {
      issue(
        path,
        `contains "${found}". Say it in everyday words and move IDs, hashes, paths and links to details`,
      );
    }
  };

  if (!value.question.endsWith('?')) issue(['question'], 'must end with "?"');
  if (/[\r\n]/.test(value.question)) issue(['question'], 'must be one line');
  if (value.question.indexOf('?') < value.question.length - 1) {
    issue(['question'], 'must be one sentence with one "?". Put the background in context');
  }
  plain(['question'], value.question);
  plain(['context'], value.context);
  plain(['why_it_matters'], value.why_it_matters);
  plain(['recommendation_reason'], value.recommendation_reason);
  if (value.rule) {
    const rule = value.rule.text;
    if (!isOneSentence(rule))
      issue(['rule', 'text'], 'must be one sentence: the rule itself. Put the rest in context');
    plain(['rule', 'text'], rule);
  }

  const recommended = value.options.filter((o) => o.recommended === true).length;
  if (recommended !== 1) {
    issue(['options'], `must mark exactly one option recommended: true (found ${recommended})`);
  }
  const seen = new Set<string>();
  value.options.forEach((o, i) => {
    const key = o.label.toLowerCase();
    if (seen.has(key)) issue(['options', i, 'label'], `repeats "${o.label}". Labels must differ`);
    seen.add(key);
    plain(['options', i, 'label'], o.label);
    plain(['options', i, 'description'], o.description);
    plain(['options', i, 'consequences'], o.consequences);
  });
}
