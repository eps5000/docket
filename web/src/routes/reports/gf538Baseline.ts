/**
 * GF-538's recorded epic postmortem, postmortem-draft.md v4 (Docket GF-538,
 * SHA-256 below), measures table read 2026-12-10. This historical baseline is
 * deliberately separate from the live trends response's selected-window sums.
 */
export const GF538_POSTMORTEM = {
  document_sha256: 'c619512de2be134d708d34121490314c7b70cdae64b04df885ce02aac8dc4a26',
  build_elapsed_hours: 23.25,
  build_excluding_outage_hours: 14.5,
  outage_hours: 8.77,
  planned_tickets: 4,
  midflight_tickets: 9,
  total_tickets: 13,
  review_findings: { high: 2, medium: 10, low: 35, exact_head_reviews: 12, delta_reviews: 1 },
  cost_lower_usd: 354,
  cost_upper_usd: 621,
  usage_share_reason: 'no same-week available-usage denominator',
  cost_reason: 'epic and ticket usage may overlap',
} as const;
