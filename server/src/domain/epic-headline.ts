import type { EPIC_HEADLINE_STATES, EpicHeadline } from '@docket/shared';
import { EPIC_HEADLINE_WORDS } from './headline-words.js';

type State = (typeof EPIC_HEADLINE_STATES)[number];

/** FR-003, from highest priority to lowest. Each group has its own deterministic tie order. */
const RULE_GROUPS = [
  ['done', 'canceled'],
  ['projpause'],
  ['many', 'pick', 'planq', 'approve', 'gaps', 'tq', 'review', 'stale', 'accepted', 'goahead'],
  ['gf215'],
  ['failed', 'cancelled', 'loop'],
  ['nobody'],
  ['quiet', 'alone', 'lastcheck'],
  ['gf215b', 'asked', 'waits', 'paused'],
  [
    'planning',
    'tickets',
    'unshaped',
    'building',
    'checks',
    'bugs',
    'fixing',
    'golive',
    'probs',
    'later',
  ],
  ['idea', 'ready', 'hand'],
] as const satisfies readonly (readonly State[])[];

export const HEADLINE_ORDER = RULE_GROUPS.map((group) => group[0]);
const STATE_ORDER = RULE_GROUPS.flat() as readonly State[];
const SELF_STUCK: ReadonlySet<State> = new Set(['quiet', 'alone', 'lastcheck']);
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
  /** Replace example record values in the approved copy without storing owner words elsewhere. */
  replacements?: Readonly<Record<string, string>>;
}

function replaceValues(copy: string, replacements?: Readonly<Record<string, string>>): string {
  if (!replacements) return copy;
  const keys = Object.keys(replacements)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let result = '';
  // Match against the original copy only; a replacement may itself contain another example key.
  for (let cursor = 0; cursor < copy.length;) {
    const key = keys.find((candidate) => copy.startsWith(candidate, cursor));
    if (key) {
      result += replacements[key];
      cursor += key.length;
    } else {
      result += copy[cursor];
      cursor += 1;
    }
  }
  return result;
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
  const copy = EPIC_HEADLINE_WORDS[state];
  return {
    state,
    verdict: copy.verdict,
    verdict_word: copy.verdict_word,
    text: replaceValues(copy.text, facts.replacements),
    detail: replaceValues(copy.detail, facts.replacements),
    ...('action' in copy && facts.actionHref
      ? {
          action: {
            label: replaceValues(copy.action, facts.replacements),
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
  if (facts.ownerAsk && ![...OWNER_STATES].some((state) => candidates.has(state)))
    candidates.add('many');
  for (const state of STATE_ORDER) {
    if (!candidates.has(state)) continue;
    if (SELF_STUCK.has(state) && (facts.activeAgent || facts.ownerAsk || facts.ordinaryWait))
      continue;
    return makeHeadline(state, facts);
  }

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
