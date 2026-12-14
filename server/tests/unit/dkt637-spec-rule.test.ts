import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const spec = readFileSync(new URL('../../../docs/BUILD_SPEC.md', import.meta.url), 'utf8');

it('states that development waits and checks never target production', () => {
  const waits = spec.split('**Condition waits (DKT-390; MCP_SPEC §5.2).**')[1]!
    .split('### 5.12 Delete project')[0]!;
  expect(waits).not.toContain('docket-wait --production');
  const host = spec.split('**Docket host promotion installation (DKT-270).**')[1]!
    .split('Before an owner approval')[0]!;
  expect(host).not.toMatch(/then smoke reads|smoke reads `\/readyz`/i);
});
