/** Append an entry for every API route/schema change; bump for an incompatible change. */
export const API_COMPATIBILITY_HISTORY: readonly {
  version: number;
  digest: string;
  compatible_reason?: string;
}[] = [
  { version: 0, digest: 'ad5a1a680856e6eb16901f5e46bc08d54682837b229873b30d5316d4b889e7e9' },
  { version: 1, digest: '1f9ee00567e38557be85e8b4fd8c656f9f53990b2107a288829c494b1bad2ade' },
];

export const API_COMPATIBILITY_VERSION = API_COMPATIBILITY_HISTORY.at(-1)!.version;
export const API_CONTRACT_DIGEST = API_COMPATIBILITY_HISTORY.at(-1)!.digest;
