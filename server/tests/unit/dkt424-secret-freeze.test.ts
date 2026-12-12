import { describe, expect, it } from 'vitest';
import { sanitizeAgentText } from '../../src/domain/chats.js';

describe('DKT-424 preimplementation secret handling', () => {
  it('masks agent secret-like text before persistence', () => {
    const secret = 'sk-' + 'a'.repeat(25);
    expect(sanitizeAgentText(`reply ${secret}`).includes(secret)).toBe(false);
  });

  it('cuts oversized agent text with a visible marker before persistence', () => {
    const stored = sanitizeAgentText('x'.repeat(33_000));
    expect(Buffer.byteLength(stored, 'utf8')).toBeLessThanOrEqual(32 * 1024);
    expect(stored).toContain('[cut to 32 KB]');
  });
});
