/** Unsent chat text belongs to one chat in this browser tab (DKT-706). */
const PREFIX = 'docket.chat-draft.';

// A blocked sessionStorage still leaves drafts usable while this page is open.
const unstored = new Map<string, string>();
const revisions = new Map<string, number>();
const acknowledged = new Map<string, Set<(text: string) => void>>();

const key = (chatId: string) => `${PREFIX}${chatId}`;

export function readChatDraft(chatId: string): string {
  if (unstored.has(chatId)) return unstored.get(chatId)!;
  try {
    return sessionStorage.getItem(key(chatId)) ?? '';
  } catch {
    return '';
  }
}

export function draftRevision(chatId: string): number {
  return revisions.get(chatId) ?? 0;
}

export function rememberChatDraft(chatId: string, text: string): void {
  revisions.set(chatId, draftRevision(chatId) + 1);
  try {
    if (text) sessionStorage.setItem(key(chatId), text);
    else sessionStorage.removeItem(key(chatId));
    unstored.delete(chatId);
  } catch {
    // An empty value masks an old stored draft when removeItem is refused.
    unstored.set(chatId, text);
  }
}

/** A composer reopened during a send needs the same acknowledgement as the old one. */
export function onChatDraftAcknowledged(
  chatId: string,
  notify: (text: string) => void,
): () => void {
  const subscribers = acknowledged.get(chatId) ?? new Set<(text: string) => void>();
  subscribers.add(notify);
  acknowledged.set(chatId, subscribers);
  return () => {
    subscribers.delete(notify);
    if (subscribers.size === 0) acknowledged.delete(chatId);
  };
}

/** A late acknowledgement must not erase text typed after the send began. */
export function forgetAcknowledgedDraft(chatId: string, text: string, asOf: number): void {
  if (draftRevision(chatId) !== asOf || readChatDraft(chatId) !== text) return;
  rememberChatDraft(chatId, '');
  for (const notify of acknowledged.get(chatId) ?? []) notify(text);
}
