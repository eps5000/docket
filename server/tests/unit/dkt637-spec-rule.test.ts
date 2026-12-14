import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const spec = readFileSync(new URL('../../../docs/BUILD_SPEC.md', import.meta.url), 'utf8');
const mcp = readFileSync(new URL('../../../docs/MCP_SPEC.md', import.meta.url), 'utf8');
const promote = readFileSync(
  new URL('../../../tools/docket-promote/README.md', import.meta.url),
  'utf8',
);
const decision = readFileSync(
  new URL('../../../docs/decisions/DKT-637.md', import.meta.url),
  'utf8',
);

it('states that development waits and checks never target production', () => {
  const waits = spec.slice(
    spec.indexOf('**Condition waits (DKT-390'),
    spec.indexOf('### 5.12 Delete project'),
  );
  expect(waits).not.toContain('docket-wait --production');
  const host = spec
    .split('**Docket host promotion installation (DKT-270).**')[1]!
    .split('Before an owner approval')[0]!;
  expect(host).not.toMatch(/then smoke reads|smoke reads `\/readyz`/i);
});

it('states the complete closing rule and drops retired production verification directions', () => {
  expect(mcp).not.toContain('text starts with `Production smoke`');
  expect(mcp).not.toContain('docket-wait --production');
  expect(promote).not.toContain('the epic is Done and unpinned');
  expect(decision).toContain('A completed Build ticket is required');
  expect(decision).toContain('Every passed release check needs evidence');
  expect(decision).toContain('after the last Build ticket');
  expect(decision).toContain(
    'No open ticket, Bug, work step, owner question, or undecided review item',
  );
  expect(spec).toContain('packet sent after the last Build ticket closed');
  expect(mcp).toContain('packet sent after the last Build ticket finished');
  expect(mcp).not.toContain('still requires `smoke_passed`');
  expect(mcp).not.toContain('epic is completed and not pinned');
});
