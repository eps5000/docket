import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');

describe('DKT-265 cutover', () => {
  it('removes the legacy and shadow workflow writers', () => {
    for (const path of [
      'server/src/domain/workflow/legacy-status-write.ts',
      'server/src/domain/workflow/shadow.ts',
      'server/src/jobs/workflow-shadow.ts',
    ])
      expect(existsSync(resolve(root, path)), path).toBe(false);
    expect(readFileSync(resolve(root, 'server/src/index.ts'), 'utf8')).not.toContain(
      'startWorkflowShadow',
    );
  });
});
