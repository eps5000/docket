// @vitest-environment jsdom
/**
 * DKT-78 (DKT-60 FR-207, FR-208; UI_SPEC §6.7d): the onboarding card's
 * Workflow kit. It shows the mode with its signals, the notes against
 * Docket's default, the constitution and paragraph with their fill-ins, the
 * role guidance and the install target. *Treat as existing* switches the mode
 * before approval (sent with the approval); after approval there is no
 * switch. *Approve and install* opens the install dialog prefilled with the
 * seeds, which the install sends; *Approve without installing* doesn't open it.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnboardingSession } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { ShellStateProvider } from '../../app/ShellState';
import { toasts } from '../../lib/undo';
import { WORKFLOW_STARTER } from '../agent-files/WorkflowNotes';
import { OnboardingReviews, fillIns, modeLine } from './OnboardingReviews';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const CONSTITUTION = '# New Constitution\n\n## Mission\n\n<fill in>\n\n- Private data: <fill in>\n';
const PARAGRAPH = '**New**: a test project.';
const SEEDS = {
  constitution: { path: 'docs/CONSTITUTION.md', content: CONSTITUTION.trim() },
  agents_paragraph: { content: PARAGRAPH },
};

const session = (kit: Partial<NonNullable<OnboardingSession['kit']>> = {}): OnboardingSession => ({
  id: 'onb_1',
  project: 'NEW',
  project_name: 'New App',
  started_by: 'claude · w1',
  run_id: null,
  state: 'ready_for_review',
  summary: 'Set up.',
  questions: [],
  changes: { created: 2, enriched: 0, documents: 2, decisions: 0, proposals: 1 },
  workflow_proposal_id: 'afp_1',
  kit: {
    mode: 'fresh',
    signals: [],
    constitution_path: 'docs/CONSTITUTION.md',
    constitution_document_id: 'doc_c',
    paragraph_document_id: 'doc_p',
    reconciliation_item_id: null,
    approved_at: null,
    ...kit,
  },
  started_at: '2026-11-30T09:00:00.000Z',
  finished_at: '2026-11-30T09:30:00.000Z',
  reviewed_at: null,
});

const calls: { method: string; path: string; body: unknown }[] = [];
const posted = (path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

beforeEach(() => {
  toasts.reset();
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = decodeURIComponent(String(url).split('?')[0]!);
      const method = init?.method ?? 'GET';
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path === '/api/onboarding/onb_1/kit') {
        return json(200, {
          mutation_id: 'mut_1',
          session: session({ approved_at: '2026-11-30T10:00:00.000Z' }),
          install: { project: 'NEW', seeds: SEEDS },
          reconciliation_item_id: null,
        });
      }
      if (path === '/api/installs' && method === 'POST') {
        return json(200, {
          install_id: 'ins_1',
          clients: [{ client: 'claude', install_id: 'ins_1', files: [] }],
          command: { bash: 'curl …', powershell: 'iwr …' },
          check_command: { bash: 'x', powershell: 'y' },
          expires_at: '2026-11-30T10:10:00.000Z',
        });
      }
      if (path === '/api/agent-files/template:workflow') {
        return json(200, {
          key: 'template:workflow',
          effective_layer: 'bundled',
          layers: { bundled: { versions: [{ content: WORKFLOW_STARTER }] } },
        });
      }
      if (path === '/api/agent-files/agents_block') {
        return json(200, {
          key: 'agents_block',
          effective_layer: 'bundled',
          layers: { bundled: { versions: [{ content: '# Agent instructions' }] } },
        });
      }
      if (path === '/api/projects/NEW/workflow') {
        return json(200, { project: 'NEW', content_md: '# Workflow', versions: [] });
      }
      if (path === '/api/agent-file-proposals') {
        return json(200, {
          proposals: [
            {
              id: 'afp_1',
              content: `${WORKFLOW_STARTER}\n- Checks: pnpm test\n- Branches: main\n`,
              state: 'pending',
            },
          ],
        });
      }
      if (path === '/api/agent-files') {
        return json(200, {
          project: 'NEW',
          files: [
            { key: 'skill:docket-worker' },
            { key: 'skill:docket-worker--waiting' },
            { key: 'skill:docket-producer' },
            { key: 'agents_block' },
          ],
        });
      }
      if (path === '/api/install-state') {
        return json(200, {
          project: 'NEW',
          target_kind: 'repo',
          clients: [],
          defaults: ['claude'],
        });
      }
      if (path === '/api/installs') return json(200, { installs: [] });
      if (path === '/api/documents/doc_c/content') return new Response(CONSTITUTION.trim());
      if (path === '/api/documents/doc_p/content') return new Response(PARAGRAPH);
      return json(404, { code: 'not_found', message: 'Not in this test.' });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrap(s: OnboardingSession) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ShellStateProvider>
        <MemoryRouter>
          <OnboardingReviews sessions={[s]} />
        </MemoryRouter>
      </ShellStateProvider>
    </QueryClientProvider>,
  );
}
const kit = () => within(document.querySelector('[data-onb-kit]') as HTMLElement);

describe('the Workflow kit section', () => {
  it('shows the mode, the notes against the default, fill-ins, role guidance and the install target', async () => {
    const user = userEvent.setup();
    wrap(session());
    expect(kit().getByText('Fresh project: no workflow material found.')).toBeTruthy();
    expect(
      await kit().findByRole('heading', { name: /Workflow kit · based on Docket default 1\.1/ }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('[data-kit-part="notes"]')!.textContent).toContain(
        'Docket default 1.1 + 3 project lines',
      ),
    );
    await user.click(kit().getByRole('button', { name: 'Show changes' }));
    expect(kit().getByRole('region', { name: /Proposed notes against/ })).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('[data-kit-fills="constitution"]')!.textContent).toBe(
        '2 to fill in: Mission, Private data',
      ),
    );
    expect(document.querySelector('[data-kit-part="constitution"]')!.textContent).toContain(
      'docs/CONSTITUTION.md',
    );
    await waitFor(() =>
      expect(document.querySelector('[data-kit-part="roles"]')!.textContent).toContain(
        'Docket’s default roles and 2 skills',
      ),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-kit-part="install"]')!.textContent).toBe(
        'the repo folder you choose next · Claude Code',
      ),
    );
    await user.click(
      within(document.querySelector('[data-kit-part="paragraph"]') as HTMLElement).getByRole(
        'button',
        { name: 'Preview' },
      ),
    );
    expect(screen.getByLabelText('The proposed paragraph').textContent).toBe(PARAGRAPH);
  });

  it('Approve and install sends the switch and edits, then opens the install dialog prefilled with the seeds', async () => {
    const user = userEvent.setup();
    wrap(session());
    await user.click(kit().getByRole('button', { name: 'Treat as existing' }));
    expect(
      kit().getByText(/creates the reconciliation ticket and adds the Transition section/),
    ).toBeTruthy();
    expect(kit().getByRole('button', { name: 'Treat as fresh' })).toBeTruthy();
    const para = within(document.querySelector('[data-kit-part="paragraph"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-kit-fills="constitution"]')).toBeTruthy(),
    );
    await user.click(para.getByRole('button', { name: 'Edit' }));
    const box = screen.getByLabelText('Edit the proposed paragraph');
    await user.clear(box);
    await user.type(box, 'Edited.');
    await user.click(kit().getByRole('button', { name: 'Approve and install' }));
    await waitFor(() => expect(posted('/api/onboarding/onb_1/kit')).toHaveLength(1));
    expect(posted('/api/onboarding/onb_1/kit')[0]!.body).toEqual({
      mode: 'existing',
      agents_paragraph: 'Edited.',
    });
    const dialog = await screen.findByRole('dialog', { name: /Install into New App’s repo/ });
    expect(within(dialog).getByText(/From the approved kit, once:/).textContent).toContain(
      'docs/CONSTITUTION.md',
    );
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Create the command' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Create the command' }));
    await waitFor(() => expect(posted('/api/installs')).toHaveLength(1));
    expect(posted('/api/installs')[0]!.body).toMatchObject({ project: 'NEW', seeds: SEEDS });
  });

  it('Approve without installing doesn’t open the dialog; an approved kit has no switch', async () => {
    const user = userEvent.setup();
    const { unmount } = wrap(session());
    await user.click(kit().getByRole('button', { name: 'Approve without installing' }));
    await waitFor(() => expect(posted('/api/onboarding/onb_1/kit')).toHaveLength(1));
    expect(posted('/api/onboarding/onb_1/kit')[0]!.body).toEqual({});
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    wrap(session({ approved_at: '2026-11-30T10:00:00.000Z' }));
    await waitFor(() =>
      expect(document.querySelector('[data-kit-part="notes"]')!.textContent).toContain(
        '3 project lines',
      ),
    );
    expect(kit().queryByRole('button', { name: /Treat as/ })).toBeNull();
    expect(kit().queryByRole('button', { name: 'Approve and install' })).toBeNull();
    expect(
      within(document.querySelector('[data-kit-part="notes"]') as HTMLElement).queryByRole('link', {
        name: 'Edit',
      }),
    ).toBeNull();
    expect(document.querySelector('[data-kit-approved]')!.textContent).toMatch(
      /You approved the kit on .* \(fresh project\)/,
    );
  });

  it('a session without a kit keeps the old notes line; Mark reviewed stays its own action', () => {
    wrap({ ...session(), kit: undefined });
    expect(document.querySelector('[data-onb-kit]')).toBeNull();
    expect(screen.getByText(/Workflow notes proposed/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark reviewed' })).toBeTruthy();
  });
});

describe('helpers', () => {
  it('lists fill-ins by label or heading, and says the mode with its signals', () => {
    expect(
      fillIns('# A\n\n## Mission\n\n<fill in>\n- **Private data**: <fill in: yes or no>\n'),
    ).toEqual(['Mission', 'Private data']);
    expect(
      modeLine(
        { ...session().kit!, signals: [{ kind: 'constitution', path: 'CONSTITUTION.md' }] },
        'existing',
      ),
    ).toBe('Existing project: found constitution (CONSTITUTION.md).');
  });
});
