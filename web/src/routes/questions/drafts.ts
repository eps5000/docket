/**
 * What the owner picked and typed for a question and didn't send yet (DKT-667).
 * It stays in this tab's session storage until the answer is saved or the
 * question closes, so closing the window, a reload and a lost connection lose
 * nothing. The questions window and today's answer dialog keep it in the same
 * place: which of the two opens depends on how many questions are left.
 *
 * Only what the owner added is stored, and it is never an answer by itself.
 */
import {
  grantProposalFields,
  type GrantProposalFields,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionSet,
} from '@docket/shared';
import { OTHER, recommendedOption, type Draft } from '../shared/QuestionFields';
import { withChangeNote } from '@docket/shared';
import { changedOutcomes, suggestedOption, unavailableOption } from './outcomesChanged';
import { NONE, draftAfterChange, hasOwnStep, initialDraft, type StepDraft } from './stepDraft';

const PREFIX = 'docket.question-answer.';

/** One question's draft as it is stored. */
interface Kept {
  /** The version the owner read; null when the dialog couldn't read it. */
  version: number | null;
  /** The epic, or the ticket without one, whose questions it belongs to. */
  set: string | null;
  draft: {
    /** An option's label. Null: the owner's own words, or nothing (`unpicked`). */
    picked: string | null;
    note: string;
    other: string;
  };
  /** Nothing is picked: the owner has to choose (again). */
  unpicked: boolean;
  /** Only when the owner edited it. */
  grant?: GrantProposalFields;
  onlyEpic: boolean;
  /**
   * A change of a saved answer (DKT-668). The questions of an epic list an
   * answered one only when the window opens on it, so it stays when they are read
   * without it, until it is saved, its answer moves on, or the tab closes.
   */
  change?: true;
}

/** What the browser refused to store. It lasts until the page is left. */
const unstored = new Map<string, Kept>();

/**
 * When each text was written on this page, as a count and not a time. What an
 * earlier page left has none, so it counts as older than everything here.
 */
const writtenAt = new Map<string, number>();
let writes = 0;
/** Take this before a read or a save starts: it must not clear what is typed after it. */
export const textSoFar = (): number => writes;
/** Typed for this question after `asOf` (`textSoFar()`): a read that began before leaves it. */
export const typedSince = (questionId: string, asOf: number): boolean =>
  (writtenAt.get(questionId) ?? 0) > asOf;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/** Not the schema: limits that the owner is still editing can be incomplete. */
function isGrantDraft(value: unknown): value is GrantProposalFields {
  if (!isRecord(value) || !isRecord(value.scope)) return false;
  const strings = [
    'project',
    'operation',
    'target',
    'environment',
    'role',
    'required_outcome',
    'expires_at',
  ];
  const lists = ['descendants', 'delegated_choices', 'owner_only_choices'];
  return (
    strings.every((key) => typeof value[key] === 'string') &&
    lists.every((key) => isStringList(value[key])) &&
    typeof value.max_uses === 'number' &&
    grantProposalFields.shape.scope.shape.kind.safeParse(value.scope.kind).success &&
    (value.scope.id === null || typeof value.scope.id === 'string') &&
    Array.isArray(value.red_lines) &&
    value.red_lines.every(
      (line: unknown) =>
        isRecord(line) &&
        typeof line.operation === 'string' &&
        (line.target === undefined || typeof line.target === 'string') &&
        (line.environment === undefined || typeof line.environment === 'string'),
    )
  );
}

/** Anything else in storage is ignored, also a field that an older version didn't write. */
function parse(raw: string | null): Kept | null {
  const saved: unknown = JSON.parse(raw ?? 'null');
  if (!isRecord(saved) || !isRecord(saved.draft)) return null;
  const { picked, note, other } = saved.draft;
  if (picked !== null && typeof picked !== 'string') return null;
  if (typeof note !== 'string' || typeof other !== 'string') return null;
  return {
    version: typeof saved.version === 'number' ? saved.version : null,
    set: typeof saved.set === 'string' ? saved.set : null,
    draft: { picked, note, other },
    unpicked: saved.unpicked === true,
    ...(isGrantDraft(saved.grant) ? { grant: saved.grant } : {}),
    onlyEpic: saved.onlyEpic === true,
    ...(saved.change === true ? { change: true as const } : {}),
  };
}

