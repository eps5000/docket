// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ForYouRow, QuestionGroup } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { ForYouNow } from './ForYouNow';
import { QuestionsApart } from './QuestionEntry';

afterEach(cleanup);

const question = (provider: string): Extract<ForYouRow, { kind: 'question' }> => ({
  kind: 'question',
  item_id: 'RCP-12',
  title: 'Provider choice',
  project: 'RCP',
  question_id: 'q_1',
  run_id: 'run_live',
  asked_by: 'codex',
  text: 'Which provider should handle this operation?',
  asked_at: '2026-12-02T10:00:00.000Z',
  form: {
    context: 'The current provider cannot supply this action.',
    why_it_matters: 'Changing provider affects the exact target and cost.',
    recommendation_reason: 'Provider B meets the recorded bounds.',
    details: null,
    options: [
      {
        label: 'Provider B',
        description: 'Change provider.',
        consequences: 'Supports the action, with a migration cost.',
        recommended: true,
      },
      {
        label: 'Wait',
        description: 'Keep the current provider.',
        consequences: 'No migration, but the action remains unavailable.',
      },
    ],
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: 'Which provider handles the transfer',
      boundary: `${provider} cannot supply the requested transfer`,
    },
  },
});

it('renders one typed question when the same row appears twice during refresh', () => {
  const client = createAppQueryClient();
  const view = (rows: ForYouRow[]) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ForYouNow rows={rows} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(view([question('provider-a'), question('provider-a')]));
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(1);
  expect(screen.getByText('For you now · 1')).toBeTruthy();
  expect(screen.getByText(/Boundary: provider-a cannot supply/)).toBeTruthy();
  rerender(view([question('provider-a')]));
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(1);
  rerender(view([question('provider-b')]));
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(1);
  expect(screen.getByText(/Boundary: provider-b cannot supply/)).toBeTruthy();
  expect(screen.queryByText(/Boundary: provider-a cannot supply/)).toBeNull();
  expect(screen.queryByText('Open first:')).toBeNull();
});

it('adds document links without changing the Needs you question count', () => {
  const client = createAppQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ForYouNow
          rows={[
            {
              ...question('planning'),
              item_id: 'RCP-20',
              documents: [
                { name: 'prototype.html', document_version_id: 'dv_proto1', role: 'prototype' },
                { name: 'spec.md', document_version_id: 'dv_spec1', role: 'spec' },
                { name: 'plan.md', document_version_id: 'dv_plan1', role: 'plan' },
              ],
            },
          ]}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText('For you now · 1')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'Prototype' }).closest('[data-planning-document-links]')
      ?.textContent,
  ).toContain('Open first:');
  expect(screen.getByRole('link', { name: 'Prototype' }).getAttribute('href')).toContain(
    'dv_proto1',
  );
  expect(screen.getByRole('link', { name: 'All documents' }).getAttribute('href')).toBe(
    '/items/RCP-20?tab=planning',
  );
});

it('pins planning forms first and collapses questions from ended runs', () => {
  const client = createAppQueryClient();
  const older = { ...question('older'), item_id: 'GF-25', project: 'GF', older: true };
  const outcome = {
    ...question('outcome'),
    item_id: 'GF-1',
    project: 'GF',
    question_id: 'q_outcome',
    run_id: 'run_live',
    form: {
      ...question('outcome').form!,
      form: { kind: 'confirm_outcomes' as const, outcomes: 'Ship the planned result.' },
    },
  };
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ForYouNow rows={[older, outcome]} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const card = screen.getByTestId('for-you-current');
  expect(card.textContent).toContain('GF');
  expect(card.querySelector('[data-item="GF-1"]')).toBeTruthy();
  expect(card.querySelector('[data-item="GF-25"]')).toBeNull();
  const olderGroup = screen.getByText('Older questions · 1').closest('details');
  expect(olderGroup?.open).toBe(false);
  expect(olderGroup?.querySelector('[data-item="GF-25"]')).toBeTruthy();
  expect(olderGroup?.querySelector('button')?.textContent).toContain('Dismiss');
});

// ---- DKT-659: one entry for all questions of an epic ----

