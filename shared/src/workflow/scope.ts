/** DKT-247 §3.4: ordered scope test for a ticket joining Build. */
export const SCOPE_REASONS = {
  letter: {
    use_when: 'The ticket contradicts an explicit approved rule or outcome.',
    dont_use_when: 'The approved set is silent and the ticket still serves its outcome.',
  },
  spirit: {
    use_when: 'The ticket serves a different outcome from the approved deliverable.',
    dont_use_when: 'It supports the approved outcome even if the detail was not named.',
  },
  clarity: {
    use_when: 'The ticket makes the feature less clear or maintainable.',
    dont_use_when: 'It removes confusion or maintenance pain within the outcome.',
  },
  pain: {
    use_when: 'The ticket resolves a real pain point that would grow if deferred.',
    dont_use_when: 'It introduces speculative work or new problems.',
  },
  liberties: {
    use_when: 'The ticket preserves future design options.',
    dont_use_when: 'It constrains future choices without an approved need.',
  },
} as const;

export type ScopeReason = keyof typeof SCOPE_REASONS;

export const SCOPE_TIE_BREAK = [
  'Test the letter of the approved design.',
  'Test whether it serves the approved outcome in spirit.',
  'If both pass and the addition is agent-reversible, proceed and record the verifier reasoning.',
  'If either fails, ask the owner once to add, defer or drop.',
] as const;
