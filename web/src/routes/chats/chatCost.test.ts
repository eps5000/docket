import { expect, it } from 'vitest';
import { formatChatCost, formatTurnUsage } from './chatCost';

it('shows reported tokens and estimated USD, or cost not reported', () => {
  expect(formatTurnUsage({ used: { inputTokens: 120, outputTokens: 30 }, cost_usd: 0.02 }))
    .toContain('150 tokens');
  expect(formatTurnUsage({ used: { inputTokens: 120, outputTokens: 30 }, cost_usd: 0.02 }))
    .toContain('est. $0.02');
  expect(formatTurnUsage(null)).toBe('cost not reported');
  expect(formatChatCost(0.75)).toContain('est. $0.75');
  expect(formatChatCost(null)).toBe('cost not reported');
});
