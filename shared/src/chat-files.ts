/** Limits and name refusals shared by the chat composer and its server route. */
export const CHAT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_FILE_MAX_COUNT = 10;

export function chatFileSize(bytes: number): string {
  return bytes < 1024
    ? `${bytes} bytes`
    : bytes < 1048576
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1048576).toFixed(bytes < CHAT_FILE_MAX_BYTES ? 1 : 0)} MB`;
}

/** A harmless final extension must not disguise a credential-bearing file name. */
export function isSensitiveChatFileName(name: string): boolean {
  return /(?:^|[._-])(?:env|pem|key|pfx|p12|credentials?|passwords?|secrets?|tokens?|id[_-](?:rsa|ed25519))(?=$|[._-])/i.test(
    name,
  );
}
