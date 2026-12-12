import { describe, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { itemTabs, resolveTab } from './ItemPage';

describe('epic Map tab progress', () => {
  it('opens epics on Map and offers a Planning tab', () => {
    expect(resolveTab('epic', null)).toBe('map');
    expect(itemTabs('epic').some((tab) => tab.key === 'planning')).toBe(true);
  });
  it('uses the graph count, excluding canceled tickets', () => {
    const data = {
      item: {
        checklist: { work: [], checks: [], human_review: [] },
        links: { blocks: [], blocked_by: [] },
        runs: [],
      },
      children: [{ status: 'done' }, { status: 'progress' }, { status: 'canceled' }],
    } as unknown as ItemDetailResponse;

    expect(itemTabs('epic', data).find((tab) => tab.key === 'map')?.count).toBe('1/2');
  });
});

describe('epic Chat tab', () => {
  it('defaults to Chat during Planning and Map otherwise', () => {
    expect(resolveTab('epic', null, undefined, 'planning')).toBe('chat');
    expect(resolveTab('epic', null, 'planning', 'planning')).toBe('chat');
    expect(resolveTab('epic', null, undefined, 'build')).toBe('map');
    expect(resolveTab('epic', 'map', undefined, 'planning')).toBe('map');
    expect(resolveTab('ticket', 'chat')).toBe('details');
    expect(itemTabs('epic').some((tab) => tab.key === 'chat')).toBe(true);
    expect(itemTabs('ticket').some((tab) => tab.key === 'chat')).toBe(false);
  });
});
