/** Limits and name refusals shared by the chat composer and its server route. */
export const CHAT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_FILE_MAX_COUNT = 10;
/** One queued ACP prompt may combine several messages. */
export const CHAT_TURN_MAX_FILE_BYTES = CHAT_FILE_MAX_BYTES * CHAT_FILE_MAX_COUNT;

export function chatFileSize(bytes: number): string {
  return bytes < 1024
    ? `${bytes} bytes`
    : bytes < 1048576
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1048576).toFixed(bytes < CHAT_FILE_MAX_BYTES ? 1 : 0)} MB`;
}

/** A harmless final extension must not disguise a credential-bearing file name. */
export function isSensitiveChatFileName(name: string): boolean {
  return (
    /^(?:id_rsa|id_ed25519|credentials|secrets|service[-_]?account)/i.test(name) ||
    /(?:^|[._-])(?:env|envrc|npmrc|pypirc|netrc|git[-_]?credentials|pem|key|pfx|p12|kdbx|jks|keystore|credentials?|passwords?|secrets?|tokens?|service[-_]?account|private[-_]?key)(?=$|[._-])/i.test(
      name,
    )
  );
}
