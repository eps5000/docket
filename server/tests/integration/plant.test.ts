import { expect, it } from 'vitest';

it.skipIf(Boolean(process.env.DOCKET_EGRESS_LOG))(
  'planted failure (DKT-97 gate proof, never merged)',
  () => {
    expect(1).toBe(2);
  },
);
