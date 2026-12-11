// @vitest-environment jsdom
/**
 * DKT-75 (DKT-60 FR-202, FR-209; UI_SPEC §6.7b): Agent files for a project
 * working from Docket's default notes shows "Using Docket's default 1.0" with
 * *Make it <Project>'s*; a newer default shows "the default changed" with
 * *Compare*; notes not based on the default name their reconciliation ticket;
 * the install dialog's warning links to the kit review, else Agent files.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentFileDetail, Workflow } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { InstallDialog } from './AgentInstall';
import { WORKFLOW_STARTER, WorkflowNotes, workflowRules } from './WorkflowNotes';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const DEFAULT_10 = WORKFLOW_STARTER.replace('Docket default 1.1', 'Docket default 1.0');
const DEFAULT_11 = WORKFLOW_STARTER.replace(
  '## Switches',
  '## Switches\n\nA line the default added in 1.1.',
);

const version = (n: number, content: string) => ({
  id: `afv_${n}`,
  version_no: n,
  sha256: 'x'.repeat(64),
  author: 'Docket',
  note: null,
  created_at: '2026-11-29T10:00:00.000Z',
  content,
});

/** template:workflow with bundled 1.0, and optionally the owner's 1.1 on top. */
const template = (withNewer: boolean): AgentFileDetail => ({
  key: 'template:workflow',
  kind: 'template',
  name: 'Workflow notes',
  project: null,
  effective_layer: withNewer ? 'service' : 'bundled',
  layers: {
    bundled: { file_id: 'af_b', current_version_no: 1, versions: [version(1, DEFAULT_10)] },
    service: withNewer
      ? { file_id: 'af_s', current_version_no: 1, versions: [version(2, DEFAULT_11)] }
      : null,
    project: null,
  },
  bundled_updated: null,
});

const own = (content_md: string, default_version: string | null, extra: Partial<Workflow> = {}) =>
  ({
    project: 'RCP',
    version_no: 1,
    content_md,
    versions: [
      {
        id: 'wf_1',
        version_no: 1,
        content_md,
        author: 'owner',
        note: null,
        created_at: '2026-11-29T10:00:00.000Z',
        default_version,
      },
    ],
    source: 'project',
    default_version: 'Docket default 1.0',
    default_changed: false,
    ...extra,
  }) satisfies Workflow;

const NONE: Workflow = {
  project: 'RCP',
  version_no: 0,
  content_md: '',
  versions: [],
  source: 'default',
  default_version: 'Docket default 1.0',
};

let workflow: Workflow = NONE;
let detail: AgentFileDetail = template(false);
let sessions: unknown[] = [];
let puts: unknown[] = [];

beforeEach(() => {
  workflow = NONE;
  detail = template(false);
  sessions = [];
  puts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const route = decodeURIComponent(String(url).split('?')[0]!);
      if (route === '/api/projects/RCP/workflow') {
        if (init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)));
          return json(200, { mutation_id: 'm1', workflow, warnings: [] });
        }
        return json(200, workflow);
      }
      if (route === '/api/agent-files/template:workflow') return json(200, detail);
      if (route === '/api/onboarding') return json(200, { sessions });
      return json(404, { code: 'not_found', message: 'Not in this test.' });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  const loc = useLocation();
  return <div data-where={`${loc.pathname}${loc.search}${loc.hash}`} />;
}

function renderIn(node: React.ReactNode) {
  const qc = createAppQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/agent-files?project=RCP']}>
        <Routes>
          <Route path="*" element={node} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Using Docket’s default (FR-202)', () => {
  it('shows the default, labelled, with the owner-only rules line', async () => {
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    await screen.findByText('Using Docket’s default 1.0');
    expect(document.querySelector('[data-workflow-rules]')?.textContent).toBe(
      'Rules: Docket default 1.0 (no notes of its own) · owner-only until the kit is approved · Ready by owner · solo off · epic run cap 4 · production updates owner',
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Docket’s default Workflow notes').textContent).toContain(
        'Workflow (Docket default 1.0)',
      ),
    );
    // Nothing to edit until it is made the project's own.
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('Make it <Project>’s opens the editor on the default and saves it as version 1', async () => {
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    const make = await screen.findByRole('button', { name: 'Make it Recipe App’s' });
    await waitFor(() => expect((make as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText(/saving makes v1, based on Docket default 1\.0/)).toBeTruthy();
    fireEvent.click(make);
    const editor = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>('[data-workflow-editor] textarea');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(editor.value).toBe(DEFAULT_10);
    workflow = own(DEFAULT_10, 'Docket default 1.0');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ content_md: DEFAULT_10, expected_version: 0 });
  });

  it('the rules line keeps the default’s switches out of force', () => {
    expect(
      workflowRules({ ...NONE, content_md: '## Switches\n- Ready authority: producer\n' }).text,
    ).toContain('Ready by owner');
  });
});

