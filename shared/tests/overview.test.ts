import { expect, test } from 'vitest';
import { PREAPPROVABLE_HOST_TARGETS } from '../src/api/overview.js';

test('chat runner is a known host install target', () => {
  expect(PREAPPROVABLE_HOST_TARGETS).toContain('tools/docket-chats');
});
