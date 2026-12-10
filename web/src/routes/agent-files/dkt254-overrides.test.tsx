// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { AgentFileDetail, Proposal } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { AgentFileView } from './AgentFileView';
import { ProposalCard, ProposalsLine } from './Proposals';

afterEach(cleanup);

it('labels pending bundled overrides in the Needs You summary', () => {
  render(
    <MemoryRouter>
      <ProposalsLine count={2} overrideCount={1} />
    </MemoryRouter>,
  );
  expect(screen.getByText(/2 agent file changes proposed/)).toBeTruthy();
  expect(screen.getByText(/1 shadows future bundled updates/)).toBeTruthy();
});

it.each([
  ['RCP', 'project-only, shadows future bundled updates'],
  [null, 'shadows future bundled updates'],
])('shows the %s override warning and reason before approval', (project, warning) => {
  const proposal: Proposal = {
    id: 'afp_1',
    project,
    file_key: 'skill:docket-worker',
    name: 'docket-worker',
    content: '# Worker',
    reason: 'Local exception',
    project_override: 'Keep a narrow local exception.',
    override_warning: warning,
    based_on_version_id: null,
    current_version_id: null,
    changed_since: false,
    run_id: null,
    item_id: null,
    proposed_by: 'codex',
    state: 'pending',
    created_at: '2026-12-09T00:00:00.000Z',
    decided_at: null,
    decided_note: null,
    result_version_id: null,
  };
  const client = createAppQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProposalCard p={proposal} projectName={project} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText(warning)).toBeTruthy();
  expect(screen.getByText('Override reason: Keep a narrow local exception.')).toBeTruthy();
});

it.each([
  ['RCP', 'project-only, shadows future bundled updates'],
  [null, 'shadows future bundled updates'],
])('shows the accepted %s override on the current file version', (project, warning) => {
  const version = (id: string, content: string) => ({
    id,
    version_no: 1,
    sha256: 'a'.repeat(64),
    author: 'owner',
    note: null,
    created_at: '2026-12-09T00:00:00.000Z',
    content,
  });
  const detail: AgentFileDetail = {
    key: 'skill:docket-worker',
    name: 'docket-worker',
    kind: 'skill',
    project,
    effective_layer: project ? 'project' : 'service',
    layers: {
      bundled: {
        file_id: 'af_b',
        current_version_no: 1,
        versions: [version('afv_b', '# Bundled')],
      },
      service: project
        ? null
        : {
            file_id: 'af_s',
            current_version_no: 1,
            versions: [version('afv_approved', '# Edited')],
          },
      project: project
        ? {
            file_id: 'af_p',
            current_version_no: 1,
            versions: [version('afv_approved', '# Edited')],
          }
        : null,
    },
    bundled_updated: null,
  };
  const client = createAppQueryClient();
  client.setQueryData(queryKeys.agentFile(detail.key, project ? { project } : {}), detail);
  client.setQueryData(queryKeys.proposals({ state: 'approved' }), {
    proposals: [
      {
        id: 'afp_approved',
        project,
        file_key: detail.key,
        name: detail.name,
        content: '# Edited',
        reason: 'Local exception',
        project_override: 'Keep a narrow local exception.',
        override_warning: warning,
        based_on_version_id: 'afv_b',
        current_version_id: 'afv_approved',
        changed_since: false,
        run_id: null,
        item_id: null,
        proposed_by: 'codex',
        state: 'approved',
        created_at: '2026-12-09T00:00:00.000Z',
        decided_at: '2026-12-09T01:00:00.000Z',
        decided_note: null,
        result_version_id: 'afv_approved',
      } satisfies Proposal,
    ],
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AgentFileView
          fileKey={detail.key}
          project={project}
          projectName={project}
          mode="view"
          onClose={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText(warning)).toBeTruthy();
  expect(screen.getByText('Override reason: Keep a narrow local exception.')).toBeTruthy();
});
