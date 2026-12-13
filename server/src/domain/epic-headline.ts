export const HEADLINE_ORDER = ['idea', 'done'] as const;

export function classifyEpic(
  _facts: { signals: readonly string[]; actionHref?: string; activeAgent?: boolean; ownerAsk?: boolean; ordinaryWait?: boolean; status?: string },
  _log?: (message: string) => void,
) {
  return { state: 'idea', verdict: 'not_started', verdict_word: '', text: '', detail: '' };
}
