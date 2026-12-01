import { describe, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { blockerClaim } from './blockerClaim';

const links: ItemDetailResponse['item']['links'] = {
  blocked_by: [
    {
      link_id: 'a',
      id: 'DKT-1',
      title: 'A',
      status: 'ready',
      project: 'DKT',
      reason: 'Needs the design.',
    },
  ],
  blocks: [
    { link_id: 'b', id: 'DKT-2', title: 'B', status: 'ready', project: 'DKT', reason: null },
  ],
  relates: [
    {
      link_id: 'c',
      id: 'DKT-3',
      title: 'C',
      status: 'ready',
      project: 'DKT',
      reason: 'Shares the viewer.',
    },
  ],
};

describe('blocker evidence beside questions and notes', () => {
  it('shows the direct link, its direction and reason', () => {
    expect(blockerClaim('DKT-1 blocks this ticket', 'DKT-4', links)).toEqual([
      'DKT-1 blocks DKT-4 · Needs the design.',
    ]);
    expect(blockerClaim('DKT-2 blocks DKT-4', 'DKT-4', links)).toEqual([
      'DKT-4 blocks DKT-2 · no reason given',
    ]);
  });
  it('distinguishes relates and missing blocks links', () => {
    expect(blockerClaim('DKT-3 blocks readiness', 'DKT-4', links)).toEqual([
      "DKT-3: relates (doesn't block) · Shares the viewer.",
    ]);
    expect(blockerClaim('DKT-9 blocks readiness', 'DKT-4', links)).toEqual([
      'DKT-9: no blocks link exists',
    ]);
    expect(blockerClaim('DKT-9 is related', 'DKT-4', links)).toEqual([]);
  });
});
