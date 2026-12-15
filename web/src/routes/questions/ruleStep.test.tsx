// @vitest-environment jsdom
/**
 * How far an answer reaches, and a rule's own step (DKT-653, epic DKT-306;
 * UI_SPEC §6.3, questions window). Keyboard, axe and the size of the window are in
 * e2e/dkt306-rule-step.spec.ts. All content is synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  questionSetSchema,
  saveAnswerBody,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionReach,
} from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { toasts } from '../../lib/undo';
import { QuestionWindowHost } from './QuestionWindowHost';
import { ReachLine } from './ReachLine';
import { closeQuestionWindow, openQuestionWindow } from './openQuestions';

const form: QuestionForm = {
  context: 'Deleted lists are gone at once today.',
  why_it_matters: 'People ask for lists back after deleting them.',
  options: [
    {
      label: 'Keep for 30 days',
      description: 'Anything deleted can be restored for 30 days.',
      consequences: 'A Restore page lists what was deleted.',
      recommended: true,
    },
    { label: 'Gone at once', description: 'As today.', consequences: 'Nothing changes.' },
  ],
  recommendation_reason: 'One rule for everything avoids two behaviours.',
  details: null,
};
const RULE = 'Anything a person deletes can be restored for 30 days.';
const rule = (more: Partial<QuestionEntryItem> = {}): QuestionEntryItem => ({
  id: 'q_rule',
  version: 1,
  item_id: 'RCP-12',
  item_title: 'Share a shopping list',
  kind: 'rule',
  state: 'needed',
  needed_reason: null,
  text: 'Should everything people delete be kept for 30 days?',
  form,
  asked_by: 'codex',
  asked_at: '2026-12-14T10:00:00.000Z',
  asker_gone: false,
  reach: 'project',
  rule: {
    text: RULE,
    affected: [
      { item_id: 'RCP-12', title: 'Share a shopping list', project: 'RCP', status: 'progress' },
      { item_id: 'RCP-30', title: 'Meal plans', project: 'RCP', status: 'planning' },
    ],
    replaces: { kind: 'decision', id: 'dec_1', text: 'Deleted recipes are gone at once' },
  },
  waits_for: null,
  discussion: null,
  agreed: [],
  replaces: null,
  answer: null,
  closed: null,
  can: {
    answer: true,
    answer_refusal: null,
    only_epic: true,
    recommendation: false,
    later: false,
    discuss: false,
  },
  ...more,
});

let saves: Record<string, unknown>[] = [];
let client: ReturnType<typeof createAppQueryClient>;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  saves = [];
  toasts.reset();
  sessionStorage.clear();
  client = createAppQueryClient();
  client.setQueryData(queryKeys.bootstrap(), {
    projects: [{ key: 'RCP', name: 'Sample · Recipe App', short_name: 'Recipe App' }],
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      if (/\/answer$/.test(url.pathname)) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        saveAnswerBody.parse(body);
        saves.push(body);
        return json({ mutation_id: 'mut_1', set: setOf() });
      }
      return json({ error: { code: 'not_found', message: 'Not here.' } }, 404);
    }),
  );
});
afterEach(() => {
  act(() => closeQuestionWindow());
  cleanup();
  vi.unstubAllGlobals();
});

const setOf = (...questions: QuestionEntryItem[]) =>
  questionSetSchema.parse({
    item_id: 'RCP-12',
    title: 'Share a shopping list',
    project: 'RCP',
    questions,
    tickets: [],
    can: { several: true, later: false, discuss: false },
    unsent: 0,
    next_ready_at: null,
  });
const shell = (children: React.ReactNode) =>
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
async function openOn(question: QuestionEntryItem) {
  shell(<QuestionWindowHost />);
  act(() => openQuestionWindow(setOf(question)));
  return screen.findByRole('heading', { level: 3, name: question.text });
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const reachGroup = () => screen.queryByRole('group', { name: 'How far should your answer reach?' });

describe('the reach line', () => {
  const line = (reach: QuestionReach | null) => {
    const { container } = shell(<ReachLine reach={reach} ticketId="RCP-12" />);
    const text = [...container.querySelectorAll('.chip:not(.qw-reach-narrowed), .qw-reach-note')]
      .map((e) => e.textContent)
      .join(' | ');
    cleanup();
    return text;
  };

  it('says this ticket, this epic, the project or every project, in plain words', () => {
    expect(line('ticket')).toBe('Applies to this ticket only');
    expect(line('epic')).toBe('Applies to this epic only');
    expect(line('project')).toBe('Sets a rule for everything in Recipe App');
    expect(line('all')).toBe('Sets a rule for every project');
  });

  it('says that an older question has no reach recorded, and where its answer is kept', () => {
    expect(line(null)).toBe(
      'Reach not recorded | The agent asked this before Docket recorded how far an answer reaches. Your answer is kept on RCP-12.',
    );
  });
});

describe('a rule', () => {
  it('shows the rule, the epics it affects and what it replaces before the question', async () => {
    const heading = await openOn(rule());
    const notice = screen.getByText('This sets a rule for everything in Recipe App').parentElement!;
    // Before the question and its choices.
    expect(notice.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.textContent).toContain(`The rule: ${RULE}`);
    expect(
      within(notice)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '2 epics being planned or built now: RCP-12 Share a shopping list, RCP-30 Meal plans',
      'Every later ticket in Recipe App',
    ]);
    expect(notice.textContent).toContain('It replaces: “Deleted recipes are gone at once”');
  });

  it('names a rule question it replaces, a new rule and a rule for every project', async () => {
    await openOn(
      rule({
        reach: 'all',
        rule: {
          text: RULE,
          affected: [],
          replaces: { kind: 'question', id: 'q_old', text: 'Deleted things stay 7 days.' },
        },
      }),
    );
    const notice = screen.getByText('This sets a rule for every project').parentElement!;
    expect(
      within(notice)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['No epic is being planned or built now.', 'Every later ticket in every project']);
    expect(notice.textContent).toContain(
      'It replaces: “Deleted things stay 7 days.”, a rule that is still being asked',
    );
    expect(
      within(reachGroup()!)
        .getAllByRole('radio')
        .map((r) => r.parentElement!.textContent),
    ).toEqual(['Every project', 'Only this epic']);
    act(() => closeQuestionWindow());
    cleanup();
    await openOn(rule({ rule: { text: RULE, affected: [], replaces: null } }));
    expect(screen.getByText(/^It replaces:/).parentElement!.textContent).toBe(
      'It replaces: No earlier decision. The rule is new.',
    );
  });

  it('picks nothing, and takes two presses: a choice, then save', async () => {
    await openOn(rule());
    const choices = within(screen.getByRole('group', { name: 'Your choice' }));
    expect(choices.getAllByRole<HTMLInputElement>('radio').some((r) => r.checked)).toBe(false);
    // The reach as asked is the one picked.
    expect(
      within(reachGroup()!).getByRole<HTMLInputElement>('radio', {
        name: 'Everything in Recipe App',
      }).checked,
    ).toBe(true);
    press('Send answer');
    expect(toasts.snapshot().at(-1)?.message).toBe('Pick one of the choices first.');
    expect(saves).toEqual([]);
    fireEvent.click(choices.getByRole('radio', { name: /^Keep for 30 days/ }));
    press('Send answer');
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({ expected_version: 1, option: 'Keep for 30 days' });
  });

  it('Only this epic saves the same answer for the epic, and the step says it sets no rule', async () => {
    const { container } = shell(<QuestionWindowHost />);
    act(() => openQuestionWindow(setOf(rule())));
    await screen.findByRole('heading', { level: 3, name: rule().text });
    fireEvent.click(screen.getByRole('radio', { name: /^Keep for 30 days/ }));
    fireEvent.click(within(reachGroup()!).getByRole('radio', { name: 'Only this epic' }));
    expect(screen.queryByText(/^This sets a rule/)).toBeNull();
    const limited = screen.getByText('You limited this to this epic').parentElement!;
    expect(limited.textContent).toContain('It sets no rule. Other epics keep what they do today.');
    // rule.css shows "Applies to this epic only" in the meta line instead of "Sets a rule".
    expect(
      container.ownerDocument.querySelector('.qw-rule-step.narrowed .qw-reach-narrowed'),
    ).not.toBeNull();
    // Back to the rule, and on again.
    fireEvent.click(within(reachGroup()!).getByRole('radio', { name: 'Everything in Recipe App' }));
    expect(screen.getByText('This sets a rule for everything in Recipe App')).toBeTruthy();
    fireEvent.click(within(reachGroup()!).getByRole('radio', { name: 'Only this epic' }));
    press('Send answer');
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({ expected_version: 1, option: 'Keep for 30 days', reach: 'epic' });
  });

  it('offers Only this epic only where Docket does', async () => {
    await openOn(rule({ can: { ...rule().can, only_epic: false } }));
    expect(reachGroup()).toBeNull();
    expect(screen.getByText('This sets a rule for everything in Recipe App')).toBeTruthy();
  });
});
