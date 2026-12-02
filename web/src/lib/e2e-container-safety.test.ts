import { expect, test } from 'vitest';
import { protectedResetTarget } from '../../e2e/fixtures/container';

test('local e2e reset always refuses protected services and volumes', () => {
  for (const name of ['docket', 'docket-dev']) {
    expect(protectedResetTarget(name, 'docket-e2e-data', false, true)).toBe(true);
  }
  for (const volume of ['docket-data', 'tasklite-data', 'docket-dev-data']) {
    expect(protectedResetTarget('docket-e2e', volume, false, true)).toBe(true);
  }
  expect(protectedResetTarget('docket-e2e', 'docket-e2e-data', false, false)).toBe(false);
});

test('CI exception is limited to its disposable docket stack', () => {
  expect(protectedResetTarget('docket', 'docket-data', true, true)).toBe(false);
  expect(protectedResetTarget('docket', 'docket-data', true, false)).toBe(true);
  expect(protectedResetTarget('docket-dev', 'docket-e2e-data', true, true)).toBe(true);
  expect(protectedResetTarget('docket-e2e', 'docket-dev-data', true, true)).toBe(true);
});
