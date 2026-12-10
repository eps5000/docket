/** Docket GF-538 postmortem-draft.md v4 measures table, SHA-256 c619512de2be134d708d34121490314c7b70cdae64b04df885ce02aac8dc4a26. */
export const gf538RecordedMeasures = {
  build: '23.25 h elapsed; 14.5 h excluding the Orca outage (8.77 h)',
  quality: '12 exact-head reviews (+1 delta): 2 High, 10 Medium, 35 Low',
  throughput: '13 build tickets, 9 of them mid-flight (69%); planned 4',
  usage:
    'unknown: no same-week available-usage denominator; epic $353.81 and tickets about $267; total between $354 and $621 because overlap is unverified',
} as const;