describe('the default changed (FR-209)', () => {
  it('shows the callout, and Compare puts the default’s own change beside the notes', async () => {
    detail = template(true);
    workflow = own('# Workflow (Docket default 1.0)\n\nOur edits.\n', 'Docket default 1.0', {
      default_version: 'Docket default 1.1',
      default_changed: true,
    });
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    const line = await waitFor(() => {
      const el = document.querySelector('[data-default-changed]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(line.textContent).toBe(
      'Docket’s default workflow changed since Recipe App’s notes were based on it (1.0 → 1.1).',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const compare = await waitFor(() => {
      const el = document.querySelector('[data-default-compare]');
      expect(el?.textContent).toContain('A line the default added in 1.1.');
      return el!;
    });
    expect(compare.textContent).toContain('Recipe App’s notes (v1)');
    expect(compare.textContent).toContain('Our edits.');
  });

  it('no callout while the notes are on the current default', async () => {
    workflow = own(DEFAULT_10, 'Docket default 1.0');
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    await screen.findByLabelText('Recipe App Workflow notes');
    expect(document.querySelector('[data-default-changed]')).toBeNull();
  });
});

describe('notes not based on the default, and the constitution (FR-209)', () => {
  it('names the reconciliation ticket, and the constitution’s starter and a newer one', async () => {
    workflow = own('# Our rules\n', null, {
      reconciliation: 'RCP-7',
      constitution: {
        path: '.specify/memory/constitution.md',
        based_on: '1.0.0',
        current: '1.1.0',
        changed: true,
      },
    });
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    const line = await waitFor(() => {
      const el = document.querySelector('[data-not-based]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(line.textContent).toContain(
      'Recipe App’s notes aren’t based on Docket’s default; reconciliation RCP-7.',
    );
    expect(screen.getByRole('link', { name: 'RCP-7' }).getAttribute('href')).toContain('RCP-7');
    expect(document.querySelector('[data-constitution]')?.textContent).toBe(
      'Constitution (.specify/memory/constitution.md on main): based on Docket starter 1.0.0.',
    );
    expect(document.querySelector('[data-constitution-changed]')?.textContent).toBe(
      'Docket starter 1.1.0 is out; Recipe App’s constitution is based on 1.0.0. Take it in by an amendment PR in the repo.',
    );
  });

  it('says so while there is no reconciliation ticket yet', async () => {
    workflow = own('# Our rules\n', null, { reconciliation: null });
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    await waitFor(() =>
      expect(document.querySelector('[data-not-based]')?.textContent).toContain(
        'no reconciliation ticket yet.',
      ),
    );
  });
});

describe('the install dialog (FR-202)', () => {
  it('warns that agents follow the default, and Review the kit opens Agent files', async () => {
    renderIn(<InstallDialog project="RCP" projectName="Recipe App" onClose={() => {}} />);
    const warning = await waitFor(() => {
      const el = document.querySelector('[data-no-rules-warning]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(warning.textContent).toBe(
      'Recipe App has no Workflow notes of its own. Agents will follow Docket’s default until you approve its own.',
    );
    const review = screen.getByRole('button', { name: 'Review the kit' });
    expect(review.getAttribute('data-review-kit')).toBe('agent-files');
    fireEvent.click(review);
    await waitFor(() =>
      expect(document.querySelector('[data-where]')?.getAttribute('data-where')).toBe(
        '/agent-files?project=RCP',
      ),
    );
  });

  it('opens the onboarding card when one waits for review', async () => {
    sessions = [{ id: 'onb_1' }];
    renderIn(<InstallDialog project="RCP" projectName="Recipe App" onClose={() => {}} />);
    const review = await screen.findByRole('button', { name: 'Review the kit' });
    await waitFor(() => expect(review.getAttribute('data-review-kit')).toBe('onboarding'));
    fireEvent.click(review);
    await waitFor(() =>
      expect(document.querySelector('[data-where]')?.getAttribute('data-where')).toBe(
        '/#onb-onb_1',
      ),
    );
  });
});

describe('history and the kit (UI_SPEC §6.7b)', () => {
  it('each version in History says which default it was based on', async () => {
    workflow = own(DEFAULT_10, 'Docket default 1.0');
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    fireEvent.click(await screen.findByRole('button', { name: 'History (1)' }));
    expect(document.querySelector('[data-based-on]')?.textContent).toBe(
      'based on Docket default 1.0',
    );
  });

  it('Using Docket’s default links to the onboarding card when a kit waits', async () => {
    sessions = [{ id: 'onb_2' }];
    renderIn(<WorkflowNotes project="RCP" projectName="Recipe App" />);
    const link = await screen.findByRole('link', { name: 'Review the kit' });
    expect(link.getAttribute('href')).toBe('/#onb-onb_2');
  });
});
