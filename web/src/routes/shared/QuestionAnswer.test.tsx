// @vitest-environment jsdom
/**
 * The answer dialog (owner decision 47; UI_SPEC §6.3): the recommendation in
 * two actions, the keyboard, *Something else*, the note and the kept draft.
 * Undo, axe and real focus order are covered in e2e/b57-questions.spec.ts.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { questionSetSchema, type QuestionEntryItem, type QuestionForm } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { QuestionAnswer, RecommendedLine } from './QuestionAnswer';

const form: QuestionForm = {
  context: 'The recipe card has room for one nutrition figure on a phone.',
  why_it_matters: 'People compare recipes by this number.',
  options: [
    {
      label: 'Per 100 g',
      description: 'Show the amount in a fixed weight.',
      consequences: 'Easy to compare, but people must work out their portion.',
    },
    {
      label: 'Per serving',
      description: 'Show the amount in one portion.',
      consequences: 'Easy to read, but portions differ between recipes.',
      recommended: true,
    },
  ],
  recommendation_reason: 'Most people want the amount they actually eat.',
  details: 'Follows dec_01ABC.',
};

let bodies: unknown[] = [];

/**
 * The dialog's read of its question (DKT-656): a set with it, several questions
 * off, as these tests had it. Everything else goes to `answer`.
 */
