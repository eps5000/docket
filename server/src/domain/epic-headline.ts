import type { EPIC_HEADLINE_STATES, EpicHeadline } from '@docket/shared';
import {
  EPIC_HEADLINE_WORDS,
  epicHeadlineWords,
  type EpicHeadlineValues,
  type HeadlineWords,
} from './headline-words.js';

type State = (typeof EPIC_HEADLINE_STATES)[number];

/** FR-003, from highest priority to lowest. Each group has its own deterministic tie order. */
export const RULE_GROUPS = [
  ['done', 'canceled'],
  ['projpause'],
  ['pick', 'many', 'approve', 'planq', 'gaps', 'tq', 'review', 'stale', 'goahead', 'accepted'],
  ['gf215'],
  ['failed', 'cancelled', 'loop'],
  ['nobody'],
  ['quiet', 'lastcheck', 'alone'],
  ['gf215b', 'waits', 'asked', 'paused'],
  [
    'planning',
    'tickets',
    'fixing',
    'golive',
    'checks',
    'bugs',
    'unshaped',
    'building',
    'probs',
    'later',
  ],
  ['ready', 'hand', 'idea'],
] as const satisfies readonly (readonly State[])[];

export const HEADLINE_ORDER = RULE_GROUPS.map((group) => group[0]);
const STATE_ORDER = RULE_GROUPS.flat() as readonly State[];
const SELF_STUCK: ReadonlySet<State> = new Set(['alone', 'lastcheck']);
const OWNER_STATES: ReadonlySet<State> = new Set(RULE_GROUPS[2]);
const OUTLINED_ACTIONS: ReadonlySet<State> = new Set([
  'nobody',
  'quiet',
  'stale',
  'failed',
  'projpause',
]);
const loggedFallbacks = new Set<string>();

export interface EpicHeadlineFacts {
  /** Candidate record states determined from the epic's facts, including upstream epics. */
  signals: readonly string[];
  /** Current stored status is used only when no rule matches. */
  status?: string;
  activeAgent?: boolean;
  ownerAsk?: boolean;
  ordinaryWait?: boolean;
  actionHref?: string;
  atEpic?: string;
  /** Complete, typed record values. Omit only for the prototype fixture page. */
  values?: EpicHeadlineValues;
}

function fallbackState(status: string): State {
  switch (status.toLowerCase()) {
    case 'done':
      return 'done';
    case 'canceled':
      return 'canceled';
    case 'inbox':
    case 'ready':
      return 'ready';
    default:
      return 'waits';
  }
}

function makeHeadline(state: State, facts: EpicHeadlineFacts): EpicHeadline {
  const copy: HeadlineWords = facts.values
    ? epicHeadlineWords(state, facts.values)
    : EPIC_HEADLINE_WORDS[state];
  return {
    state,
    verdict: copy.verdict,
    verdict_word: copy.verdict_word,
    text: copy.text,
    detail: copy.detail,
    ...(copy.action && facts.actionHref
      ? {
          action: {
            label: copy.action,
            href: facts.actionHref,
            primary: !OUTLINED_ACTIONS.has(state),
          },
        }
      : {}),
    ...(facts.atEpic ? { at_epic: facts.atEpic } : {}),
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  };
}

/** Pure classification: a fixed order, no database reads and no timing-dependent branch. */
export function classifyEpic(
  facts: EpicHeadlineFacts,
  log: (message: string) => void = console.warn,
): EpicHeadline {
  const candidates = new Set(facts.signals);
  const finishedAcceptance =
    candidates.has('accepted') && makeHeadline('accepted', facts).verdict === 'done';
  if (
    facts.ownerAsk &&
    ![...OWNER_STATES].some(
      (state) => candidates.has(state) && !(state === 'accepted' && finishedAcceptance),
    )
  )
    candidates.add('many');
  for (const state of STATE_ORDER) {
    if (!candidates.has(state)) continue;
    if (state === 'accepted' && finishedAcceptance) continue;
    if (state === 'quiet' && (facts.ownerAsk || facts.ordinaryWait)) continue;
    if (SELF_STUCK.has(state) && (facts.activeAgent || facts.ownerAsk || facts.ordinaryWait))
      continue;
    return makeHeadline(state, facts);
  }
  if (finishedAcceptance) return makeHeadline('accepted', facts);

  if (facts.ordinaryWait) return makeHeadline('waits', facts);
  if (facts.activeAgent) return makeHeadline('building', facts);

  const status = facts.status ?? '';
  if (!loggedFallbacks.has(status)) {
    loggedFallbacks.add(status);
    log(`Unhandled epic headline state for status ${status || '(empty)'}`);
  }
  return {
    ...makeHeadline(fallbackState(status), facts),
    text: status,
    detail: EPIC_HEADLINE_WORDS.building.detail,
  };
}