const group = (more: Partial<QuestionGroup> = {}): QuestionGroup => ({
  item_id: 'RCP-1',
  title: 'Meal planning MVP',
  project: 'RCP',
  epic: true,
  needed: [
    {
      id: 'q_1',
      item_id: 'RCP-12',
      text: 'Which provider should handle this operation?',
      asked_by: 'codex',
      asked_at: '2026-12-02T10:00:00.000Z',
      kind: 'plain',
      reach: 'epic',
      needed_reason: null,
    },
    {
      id: 'q_2',
      item_id: 'RCP-12',
      text: 'Should the plan keep last week?',
      asked_by: 'codex',
      asked_at: '2026-12-02T10:01:00.000Z',
      kind: 'rule',
      reach: 'project',
      needed_reason: 'ticket_next',
    },
  ],
  waiting: [],
  discussion: [],
  unsent: 0,
  ...more,
});
const second = (): Extract<ForYouRow, { kind: 'question' }> => ({
  ...question('second'),
  question_id: 'q_2',
  text: 'Should the plan keep last week?',
  asked_at: '2026-12-02T10:01:00.000Z',
});
const shown = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

it('gives each of two questions on one ticket its own row', () => {
  shown(<ForYouNow rows={[question('first'), second()]} />);
  // Before DKT-659 both rows had the key question:RCP-12 and one was dropped.
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(2);
  expect(screen.getByText('For you now · 2')).toBeTruthy();
});

it('shows the questions of one entry as one block that counts each', () => {
  shown(<ForYouNow rows={[question('first'), second()]} entries={[group()]} />);
  const entry = document.querySelector('[data-row="question-entry"]')!;
  expect(entry.getAttribute('data-count')).toBe('2');
  expect(entry.textContent).toContain('2 questions for you');
  expect(entry.textContent).toContain('Which provider should handle this operation?');
  expect(entry.textContent).toContain('Should the plan keep last week?');
  expect(entry.textContent).toContain('Sets a rule');
  expect(entry.textContent).toContain('Needed now');
  expect(screen.getByRole('button', { name: 'Answer the questions on RCP-1' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send these now' })).toBeNull();
  expect(screen.getByText('For you now · 2')).toBeTruthy();
});

it('partly answered: says how many are left and offers Send these now and Continue', () => {
  shown(<ForYouNow rows={[question('first'), second()]} entries={[group({ unsent: 2 })]} />);
  const entry = document.querySelector('[data-row="question-entry"]')!;
  expect(entry.textContent).toContain('2 questions left, 2 answered');
  expect(entry.textContent).toContain(
    'Your 2 answers are saved. The agent gets them together with the rest.',
  );
  expect(screen.getByRole('button', { name: 'Send these now' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Continue the questions on RCP-1' })).toBeTruthy();
});

it('lists what can wait and what is discussed apart, each with its ticket', () => {
  shown(
    <QuestionsApart
      groups={[
        group({
          needed: [],
          waiting: [
            {
              id: 'q_3',
              item_id: 'RCP-1',
              text: 'Which paper sizes must a printed plan fit?',
              asked_by: 'codex',
              asked_at: '2026-12-02T10:02:00.000Z',
              waits_for: { item_id: 'RCP-22', title: 'Share weekly plan link' },
            },
          ],
          discussion: [
            {
              kind: 'question',
              id: 'q_4',
              item_id: 'RCP-17',
              text: 'Should the week stay after a sign-out?',
              started_at: '2026-12-02T10:03:00.000Z',
            },
            {
              kind: 'packet',
              id: 'pkt_1',
              item_id: 'RCP-12',
              text: 'Review of Weekly planner',
              started_at: '2026-12-02T10:04:00.000Z',
            },
          ],
        }),
      ]}
    />,
  );
  expect(screen.getByRole('heading', { name: 'Can wait · 1' })).toBeTruthy();
  expect(
    screen.getByText('Docket asks again when RCP-22 Share weekly plan link is next.'),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Answer now' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'In discussion · 2' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Answer after all' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open review' })).toBeTruthy();
  expect(screen.getAllByRole('link', { name: 'Open the chat' })).toHaveLength(2);
});

it('offers no chat for a question in discussion on a ticket without an epic (DKT-608)', () => {
  shown(
    <QuestionsApart
      groups={[
        group({
          item_id: 'RCP-40',
          title: 'Print a list',
          epic: false,
          needed: [],
          discussion: [
            {
              kind: 'question',
              id: 'q_5',
              item_id: 'RCP-40',
              text: 'Which paper sizes must a printed list fit?',
              started_at: '2026-12-02T10:03:00.000Z',
            },
          ],
        }),
      ]}
    />,
  );
  expect(screen.getByRole('heading', { name: 'In discussion · 1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Answer after all' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Open the chat' })).toBeNull();
});
