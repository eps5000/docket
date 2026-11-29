import { expect, test } from '@playwright/test';

test('planted failure (DKT-97 gate proof, never merged)', () => {
  expect(1).toBe(2);
});