const question = {
  id: 'q_1',
  version: 1,
  item_id: 'RCP-17',
  item_title: 'Nutrition on recipe cards',
  kind: 'plain',
  state: 'needed',
  needed_reason: null,
  text: 'Should recipe cards show nutrition per serving or per 100 g?',
  form,
  asked_by: 'codex',
  asked_at: '2026-11-23T10:00:00.000Z',
  asker_gone: false,
  reach: 'epic',
  rule: null,
  waits_for: null,
  discussion: null,
  agreed: [],
  replaces: null,
  answer: null,
  closed: null,
  can: {
    answer: true,
    answer_refusal: null,
    only_epic: false,
    recommendation: true,
    later: false,
    discuss: false,
  },
} satisfies QuestionEntryItem;
const readsSet =
  (answer: (url: unknown, init?: RequestInit) => Promise<Response>) =>
  (url: unknown, init?: RequestInit) =>
    String(url).includes('/api/items/RCP-17/questions') && (init?.method ?? 'GET') === 'GET'
      ? Promise.resolve(
          new Response(
            JSON.stringify({
              set: questionSetSchema.parse({
                item_id: 'RCP-17',
                title: 'Nutrition on recipe cards',
                project: 'RCP',
                questions: [question],
                tickets: [],
                can: { several: false, later: false, discuss: false },
                unsent: 0,
                next_ready_at: null,
              }),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        )
      : answer(url, init);

beforeEach(() => {
  bodies = [];
  sessionStorage.clear();
  toasts.reset();
  // user-event's radio arrow keys need CSS.escape, which jsdom doesn't have.
  vi.stubGlobal('CSS', { escape: (s: string) => s.replace(/[^\w-]/g, '\\$&') });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      readsSet(async (_url: unknown, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({
            mutation_id: 'mut_1',
            question: {
              id: 'q_1',
              text: 'Which?',
              asked_at: '2026-11-23T10:00:00.000Z',
              answer: 'Chose: Per serving',
              answered_at: '2026-11-23T10:01:00.000Z',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    ),
  );
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  toasts.reset();
  vi.unstubAllGlobals();
});

function setup(
  f: QuestionForm = form,
  context: { askedAt?: string; linkEvidence?: string[] } = {},
) {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <QuestionAnswer
        itemId="RCP-17"
        questionId="q_1"
        question="Should recipe cards show nutrition per serving or per 100 g?"
        form={f}
        agent="codex"
        {...context}
        buttonLabel="Answer codex on RCP-17"
      />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Answer codex on RCP-17' }));
  return screen.findByRole('dialog');
};

describe('the answer dialog', () => {
  it('supports an external trigger without adding a second Answer button', async () => {
    const onOpenChange = vi.fn();
    const client = createAppQueryClient();
    const renderAnswer = (open: boolean) => (
      <QueryClientProvider client={client}>
        <QuestionAnswer
          itemId="RCP-17"
          questionId="q_1"
          question="Which layout?"
          form={form}
          agent="codex"
          buttonLabel="Answer on RCP-17"
          open={open}
          onOpenChange={onOpenChange}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(renderAnswer(false));
    expect(screen.queryByRole('button', { name: 'Answer on RCP-17' })).toBeNull();
    rerender(renderAnswer(true));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it('shows the whole question, asker, time, recommendation, link check and help', async () => {
    const user = setup(form, {
      askedAt: '2026-12-02T10:00:00.000Z',
      linkEvidence: ['RCP-12 blocks RCP-17'],
    });
    const dialog = within(await open(user));
    expect(
      dialog.getByText('Should recipe cards show nutrition per serving or per 100 g?'),
    ).toBeTruthy();
    expect(dialog.getByText(/codex asked/)).toBeTruthy();
    expect(
      dialog
        .getByText(/codex asked/)
        .querySelector('time')
        ?.getAttribute('dateTime'),
    ).toBe('2026-12-02T10:00:00.000Z');
    expect(dialog.getByText(/Most people want/)).toBeTruthy();
    expect(dialog.getByText('Link check: RCP-12 blocks RCP-17')).toBeTruthy();
    expect(dialog.getByRole('button', { name: /Help/ })).toBeTruthy();
  });
  it('opens a plain-text question with its context and sends the typed answer', async () => {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <QuestionAnswer
          itemId="RCP-17"
          questionId="q_1"
          question="What should change?"
          form={null}
          agent="codex"
          askedAt="2026-12-02T10:00:00.000Z"
          buttonLabel="Answer codex on RCP-17"
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const dialog = within(await open(user));
    expect(dialog.getByText(/codex asked/)).toBeTruthy();
    await user.type(dialog.getByRole('textbox', { name: 'Your answer' }), 'Change the order.');
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies[0]).toMatchObject({ question_id: 'q_1', text: 'Change the order.' }),
    );
  });
  it('restores an edited epic-scoped grant and note after a page reload', async () => {
    const grant = {
      project: 'RCP',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:proposal',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply one reviewed migration.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: '2026-12-10T12:00:00.000Z',
    };
    const grantForm: QuestionForm = {
      ...form,
      options: [
        { label: 'Approve', description: 'Approve.', consequences: 'One use.', recommended: true },
      ],
      proposed_grant: { approve_option: 'Approve', grant },
    };
    let user = setup(grantForm);
    let dialog = within(await open(user));
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    fireEvent.change(dialog.getByRole('combobox', { name: 'Scope' }), {
      target: { value: 'epic' },
    });
    fireEvent.change(dialog.getByRole('textbox', { name: 'Scope ID' }), {
      target: { value: 'RCP-9' },
    });
    fireEvent.change(dialog.getByRole('textbox', { name: 'Exact target' }), {
      target: { value: 'shared-dev:edited' },
    });
    fireEvent.change(dialog.getByLabelText('Add a note (optional)'), {
      target: { value: 'Use the epic grant.' },
    });
    await waitFor(() =>
      expect(
        JSON.parse(sessionStorage.getItem('docket.question-answer.q_1') ?? 'null').grant,
      ).toMatchObject({ scope: { kind: 'epic', id: 'RCP-9' }, target: 'shared-dev:edited' }),
    );
    cleanup();
    user = setup(grantForm);
    dialog = within(await open(user));
    expect(dialog.getByText(/shared-dev:edited/)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    expect(dialog.getByRole<HTMLSelectElement>('combobox', { name: 'Scope' }).value).toBe('epic');
    expect(dialog.getByRole<HTMLInputElement>('textbox', { name: 'Scope ID' }).value).toBe('RCP-9');
    expect(dialog.getByLabelText<HTMLTextAreaElement>('Add a note (optional)').value).toBe(
      'Use the epic grant.',
    );
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies[0]).toMatchObject({
        grant: { scope: { kind: 'epic', id: 'RCP-9' }, target: 'shared-dev:edited' },
        note: 'Use the epic grant.',
      }),
    );
  });

  it('restores an edited grant and note after a page reload', async () => {
    const grant = {
      project: 'RCP',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:gf-354',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply one reviewed migration.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: '2026-12-10T12:00:00.000Z',
    };
    const grantForm: QuestionForm = {
      ...form,
      options: [
        {
          label: 'Approve one apply',
          description: 'Approve.',
          consequences: 'One use.',
          recommended: true,
        },
        { label: 'Do not apply', description: 'Decline.', consequences: 'No grant.' },
      ],
      proposed_grant: { approve_option: 'Approve one apply', grant },
    };
    let user = setup(grantForm);
    let dialog = within(await open(user));
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    await user.clear(dialog.getByRole('textbox', { name: 'Exact target' }));
    await user.type(dialog.getByRole('textbox', { name: 'Exact target' }), 'shared-dev:edited');
    await user.type(dialog.getByLabelText('Add a note (optional)'), 'Use the reviewed change.');
    cleanup();
    user = setup(grantForm);
    dialog = within(await open(user));
    expect(dialog.getByText(/shared-dev:edited/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Edit details' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    expect(dialog.getByRole<HTMLInputElement>('textbox', { name: 'Exact target' }).value).toBe(
      'shared-dev:edited',
    );
    expect(dialog.getByLabelText<HTMLTextAreaElement>('Add a note (optional)').value).toBe(
      'Use the reviewed change.',
    );
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies[0]).toMatchObject({
        grant: { target: 'shared-dev:edited' },
        note: 'Use the reviewed change.',
      }),
    );
    await waitFor(() => expect(sessionStorage.getItem('docket.question-answer.q_1')).toBeNull());
  });

  it('uses an error toast when the server refuses an answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        readsSet(
          async () =>
            new Response(
              JSON.stringify({
                error: { code: 'validation', message: 'Reload this page before retrying.' },
              }),
              { status: 400, headers: { 'content-type': 'application/json' } },
            ),
        ),
      ),
    );
    const user = setup();
    const dialog = within(await open(user));
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(toasts.snapshot()[0]).toMatchObject({
        message: 'Reload this page before retrying. (validation)',
        tone: 'error',
      }),
    );
  });
  it('shows an editable typed grant on approval and sends the edited fields with the one answer', async () => {
    const grant = {
      project: 'RCP',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:gf-354',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply one reviewed migration.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: ['rollback_migration'],
      max_uses: 1,
      expires_at: '2026-12-10T12:00:00.000Z',
    };
    const user = setup({
      ...form,
      options: [
        {
          label: 'Approve one Dev apply',
          description: 'Approve.',
          consequences: 'One use.',
          recommended: true,
        },
        { label: 'Do not apply', description: 'Decline.', consequences: 'No grant.' },
      ],
      gap: {
        kind: 'action',
        operation: grant.operation,
        target: grant.target,
        environment: grant.environment,
        role: grant.role,
        uncovered_field: 'exact_grant',
      },
      proposed_grant: { approve_option: 'Approve one Dev apply', grant },
    });
    const dialog = within(await open(user));
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    expect(
      Array.from(dialog.getByRole('combobox', { name: 'Role' }).querySelectorAll('option')).map(
        (option) => option.value,
      ),
    ).toEqual(['', 'agent']);
    const target = dialog.getByRole<HTMLInputElement>('textbox', { name: 'Exact target' });
    expect(target.value).toBe(grant.target);
    await user.clear(target);
    await user.type(target, 'shared-dev:gf-354-reviewed');
    await user.click(dialog.getByRole('button', { name: 'Add red line' }));
    await user.type(dialog.getByRole('textbox', { name: 'Red line 1 operation' }), 'drop_database');
    await user.type(
      dialog.getByRole('textbox', { name: 'Red line 1 target (optional)' }),
      'tenant|app',
    );
    await user.type(
      dialog.getByRole('textbox', { name: 'Red line 1 environment (optional)' }),
      'dev',
    );
    await user.click(dialog.getByRole('button', { name: 'Add red line' }));
    await user.type(dialog.getByRole('textbox', { name: 'Red line 2 operation' }), 'delete_volume');
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          question_id: 'q_1',
          expected_version: 1,
          option: 'Approve one Dev apply',
          grant: {
            ...grant,
            target: 'shared-dev:gf-354-reviewed',
            red_lines: [
              { operation: 'drop_database', target: 'tenant|app', environment: 'dev' },
              { operation: 'delete_volume' },
            ],
          },
        },
      ]),
    );
  });
  it('summarizes a GF-354 grant with details closed by default', async () => {
    const grant = {
      project: 'GF',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:gf-354',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply one reviewed migration.',
      red_lines: [{ operation: 'drop_database' }],
      delegated_choices: [],
      owner_only_choices: ['rollback_migration'],
      max_uses: 1,
      expires_at: '2026-12-10T12:00:00.000Z',
    };
    const user = setup({
      ...form,
      options: [
        {
          label: 'Approve one Dev apply',
          description: 'Approve.',
          consequences: 'One use.',
          recommended: true,
        },
      ],
      proposed_grant: { approve_option: 'Approve one Dev apply', grant },
    });
    const dialog = within(await open(user));
    const summary = dialog.getByText(/apply migration.*shared-dev:gf-354/i);
    expect(summary.textContent).toMatch(/only in dev.*once.*December 10, 2026/i);
    expect(summary.textContent).toContain('it may never drop database');
    expect(summary.textContent).toContain('you decide: rollback migration');
    const details = dialog.getByRole('button', { name: 'Edit details' });
    expect(details.getAttribute('aria-expanded')).toBe('false');
    expect(dialog.queryByRole('textbox', { name: 'Exact target' })).toBeNull();
    details.focus();
    await user.keyboard('{Enter}');
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(dialog.getByRole('textbox', { name: 'Exact target' })).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(details.getAttribute('aria-expanded')).toBe('false');
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(bodies[0]).toMatchObject({ grant }));
  });
  it('names an exact prod-eu environment without guessing whether it is production', async () => {
    const grant = {
      project: 'GF',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'delete_branch',
      target: 'gf-354-review',
      environment: 'prod-eu',
      role: 'agent',
      required_outcome: 'Remove the reviewed branch.',
      red_lines: [{ operation: 'delete_database', target: 'main', environment: 'prod-eu' }],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: '2026-12-10T12:00:00.000Z',
    };
    const user = setup({
      ...form,
      options: [
        { label: 'Approve', description: 'Approve.', consequences: 'One use.', recommended: true },
      ],
      proposed_grant: { approve_option: 'Approve', grant },
    });
    const dialog = within(await open(user));
    const summary = dialog.getByText(/delete branch on gf-354-review/i);
    expect(summary.textContent).toContain('only in prod-eu');
    expect(summary.textContent).toContain('it may never delete database on main in prod-eu');
    expect(summary.textContent).not.toContain('never in production');
  });
  it('opens Edit details when a proposed grant needs correction', async () => {
    const grant = {
      project: 'GF',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: '',
      environment: 'dev',
      role: 'implementer',
      required_outcome: 'Apply the reviewed migration.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: '2026-12-10T12:00:00.000Z',
    };
    const user = setup({
      ...form,
      options: [
        { label: 'Approve', description: 'Approve.', consequences: 'One use.', recommended: true },
      ],
      proposed_grant: { approve_option: 'Approve', grant },
    });
    const dialog = within(await open(user));
    expect(dialog.queryByRole('textbox', { name: 'Exact target' })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    expect(dialog.getByRole('button', { name: 'Edit details' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(dialog.getByRole('textbox', { name: 'Exact target' })).toBeTruthy();
    expect(dialog.getByRole<HTMLSelectElement>('combobox', { name: 'Role' }).value).toBe('');
    await user.type(dialog.getByRole('textbox', { name: 'Exact target' }), 'shared-dev:gf-354');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Role' }), 'agent');
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(bodies[0]).toMatchObject({ grant: { role: 'agent' } }));
  });
  it('names missing fields in an invalid grant summary', async () => {
    const grant = {
      project: '',
      scope: { kind: 'epic' as const, id: '' },
      descendants: [],
      operation: '',
      target: '',
      environment: '',
      role: '',
      required_outcome: '',
      red_lines: [{ operation: '', target: '', environment: '' }],
      delegated_choices: [],
      owner_only_choices: [''],
      max_uses: 1,
      expires_at: '',
    };
    const user = setup({
      ...form,
      options: [
        { label: 'Approve', description: 'Approve.', consequences: 'One use.', recommended: true },
      ],
      proposed_grant: { approve_option: 'Approve', grant },
    });
    const dialog = within(await open(user));
    const summary = dialog.getByText(/may .* only in/);
    expect(summary.textContent).toContain('may (missing) on (missing) only in (missing)');
    expect(summary.textContent).toContain('for epic (missing)');
    expect(summary.textContent).toContain('until (missing)');
    expect(summary.textContent).toContain('it may never (missing) on (missing) in (missing)');
    expect(summary.textContent).toContain('you decide: (missing)');
  });
  it('warns when the owner widens scope, uses and expiry without blocking the answer', async () => {
    const grant = {
      project: 'RCP',
      scope: { kind: 'item' as const, id: 'RCP-17' },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:gf-354',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply one reviewed migration.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const user = setup({
      ...form,
      options: [
        {
          label: 'Approve one Dev apply',
          description: 'Approve.',
          consequences: 'One use.',
          recommended: true,
        },
        { label: 'Do not apply', description: 'Decline.', consequences: 'No grant.' },
      ],
      proposed_grant: { approve_option: 'Approve one Dev apply', grant },
    });
    const dialog = within(await open(user));
    expect(dialog.queryByRole('alert')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Scope' }), 'project');
    await user.clear(dialog.getByRole('spinbutton', { name: 'Use limit' }));
    await user.type(dialog.getByRole('spinbutton', { name: 'Use limit' }), '2');
    const expiry = new Date(Date.now() + 31 * 86_400_000).toISOString();
    await user.clear(dialog.getByRole('textbox', { name: 'Expires (ISO date and time)' }));
    await user.type(dialog.getByRole('textbox', { name: 'Expires (ISO date and time)' }), expiry);
    expect(dialog.getByRole('alert').textContent).toContain('scope extends beyond this item');
    expect(dialog.getByRole('alert').textContent).toContain('more than one use');
    expect(dialog.getByRole('alert').textContent).toContain('expiry is more than 30 days away');
    await user.click(dialog.getByRole('button', { name: 'Edit details' }));
    expect(dialog.getByRole('button', { name: 'Edit details' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(dialog.getByRole('alert').textContent).toContain('more than one use');
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          question_id: 'q_1',
          expected_version: 1,
          option: 'Approve one Dev apply',
          grant: {
            ...grant,
            scope: { kind: 'project', id: null },
            max_uses: 2,
            expires_at: expiry,
          },
        },
      ]),
    );
  });
  it('shows the re-approval changed lines and links both full versions', async () => {
    const user = setup({
      ...form,
      form: {
        kind: 'approve_planning_set',
        documents: [
          { name: 'spec.md', document_version_id: 'dv_current' },
          { name: 'plan.md', document_version_id: 'dv_plan' },
        ],
        diff: 'spec.md:\n- Old rule\n+ New rule',
        full_versions: [
          { name: 'spec.md approved', url: '/api/documents/dv_approved/content' },
          { name: 'spec.md current', url: '/api/documents/dv_current/content' },
        ],
      },
    });
    const dialog = within(await open(user));
    expect(dialog.getByText(/Old rule/).textContent).toContain('New rule');
    expect(dialog.getByRole('link', { name: 'spec.md approved' }).getAttribute('href')).toBe(
      '/documents/dv_approved/view?name=spec.md',
    );
    expect(dialog.getByRole('link', { name: 'spec.md current' }).getAttribute('href')).toBe(
      '/documents/dv_current/view?name=spec.md',
    );
  });
  const outcomesForm = (
    outcomes: NonNullable<QuestionForm['form']> & { kind: 'confirm_outcomes' },
  ) =>
    ({
      ...form,
      options: [
        { ...form.options[0]!, label: 'Confirm outcomes', recommended: true },
        { ...form.options[1]!, label: 'Request changes', recommended: undefined },
      ],
      form: outcomes,
    }) as QuestionForm;
  it('shows each outcome with where it applies, and the agreed rules apart below (DKT-648)', async () => {
    const user = setup(
      outcomesForm({
        kind: 'confirm_outcomes',
        outcomes: [
          { text: 'You can send a list to anyone.', reach: 'epic' },
          { text: 'Ticked-off items move to the bottom.', reach: 'ticket', ticket: 'RCP-15' },
          {
            text: 'Deleted things are kept for 30 days.',
            reach: 'project',
            question: 'q_9',
            decided_at: '2026-12-14T14:06:00.000Z',
          },
        ],
      }),
    );
    const dialog = within(await open(user));
    const [outcomes, rules] = dialog.getAllByRole('list');
    expect(
      within(outcomes!)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'You can send a list to anyone. Applies to this epic only',
      'Ticked-off items move to the bottom. Applies to RCP-15 only',
    ]);
    const heading = dialog.getByText('Rules you already agreed to on the way');
    // Apart, and below the outcomes.
    expect(
      outcomes!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(heading.compareDocumentPosition(rules!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rule = within(rules!).getByRole('listitem');
    expect(rule.textContent).toContain(
      'Deleted things are kept for 30 days. Rule for everything in RCP',
    );
    expect(rule.textContent).toContain('You decided this in its own question at');
    expect(rule.textContent).toContain('Confirming the outcomes doesn’t change it.');
    expect(rule.querySelector('time')?.getAttribute('dateTime')).toBe('2026-12-14T14:06:00.000Z');
  });
  it('shows what changed at an outcome since it was asked, with its reach now', async () => {
    const user = setup(
      outcomesForm({
        kind: 'confirm_outcomes',
        outcomes: [
          { text: 'You can send a list to anyone.', reach: 'epic' },
          {
            text: 'Deleted things are kept for 30 days.',
            reach: 'epic',
            question: 'q_9',
            changed:
              'You answered its rule question for this epic only, so it applies to this epic now.',
          },
        ],
      }),
    );
    const dialog = within(await open(user));
    const items = within(dialog.getByRole('list')).getAllByRole('listitem');
    expect(items[1]!.textContent).toContain(
      'Deleted things are kept for 30 days. Applies to this epic only',
    );
    expect(items[1]!.textContent).toContain(
      'Changed since you were asked: You answered its rule question for this epic only, so it applies to this epic now.',
    );
    expect(dialog.queryByText('Rules you already agreed to on the way')).toBeNull();
  });
  describe('outcomes that changed since the agent asked', () => {
    const narrowed =
      'You answered its rule question for this epic only, so it applies to this epic now.';
    const unavailable =
      'These outcomes changed since the agent asked. Request changes so the agent asks again.';
    const reason = `These outcomes changed since the agent asked.\nOutcome 2: ${narrowed}`;
    const outcomes = (changed?: string) =>
      outcomesForm({
        kind: 'confirm_outcomes',
        outcomes: [
          { text: 'You can send a list to anyone.', reach: 'epic' },
          changed
            ? { text: 'Deleted things are kept for 30 days.', reach: 'epic', changed }
            : { text: 'Deleted things are kept for 30 days.', reach: 'project', question: 'q_9' },
        ],
      });
    const noteBox = (dialog: ReturnType<typeof within>) =>
      dialog.getByRole('textbox', { name: 'Add a note (optional)' }) as HTMLTextAreaElement;

    it('offers no Confirm: Request changes is suggested, not recommended, with why written', async () => {
      // As Docket reads it: the agent's form, Confirm still its recommendation.
      const user = setup(outcomes(narrowed));
      const dialog = within(await open(user));
      const confirm = dialog.getByRole<HTMLInputElement>('radio', { name: /^Confirm outcomes/ });
      expect(confirm.disabled).toBe(true);
      expect(confirm.closest('label')!.textContent).toContain(`Not available: ${unavailable}`);
      const change = dialog.getByRole<HTMLInputElement>('radio', { name: /^Request changes/ });
      expect(change.checked).toBe(true);
      expect(change.closest('label')!.textContent).toContain(
        'Suggested because the outcomes changed',
      );
      expect(change.closest('label')!.textContent).not.toContain('Recommended');
      expect(noteBox(dialog).value).toBe(reason);
      await user.click(dialog.getByRole('button', { name: 'Send answer' }));
      await waitFor(() => expect(bodies.length).toBe(1));
      expect(bodies[0]).toMatchObject({ option: 'Request changes', note: reason });
    });

    it('a kept Confirm is dropped with a notice; the words stay, the reason goes first', async () => {
      // Confirm picked, and words written, while the outcomes were as asked.
      let user = setup(outcomes());
      let dialog = within(await open(user));
      expect(
        dialog.getByRole<HTMLInputElement>('radio', { name: /^Confirm outcomes/ }).checked,
      ).toBe(true);
      await user.type(noteBox(dialog), 'Looks right to me.');
      await user.click(dialog.getByRole('button', { name: 'Cancel' }));
      cleanup();
      // A reach changed since; the owner opens it again.
      user = setup(outcomes(narrowed));
      dialog = within(await open(user));
      const confirm = dialog.getByRole<HTMLInputElement>('radio', { name: /^Confirm outcomes/ });
      expect(confirm.checked).toBe(false);
      expect(confirm.disabled).toBe(true);
      expect(noteBox(dialog).value).toBe(`${reason}\n\nLooks right to me.`);
      const notice = dialog.getByRole('status');
      expect(notice.textContent).toContain(
        'These outcomes changed since you picked Confirm outcomes',
      );
      expect(notice.textContent).toContain('What you wrote is still here');
    });
  });
  it('shows outcomes in the old form, one text, as applying to the epic (FR-034)', async () => {
    const user = setup(
      outcomesForm({
        kind: 'confirm_outcomes',
        outcomes: 'Share a list.\nKeep it when its maker leaves.',
      }),
    );
    const dialog = within(await open(user));
    // The outcomes' own reach, beside the question's (read from Docket).
    expect(dialog.getByText(/Keep it when its maker leaves/).nextElementSibling?.textContent).toBe(
      'Applies to this epic only',
    );
    expect(dialog.queryByText('Rules you already agreed to on the way')).toBeNull();
  });
  it('locks its fields while the answer is sent, and opens them again when that fails', async () => {
    let end = (_: Response) => {};
    const answered = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        readsSet((_url: unknown, init?: RequestInit) => {
          if (init?.method !== 'POST')
            return Promise.resolve(
              new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
            );
          answered();
          return new Promise<Response>((resolve) => {
            end = resolve;
          });
        }),
      ),
    );
    const user = setup();
    const dialog = within(await open(user));
    const note = dialog.getByLabelText<HTMLTextAreaElement>('Add a note (optional)');
    await user.type(note, 'Tell people.');
    fireEvent.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(answered).toHaveBeenCalledTimes(1));
    expect(note.readOnly).toBe(true);
    fireEvent.change(note, { target: { value: 'Tell people. And me.' } });
    expect(note.value).toBe('Tell people.');
    const other = dialog.getByRole<HTMLInputElement>('radio', { name: /Per 100 g/ });
    expect(other.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(other);
    expect(other.checked).toBe(false);
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: /Per serving/ }).checked).toBe(true);

    await act(async () => {
      end(
        new Response(JSON.stringify({ code: 'conflict', message: 'Try again.' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve));
    });
    await waitFor(() => expect(note.readOnly).toBe(false));
    expect(other.getAttribute('aria-disabled')).toBeNull();
    fireEvent.change(note, { target: { value: 'Tell people. And me.' } });
    expect(note.value).toBe('Tell people. And me.');
  });
  it('shows the typed uncovered boundary before the owner sends an answer', async () => {
    const user = setup({
      ...form,
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'release timing',
        boundary: 'The recorded plan does not set a date.',
      },
    });
    const dialog = within(await open(user));
    expect(dialog.getByText(/Uncovered choice: release timing/).textContent).toContain(
      'The recorded plan does not set a date.',
    );
    expect(
      dialog.getByText(/Easy to compare, but people must work out their portion/),
    ).toBeTruthy();
  });
  it('shows the background, why it matters, each option and what happens', async () => {
    const user = setup();
    const dialog = within(await open(user));
    expect(
      dialog.getByRole('heading', {
        name: 'Should recipe cards show nutrition per serving or per 100 g?',
      }),
    ).toBeTruthy();
    expect(dialog.getByText('Background')).toBeTruthy();
    expect(dialog.getByText(form.context)).toBeTruthy();
    expect(dialog.getByText('Why this matters')).toBeTruthy();
    expect(dialog.getAllByText('If you choose this:')).toHaveLength(2);
    expect(dialog.getByText(form.recommendation_reason)).toBeTruthy();
    expect(dialog.getByRole('radio', { name: /Something else/ })).toBeTruthy();
  });

  it('picks the recommendation in two actions', async () => {
    const user = setup();
    const dialog = within(await open(user));
    const recommended = dialog.getByRole<HTMLInputElement>('radio', { name: /Per serving/ });
    expect(recommended.checked).toBe(true);
    expect(document.activeElement).toBe(recommended);
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies).toEqual([{ question_id: 'q_1', expected_version: 1, option: 'Per serving' }]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('moves between options with the arrow keys and sends a note', async () => {
    const user = setup();
    const dialog = within(await open(user));
    await user.keyboard('{ArrowUp}');
    const other = dialog.getByRole<HTMLInputElement>('radio', { name: /Per 100 g/ });
    expect(other.checked).toBe(true);
    await user.type(dialog.getByLabelText('Add a note (optional)'), 'Add a footnote.');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() =>
      expect(bodies).toEqual([
        { question_id: 'q_1', expected_version: 1, option: 'Per 100 g', note: 'Add a footnote.' },
      ]),
    );
  });

  it('Something else needs text, then sends it as a free-text answer', async () => {
    const user = setup();
    const dialog = within(await open(user));
    await user.click(dialog.getByRole('radio', { name: /Something else/ }));
    expect(dialog.queryByLabelText('Add a note (optional)')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    expect(bodies).toEqual([]);
    expect(document.activeElement).toBe(dialog.getByLabelText('Your answer'));
    await user.type(dialog.getByLabelText('Your answer'), 'Show both on the detail page.');
    await user.click(dialog.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        { question_id: 'q_1', expected_version: 1, text: 'Show both on the detail page.' },
      ]),
    );
  });

  it('keeps technical details collapsed', async () => {
    const user = setup();
    const dialog = await open(user);
    const details = dialog.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(within(dialog).getByText('Technical details')).toBeTruthy();
    await user.click(within(dialog).getByText('Technical details'));
    expect(details.open).toBe(true);
  });

  it('has no details section when there are none', async () => {
    const user = setup({ ...form, details: null });
    const dialog = await open(user);
    expect(dialog.querySelector('details')).toBeNull();
  });

  it('Esc closes, focus returns to Answer, and the draft is kept', async () => {
    const user = setup();
    let dialog = within(await open(user));
    await user.type(dialog.getByLabelText('Add a note (optional)'), 'Half a thought');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    const button = screen.getByRole('button', { name: 'Answer codex on RCP-17' });
    expect(document.activeElement).toBe(button);
    dialog = within(await open(user));
    expect(dialog.getByLabelText<HTMLTextAreaElement>('Add a note (optional)').value).toBe(
      'Half a thought',
    );
  });
});

describe('RecommendedLine', () => {
  it('names the recommended option', () => {
    render(<RecommendedLine form={form} />);
    expect(screen.getByText('Recommended')).toBeTruthy();
    expect(screen.getByText(/Per serving/)).toBeTruthy();
  });

  it('shows only a validated typed uncovered boundary and every option consequence', () => {
    const typed: QuestionForm = {
      ...form,
      gap: {
        kind: 'action',
        operation: 'deploy',
        target: 'service',
        environment: 'dev',
        role: 'implementer',
        uncovered_field: 'use limit',
      },
    };
    render(<RecommendedLine form={typed} />);
    expect(screen.getByText(/Uncovered field: use limit/).textContent).toContain(
      'deploy on service in dev as implementer',
    );
    const options = screen.getByRole('list', { name: 'Option effects and downsides' });
    expect(options.querySelectorAll('li')).toHaveLength(2);
    expect(options.textContent).toContain('people must work out their portion');
    expect(options.textContent).toContain('portions differ between recipes');
  });
});
