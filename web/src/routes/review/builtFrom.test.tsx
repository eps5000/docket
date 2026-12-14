// @vitest-environment jsdom
/**
 * DKT-60 FR-115 (DKT-66; UI_SPEC §6.4): a packet built from documents (a
 * Design or Exploration ticket, or a Release whose epic changed no code)
 * reads "built from documents" in its header instead of a commit, lists each
 * named document version under *Built from*, and the owner decides each item
 * as usual. A commit packet still reads "built from <sha>" with no such list.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewResponse } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { ShellStateProvider } from '../../app/ShellState';
import { PacketScreen } from './PacketScreen';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function review(packet: Partial<ReviewResponse['packet']>): ReviewResponse {
  return {
    item: {
      id: 'RCP-19',
      project: 'RCP',
      type: 'Design',
      title: 'Data model spec',
      status: 'review',
      epic: null,
    },
    queue: [
      { item_id: 'RCP-19', title: 'Data model spec', round: 1, estimate: '10 min', stale: false },
    ],
    rounds: [{ round: 1, state: 'open', outcome: null }],
    packet: {
      packet_id: 'pkt_1',
      display_id: 'pkt-9c0e',
      round: 1,
      state: 'open',
      stale: false,
      built_from_commit: '',
      estimate: '10 min',
      created_by: 'claude · designer',
      created_at: '2026-11-29T09:00:00.000Z',
      items: [
        { hr_item_id: 'hr_a', text: 'Read the design note.', state: 'ready', decision: null },
        { hr_item_id: 'hr_b', text: 'Check the flow diagram.', state: 'ready', decision: null },
      ],
      how: ['Read design-note.md v2.'],
      checked: [],
      gaps: [],
      attachments: [],
      shared: {
        changed_files: null,
        branch: null,
        held_undeclared: null,
        hold_id: null,
        not_reported: false,
      },
      ...packet,
    },
    unblocks: [],
  } as unknown as ReviewResponse;
}

let body: ReviewResponse;

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url).split('?')[0];
      if (path === '/api/review/RCP-19') return json(200, body);
      return json(404, { code: 'not_found', message: 'Not here.' });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPacket() {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ShellStateProvider>
        <MemoryRouter initialEntries={['/review/RCP-19']}>
          <Routes>
            <Route path="/review/:id" element={<PacketScreen />} />
          </Routes>
        </MemoryRouter>
      </ShellStateProvider>
    </QueryClientProvider>,
  );
}

describe('a packet built from documents', () => {
  it('reads "built from documents", lists each named version under Built from, and offers each item’s decision', async () => {
    body = review({
      built_from_documents: [
        { name: 'design-note.md', version: 2, document_version_id: 'dv_2' },
        { name: 'flow.md', version: 1, document_version_id: 'dv_f' },
      ],
    });
    renderPacket();
    const heading = await screen.findByRole('heading', { name: 'Built from' });
    const section = heading.closest('section') as HTMLElement;
    expect(
      within(section)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['design-note.md v2', 'flow.md v1']);
    expect(screen.getByText(/built from documents/)).toBeTruthy();
    // The owner decides each item as usual.
    for (const n of [1, 2]) {
      expect(screen.getByRole('radiogroup', { name: new RegExp(`item ${n}`, 'i') })).toBeTruthy();
    }
  });

  it('a commit packet reads "built from <sha>" and has no Built from section', async () => {
    body = review({ built_from_commit: '9c0e7f2aa' });
    renderPacket();
    expect(await screen.findByText('9c0e7f2')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Built from' })).toBeNull();
    expect(screen.queryByText(/built from documents/)).toBeNull();
  });
});

describe('a producer replacement after Build changed', () => {
  it('tells the owner which round the current packet replaces', async () => {
    body = review({ round: 2, replaces_round: 1 });
    body.rounds = [
      { round: 1, state: 'withdrawn', outcome: null },
      { round: 2, state: 'open', outcome: null },
    ];
    renderPacket();
    expect(await screen.findByText('Replaces round 1 because Build changed.')).toBeTruthy();
  });

  it('labels the old round as producer-replaced, without attributing it to the owner', async () => {
    body = review({ state: 'withdrawn', withdrawn_reason: 'replaced' });
    body.queue = [];
    body.rounds = [{ round: 1, state: 'withdrawn', outcome: null }];
    renderPacket();
    expect(await screen.findByText('Replaced by the producer because Build changed.')).toBeTruthy();
    expect(screen.queryByText('Withdrawn: you asked for a fresh packet.')).toBeNull();
  });
});