function read(questionId: string): Kept | null {
  const inMemory = unstored.get(questionId);
  if (inMemory) return inMemory;
  try {
    return parse(sessionStorage.getItem(PREFIX + questionId));
  } catch {
    return null;
  }
}

/** The answer is saved, or the question closed. With `asOf`, text written after it stays. */
export function forgetDraft(questionId: string, asOf = writes): void {
  if ((writtenAt.get(questionId) ?? 0) > asOf) return;
  writtenAt.delete(questionId);
  unstored.delete(questionId);
  try {
    sessionStorage.removeItem(PREFIX + questionId);
  } catch {
    // The browser refuses storage, so nothing is stored.
  }
}

function write(questionId: string, kept: Kept): void {
  if (JSON.stringify(read(questionId)) === JSON.stringify(kept)) return;
  writtenAt.set(questionId, ++writes);
  try {
    sessionStorage.setItem(PREFIX + questionId, JSON.stringify(kept));
    unstored.delete(questionId);
  } catch {
    unstored.set(questionId, kept);
  }
}

const sameGrant = (a: GrantProposalFields | undefined, b: GrantProposalFields | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Clears what was typed for questions of this set that are no longer open.
 * `set` is what Docket held when the read started, and `asOf` is `textSoFar()`
 * at that moment: the reply can be late and not know a question that was asked
 * and typed on since.
 */
export function forgetClosed(set: QuestionSet, asOf: number): void {
  const now = new Map(set.questions.map((q) => [q.id, q]));
  let stored: string[] = [];
  try {
    stored = Object.keys(sessionStorage).flatMap((key) =>
      key.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : [],
    );
  } catch {
    // Only what is in memory, then.
  }
  for (const id of new Set([...stored, ...unstored.keys()])) {
    const kept = read(id);
    const question = now.get(id);
    const gone = kept?.set === set.item_id && !kept.change;
    if (question ? isOver(question, kept) : gone) forgetDraft(id, asOf);
  }
}

/** Closed, or answered after this was typed. */
const isOver = (q: QuestionEntryItem, kept: Kept | null) =>
  !!q.closed || (!!q.answer && kept?.version !== q.version);

// ---- The questions window ----

/**
 * Keeps one step of the window. An option of a permission, an approval and the
 * like is left out: after reopening, one press must not grant or approve.
 */
export function keepStepDraft(setId: string, q: QuestionEntryItem, draft: StepDraft): void {
  const own = hasOwnStep(q);
  const words = draft.picked === NONE || draft.picked === OTHER;
  const option = own && typeof draft.picked === 'string' ? draft.picked : null;
  const grant = sameGrant(draft.grant, q.form?.proposed_grant?.grant) ? undefined : draft.grant;
  const start = initialDraft(q);
  const added =
    draft.note !== start.note ||
    draft.other !== start.other ||
    draft.onlyEpic !== start.onlyEpic ||
    !!grant ||
    ((words || option !== null) && draft.picked !== start.picked);
  if (!added) return forgetDraft(q.id);
  write(q.id, {
    version: q.version,
    set: setId,
    // Own words are in one place, which today's dialog reads too.
    draft:
      draft.picked === NONE
        ? { picked: null, note: '', other: joined(draft.note, draft.other) }
        : { picked: option, note: draft.note, other: draft.other },
    unpicked: !words && option === null,
    ...(grant ? { grant } : {}),
    onlyEpic: draft.onlyEpic,
    ...(q.answer ? { change: true as const } : {}),
  });
}

const joined = (...texts: string[]) => texts.filter(Boolean).join('\n\n');

/** What was kept for this question, or null to start it fresh. */
export function keptStepDraft(q: QuestionEntryItem): StepDraft | null {
  const kept = read(q.id);
  if (!kept || isOver(q, kept)) return null;
  const { note, other } = kept.draft;
  // A start that an older page stored by itself: nobody picked or typed that.
  const recommended = q.form && recommendedOption(q.form).label;
  if (kept.version === null && !note && !other && kept.draft.picked === recommended) return null;
  const label = q.form?.options.find((o) => o.label === kept.draft.picked)?.label;
  // Its own step has one text box.
  const texts =
    hasOwnStep(q) && label === undefined ? { note: joined(other, note), other: '' } : kept.draft;
  const draft: StepDraft = {
    ...initialDraft(q),
    // DKT-648: what changed in the outcomes since goes first; the owner's words stay.
    note: withChangeNote(changedOutcomes(q.form), texts.note),
    other: texts.other,
    onlyEpic: !!q.rule && kept.onlyEpic,
  };
  // Another version: the text stays and the owner chooses again.
  if (kept.version !== q.version) return draftAfterChange(q, draft);
  if (q.form?.proposed_grant && kept.grant) draft.grant = kept.grant;
  if (!q.form) return draft;
  if (kept.draft.picked === null && !kept.unpicked)
    return { ...draft, picked: hasOwnStep(q) ? NONE : OTHER };
  return { ...draft, picked: hasOwnStep(q) ? (label ?? null) : null };
}

// ---- Today's answer dialog ----

export interface FormDraft {
  draft: Draft;
  grant: GrantProposalFields | undefined;
  /** DKT-648: the kept pick, Confirm outcomes, can't be taken now, so it was dropped. */
  dropped?: true;
}
/** The question as the dialog has it. */
export interface FormQuestion {
  id: string;
  form: QuestionForm | null;
  /** Null when the questions can't be read: then nothing tells whether it changed. */
  version: number | null;
  set: string | null;
}

const startOfForm = (form: QuestionForm | null): FormDraft => ({
  // DKT-648: a changed outcomes form starts on Docket's suggestion, and says what changed.
  draft: {
    picked: form ? (suggestedOption(form) ?? recommendedOption(form).label) : OTHER,
    note: changedOutcomes(form),
    other: '',
  },
  grant: form?.proposed_grant?.grant,
});

export function keepFormDraft(q: FormQuestion, { draft, grant }: FormDraft): void {
  const start = startOfForm(q.form);
  const edited = !sameGrant(grant, start.grant);
  if (
    !edited &&
    draft.note === start.draft.note &&
    !draft.other &&
    draft.picked === start.draft.picked
  )
    return forgetDraft(q.id);
  write(q.id, {
    version: q.version,
    set: q.set,
    draft: { ...draft, picked: typeof draft.picked === 'string' ? draft.picked : null },
    unpicked: draft.picked === null,
    ...(edited && grant ? { grant } : {}),
    onlyEpic: false,
  });
}

/**
 * What was kept for this question, else the recommendation, as the dialog always
 * starts. When outcomes changed since (DKT-648), a kept pick that can't be taken now
 * is dropped, and what changed goes first in the note; the owner's words stay.
 */
export function keptFormDraft(q: FormQuestion): FormDraft {
  const kept = keptOrStart(q);
  const reason = changedOutcomes(q.form);
  if (!reason) return kept;
  const dropped = kept.draft.picked === unavailableOption(q.form);
  return {
    ...kept,
    draft: {
      ...kept.draft,
      picked: dropped ? null : kept.draft.picked,
      note: withChangeNote(reason, kept.draft.note),
    },
    ...(dropped ? { dropped: true as const } : {}),
  };
}

function keptOrStart({ id, form, version }: FormQuestion): FormDraft {
  const start = startOfForm(form);
  const kept = read(id);
  if (!kept) return start;
  const { picked, note, other } = kept.draft;
  const changed = version !== null && kept.version !== null && kept.version !== version;
  const grant = form?.proposed_grant && kept.grant && !changed ? kept.grant : start.grant;
  if (!form) return { draft: { picked: OTHER, note, other: other || note }, grant };
  const option = form.options.find((o) => o.label === picked)?.label;
  if (changed || kept.unpicked || (picked !== null && option === undefined))
    return { draft: { picked: null, note: note || other, other }, grant };
  return { draft: { picked: option ?? OTHER, note, other }, grant };
}
