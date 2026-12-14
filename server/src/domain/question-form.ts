/**
 * Reading the question contract back from its row (decision 47). Questions
 * asked before it have no form and keep rendering as plain text, and a value
 * that doesn't parse is treated the same way rather than breaking the page.
 */
import {
  questionChoiceSchema,
  questionFormSchema,
  type QuestionChoice,
  type QuestionForm,
} from '@docket/shared';
import { z } from 'zod';

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function parseQuestionForm(raw: string | null | undefined): QuestionForm | null {
  const value = parseJson(raw);
  const parsed = questionFormSchema.safeParse(value);
  if (!parsed.success && value && typeof value === 'object' && 'gap' in value) {
    const legacy = { ...value } as Record<string, unknown>;
    delete legacy.gap;
    const fallback = questionFormSchema.safeParse(legacy);
    return fallback.success ? fallback.data : null;
  }
  return parsed.success ? parsed.data : null;
}

/**
 * The owner's built-in "None of these" (DKT-651), as `answer_choice` stores it.
 * It has no `option`, so it is never one of the agent's options, whatever their
 * names: `parseQuestionChoice` reads it as no choice, and nothing that looks
 * for a picked option finds one.
 */
const noneAnswerSchema = z.strictObject({ none: z.literal(true) });
export type NoneAnswer = z.infer<typeof noneAnswerSchema>;
export const isNoneAnswer = (raw: string | null | undefined): boolean =>
  noneAnswerSchema.safeParse(parseJson(raw)).success;

/** What every reader sees for it. A picked option always starts with "Chose:". */
export const formatNone = (note: string | undefined): string =>
  `None of the offered options was chosen.${note ? ` Note: ${note}` : ''}`;

/** The option the owner picked; null for a free text and for "None of these". */
export function parseQuestionChoice(raw: string | null | undefined): QuestionChoice | null {
  const parsed = questionChoiceSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : null;
}

/** The `choice` field of a question view: left out unless the owner picked an option. */
export function choiceField(raw: string | null | undefined): { choice?: QuestionChoice } {
  const choice = parseQuestionChoice(raw);
  return choice ? { choice } : {};
}
