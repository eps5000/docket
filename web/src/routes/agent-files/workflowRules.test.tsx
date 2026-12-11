// @vitest-environment jsdom
/**
 * DKT-60 FR-103, FR-105: the Workflow notes editor shows the `rules:` line
 * `get_context` prints (the switches and their source, or "none · owner-only
 * defaults apply"), with any line Docket can't read; the install dialog warns
 * when the project has no Workflow notes, without blocking the install.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RULES_NONE, type Workflow } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { InstallDialog } from './AgentInstall';
import { WORKFLOW_STARTER, WorkflowNotes, workflowRules } from './WorkflowNotes';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const notes = (content_md: string, version_no: number): Workflow => ({
  project: 'RCP',
  version_no,
  content_md,
  versions:
    version_no === 0
      ? []
      : [
          {
            id: `wf_${version_no}`,
            version_no,
            content_md,
            author: 'owner',
            note: null,
            created_at: '2026-11-29T10:00:00.000Z',
          },
        ],
});

let workflow: Workflow = notes('', 0);

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const route = String(url).split('?')[0];
      if (route === '/api/projects/RCP/workflow') return json(200, workflow);
      return json(404, { code: 'not_found', message: 'Not in this test.' });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderIn(node: React.ReactNode) {
  const qc = createAppQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the rules line (FR-103)', () => {
  it('uses the words get_context prints after rules:', () => {
    expect(workflowRules(notes('', 0)).text).toBe(RULES_NONE);
    expect(workflowRules(notes('  \n', 2)).text).toBe('none · owner-only defaults apply');
    expect(workflowRules(notes(WORKFLOW_STARTER, 3)).text).toBe(
      'Workflow notes v3 · Ready by producer · solo off · epic run cap 4 · production updates agents (default)',
    );
    expect(workflowRules(notes('# Rules\n\nBe kind.\n', 1)).text).toBe(
      'Workflow notes v1, no Switches block: Docket defaults · Ready by producer · solo off · epic run cap 4 · production updates agents',
    );
  });

  it('shows the line under the saved notes, with each line it cannot read', async () => {
    workflow = notes('## Switches\n- Ready authority: anyone\n- Solo mode: on\n', 4);
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    const line = await waitFor(() => {
      const el = document.querySelector('[data-workflow-rules]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(line.textContent).toBe(
      'Rules: Workflow notes v4 · Ready by owner (line 2 unreadable) · solo on · epic run cap 4 (default) · production updates agents (default)',
    );
    expect(document.querySelector('[data-workflow-unreadable="2"]')?.textContent).toContain(
      '“- Ready authority: anyone”',
    );
  });

  it('reads "none · owner-only defaults apply" with no notes', async () => {
    workflow = notes('', 0);
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    await screen.findByText(`Rules: ${RULES_NONE}`);
  });
});

describe('the install dialog (FR-105)', () => {
  it('warns when the project has no Workflow notes', async () => {
    workflow = notes('', 0);
    renderIn(<InstallDialog project="RCP" projectName="Recipe App" onClose={() => {}} />);
    const warning = await waitFor(() => {
      const el = document.querySelector('[data-no-rules-warning]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(warning.textContent).toBe(
      'Recipe App has no Workflow notes, so owner-only defaults apply.',
    );
    expect(screen.getByRole('button', { name: 'Review the kit' })).toBeTruthy();
  });

  it("doesn't warn once the project has notes", async () => {
    workflow = notes(WORKFLOW_STARTER, 1);
    renderIn(<InstallDialog project="RCP" projectName="Recipe App" onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector('[data-install-dialog]')).not.toBeNull());
    // Let the workflow query settle before checking that nothing was added.
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('[data-no-rules-warning]')).toBeNull();
  });
});
