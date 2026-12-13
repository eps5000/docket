import { expect, it } from 'vitest';
import { formatChatCost, formatTurnUsage } from './chatCost';

it('shows reported tokens and estimated USD, or cost not reported', () => {
  expect(formatTurnUsage({ input_tokens: 120, output_tokens: 30, cost_usd: 0.02 })).toContain(
    '150 tokens',
  );
  expect(formatTurnUsage({ input_tokens: 120, output_tokens: 30, cost_usd: 0.02 })).toContain(
    'est. $0.02',
  );
  expect(formatTurnUsage(null)).toBe('tokens not reported · cost not reported');
  expect(formatTurnUsage({ used: 20, cost_usd: 0.02 })).toBe('tokens not reported · est. $0.02');
  expect(formatChatCost(0.75)).toContain('est. $0.75');
  expect(formatChatCost(null)).toBe('cost not reported');
});
