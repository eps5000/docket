/** Append an entry for every API route/schema change; bump for an incompatible change. */
export const API_COMPATIBILITY_HISTORY: readonly {
  version: number;
  digest: string;
  compatible_reason?: string;
}[] = [
  { version: 0, digest: '6517989d01c4aa146bd3ef9090b7889b2cb13ac491cd2ebb650bed8ab9eec30b' },
  { version: 1, digest: '0e7be18bcbe576d7883df92e0fa797463be04948b7adeb47523b8bbb9a1cbdaf' },
];

export const API_COMPATIBILITY_VERSION = API_COMPATIBILITY_HISTORY.at(-1)!.version;
export const API_CONTRACT_DIGEST = API_COMPATIBILITY_HISTORY.at(-1)!.digest;
