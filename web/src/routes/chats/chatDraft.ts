/** Unsent chat text belongs to one chat in this browser tab (DKT-706). */
const PREFIX = 'docket.chat-draft.';

// A blocked sessionStorage still leaves drafts usable while this page is open.
const unstored = new Map<string, string>();
const revisions = new Map<string, number>();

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

/** A late acknowledgement must not erase text typed after the send began. */
export function forgetAcknowledgedDraft(chatId: string, text: string, asOf: number): void {
  if (draftRevision(chatId) !== asOf || readChatDraft(chatId) !== text) return;
  rememberChatDraft(chatId, '');
}
