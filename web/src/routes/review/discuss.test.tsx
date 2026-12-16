// @vitest-environment jsdom
/**
 * *Let's discuss* on a review (DKT-657; UI_SPEC §6.4): the choice beside the
 * decision, "In discussion" with the owner's words, the queue that lists but
 * doesn't count it, what was agreed above the items of the next round, and a
 * round its agent withdrew after the talk. Real focus order and axe in both
 * themes are in e2e/dkt306-discuss-review.spec.ts. All content is synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discussBody, type ReviewResponse } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { ShellStateProvider } from '../../app/ShellState';
import { toasts } from '../../lib/undo';
import { PacketScreen } from './PacketScreen';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const WORDS = 'I want to talk about the empty list first.';

function review(packet: Partial<ReviewResponse['packet']> = {}): ReviewResponse {
  return {
    item: {
      id: 'RCP-16',
      project: 'RCP',
      type: 'Implementation',
      title: 'Share a shopping list',
      status: 'review',
      epic: 'RCP-1',
    },
    queue: [
      {
        item_id: 'RCP-16',
        title: 'Share a shopping list',
        round: 1,
        estimate: '10 min',
        stale: false,
      },
      { item_id: 'RCP-17', title: 'Sort the list', round: 1, estimate: '5 min', stale: false },
    ],
    rounds: [{ round: 1, state: 'open', outcome: null }],
    packet: {
      packet_id: 'pkt_1',
      display_id: 'pkt-9c0e',
      round: 1,
      state: 'open',
      stale: false,
      built_from_commit: '9c0e7f2aa',
      estimate: '10 min',
      created_by: 'codex',
      created_at: '2026-12-14T09:00:00.000Z',
      version: 3,
      items: [
        { hr_item_id: 'hr_a', text: 'Share a list with a friend.', state: 'ready', decision: null },
      ],
      how: ['Open the list and choose Share.'],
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
let sent: Record<string, unknown>[] = [];

beforeEach(() => {
  sent = [];
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = new URL(String(input), 'http://docket.test').pathname;
      if (path === '/api/review/RCP-16') return json(200, body);
      if (path === '/api/questions/discuss') {
        discussBody.parse(JSON.parse(String(init?.body)));
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        body = review({
          discussion: { started_at: '2026-12-14T10:00:00.000Z', text: WORDS, chat: false },
        });
        body.queue[0]!.discussed = true;
        return json(200, {
          mutation_id: 'mut_1',
          set: {
            item_id: 'RCP-16',
            title: 'Share a shopping list',
            project: 'RCP',
            questions: [],
            tickets: [],
            can: { several: true, later: false, discuss: true },
            unsent: 0,
            next_ready_at: null,
          },
        });
      }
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
        <MemoryRouter initialEntries={['/review/RCP-16']}>
          <Routes>
            <Route path="/review/:id" element={<PacketScreen />} />
          </Routes>
        </MemoryRouter>
      </ShellStateProvider>
    </QueryClientProvider>,
  );
}

const decision = () =>
  screen.getByRole('heading', { name: /Your decision/ }).closest('[data-column]') as HTMLElement;

describe('Let’s discuss on a review', () => {
  it('sends the packet with the version read and the words, then shows In discussion', async () => {
    body = review();
    renderPacket();
    fireEvent.click(await screen.findByRole('button', { name: 'Let’s discuss' }));
    expect(screen.getByText(/stops counting in Needs you/)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: /What do you want to talk about/ }), {
      target: { value: WORDS },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start talking' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      request: { kind: 'packet', id: 'pkt_1' },
      expected_version: 3,
      text: WORDS,
    });
    expect(toasts.snapshot().at(-1)?.message).toBe(
      'In discussion. The agent will see your words with the review.',
    );
    // In discussion: the words, no decision, and no second talk.
    const callout = await screen.findByText(/In discussion\./);
    expect(callout.closest('.pkt-discussion')?.textContent).toContain(`“${WORDS}”`);
    expect(callout.closest('.pkt-discussion')?.textContent).toContain('isn’t a decision');
    expect(screen.queryByRole('button', { name: 'Let’s discuss' })).toBeNull();
    // Listed but not counted.
    expect(screen.getByRole('heading', { name: 'Ready for you · 1' })).toBeTruthy();
    expect(screen.getByText('In discussion', { selector: '.chip, span' })).toBeTruthy();
    // The owner can still decide it here.
    expect(
      within(decision()).getByRole('button', { name: /Decide every item first/ }),
    ).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: /item 1/i })).toBeTruthy();
  });

  it('is not offered with several questions off (the read has no version)', async () => {
    body = review({ version: undefined });
    renderPacket();
    await screen.findByRole('heading', { name: /Your decision/ });
    expect(screen.queryByRole('button', { name: 'Let’s discuss' })).toBeNull();
  });

  it('says where the talk is when the epic’s lead works in its chat', async () => {
    body = review({
      discussion: { started_at: '2026-12-14T10:00:00.000Z', text: null, chat: true },
    });
    renderPacket();
    const callout = (await screen.findByText(/In discussion\./)).closest(
      '.pkt-discussion',
    ) as HTMLElement;
    expect(callout.textContent).toContain('The talk is in the epic’s chat.');
    expect(callout.textContent).not.toContain('wrote');
  });
});

describe('after the talk', () => {
  it('reads a round sent again after the talk as such, not as replaced because Build changed', async () => {
    body = review({ state: 'withdrawn', withdrawn_reason: 'after_talk' });
    body.rounds = [
      { round: 1, state: 'withdrawn', outcome: null },
      { round: 2, state: 'open', outcome: null },
    ];
    renderPacket();
    expect(
      await screen.findByText(
        'Sent again after your talk, with what you agreed, in the next round.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/because Build changed/)).toBeNull();
  });

  it('shows what was agreed first, above the items', async () => {
    body = review({
      round: 2,
      agreed: ['An empty list can be shared.', 'The friend can only read it.'],
    });
    body.rounds = [
      { round: 1, state: 'withdrawn', outcome: null },
      { round: 2, state: 'open', outcome: null },
    ];
    renderPacket();
    const agreed = (await screen.findByText('Sent again after your talk')).closest(
      '.pkt-agreed',
    ) as HTMLElement;
    expect(
      within(agreed)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['An empty list can be shared.', 'The friend can only read it.']);
    expect(agreed.textContent).toContain('Your decision here is what counts, not the talk.');
    const items = screen.getByRole('heading', { name: 'What you’re verifying' });
    expect(agreed.compareDocumentPosition(items) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a round its agent withdrew, with the reason', async () => {
    body = review({
      state: 'withdrawn',
      withdrawn_reason: 'withdrawn',
      withdrawn_text: 'We agreed to split sharing into its own ticket.',
    });
    body.queue = [];
    body.item.status = 'progress';
    body.rounds = [{ round: 1, state: 'withdrawn', outcome: null }];
    renderPacket();
    expect(
      await screen.findByText(
        'Withdrawn by the agent after your talk: “We agreed to split sharing into its own ticket.”',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Withdrawn by the agent')).toBeTruthy();
    expect(screen.queryByText('Fresh packet asked')).toBeNull();
  });
});
