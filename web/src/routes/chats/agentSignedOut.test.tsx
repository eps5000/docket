// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentPicker } from './AgentPicker';
import { ChatStatus } from './ChatStatus';
import { ChatAvailability } from './ChatAvailability';
import { ChatSettings } from '../settings/ChatSettings';

const api = vi.hoisted(() => ({ settings: vi.fn(), costs: vi.fn() }));
vi.mock('../../app/queryClient', () => ({
  apiClient: { 'chats.settings': api.settings, 'chats.weeklyCost': api.costs },
}));

afterEach(cleanup);

it('shows the same signed-out reason on the Settings agent row', async () => {
  api.settings.mockResolvedValue({
    settings: {
      agent: null,
      model: null,
      fallback: [],
      custom_agents: [],
      on_usage_limit: 'next',
      access: 'full',
      wakes_per_hour: 6,
      version: 1,
    },
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        {
          name: 'Claude',
          state: 'signed_out',
          starts: true,
          signed_in: false,
          sign_in: 'Run claude auth login in PowerShell.',
        },
      ],
    },
  });
  api.costs.mockResolvedValue({ weeks: [] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ChatSettings
        projects={[{ key: 'TST', name: 'Test' }] as Parameters<typeof ChatSettings>[0]['projects']}
        scope="TST"
      />
    </QueryClientProvider>,
  );
  const row = await screen.findByRole('row', { name: /Claude.*signed out/i });
  expect(row.textContent).toContain('Run claude auth login in PowerShell.');
  expect(row.querySelector('code')).toBeNull();
});

it('keeps a signed-out agent visible but unavailable with its preset sign-in step', () => {
  render(
    <>
      <AgentPicker
        agents={[
          { name: 'Claude', state: 'signed_out', sign_in: 'Run claude auth login in PowerShell.' },
          { name: 'Codex', state: 'ready' },
        ]}
        value="Codex"
        empty={false}
        disabled={false}
        onChange={() => undefined}
      />
      <ChatAvailability
        runnerRunning
        agents={[
          { name: 'Claude', state: 'signed_out', sign_in: 'Run claude auth login in PowerShell.' },
          { name: 'Codex', state: 'ready' },
        ]}
      />
    </>,
  );
  const signedOut = screen.getByRole<HTMLOptionElement>('option', { name: /Claude.*signed out/i });
  expect(signedOut.disabled).toBe(true);
  expect(screen.getByText(/Claude is signed out/)).toBeTruthy();
  expect(screen.getByText(/claude auth login/)).toBeTruthy();
  expect(screen.getByText(/claude auth login/).closest('code')).toBeNull();
  expect(screen.getByRole('option', { name: 'Codex' })).toBeTruthy();
});

it('names a signed-out agent in the failed turn and its next step', () => {
  render(
    <ChatStatus
      chat={{
        status: 'failed',
        wait_reason: 'Claude is signed out. Run claude auth login in PowerShell.',
      }}
      role="producer"
    />,
  );
  expect(screen.getByText(/Claude is signed out.*claude auth login/)).toBeTruthy();
});

it('offers a retry and a general step for a custom agent', () => {
  const retry = vi.fn();
  render(
    <>
      <AgentPicker
        agents={[
          { name: 'Mine', state: 'signed_out' },
          { name: 'Other', state: 'ready' },
        ]}
        value="Other"
        empty={false}
        disabled={false}
        onChange={() => undefined}
      />
      <ChatStatus
        chat={{
          status: 'failed',
          retry_turn_id: 'ct_1',
          wait_reason: 'Mine is signed out. Sign in with this agent using its own CLI.',
        }}
        role="producer"
        onRetry={retry}
      />
    </>,
  );
  expect(
    screen.getByRole<HTMLOptionElement>('option', { name: /Mine.*signed out/i }).disabled,
  ).toBe(true);
  expect(screen.getAllByText(/Sign in with this agent using its own CLI/)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Retry with selected agent' }));
  expect(retry).toHaveBeenCalledOnce();
});

it('keeps other signed-out agents visible and points to sign-in when none works', () => {
  render(
    <>
      <AgentPicker
        agents={[
          { name: 'Mine', state: 'signed_out' },
          { name: 'Other', state: 'signed_out', sign_in: 'Run other login in PowerShell.' },
        ]}
        value=""
        empty={false}
        disabled={false}
        onChange={() => undefined}
      />
      <ChatAvailability
        runnerRunning
        agents={[
          { name: 'Mine', state: 'signed_out' },
          { name: 'Other', state: 'signed_out', sign_in: 'Run other login in PowerShell.' },
        ]}
      />
    </>,
  );
  expect(screen.getByText(/Mine is signed out/)).toBeTruthy();
  expect(screen.getByText(/Other is signed out/)).toBeTruthy();
  expect(screen.getByText(/No working agent. Sign in to one/)).toBeTruthy();
});

it('does not offer retry or its hint when retry is unavailable', () => {
  render(
    <ChatStatus
      chat={{ status: 'failed', retry_turn_id: 'ct_1', wait_reason: 'Mine is signed out.' }}
      role="producer"
    />,
  );
  expect(screen.queryByRole('button', { name: 'Retry with selected agent' })).toBeNull();
  expect(screen.queryByText(/Choose another working agent/)).toBeNull();
});
