// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewResponse } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { EMPTY_DRAFT } from './decision';
import { LiveItem } from './PacketScreen';

afterEach(cleanup);

describe('Must pass before release in an owner packet', () => {
  it('names the reason and offers only Looks good and Needs changes', () => {
    const item = {
      hr_item_id: 'hr_must',
      text: 'Try the full release journey.',
      state: 'ready',
      decision: null,
      must_pass_before_release: true,
      must_pass_reason: 'The owner must check the complete path.',
    } as ReviewResponse['packet']['items'][number];
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter>
          <LiveItem
            n={0}
            item={item}
            draft={EMPTY_DRAFT}
            noteMissing={false}
            setDraft={vi.fn()}
            scope={{ item: 'RCP-1', epic: null, project: 'Recipe App' }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Must pass before release/)).toBeTruthy();
    expect(screen.getByText(/The owner must check the complete path/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Looks good' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Needs changes' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Move to later work' })).toBeNull();
  });
});
