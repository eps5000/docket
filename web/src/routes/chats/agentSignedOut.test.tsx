// @vitest-environment jsdom
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentPicker } from './AgentPicker';
import { ChatStatus } from './ChatStatus';
import { ChatSettings } from '../settings/ChatSettings';

const api = vi.hoisted(() => ({ settings: vi.fn(), costs: vi.fn() }));
vi.mock('../../app/queryClient', () => ({
  apiClient: { 'chats.settings': api.settings, 'chats.weeklyCost': api.costs },
}));

afterEach(cleanup);

it('shows the same signed-out reason on the Settings agent row', async () => {
  api.settings.mockResolvedValue({
    settings: {
      agent: null, model: null, fallback: [], custom_agents: [], on_usage_limit: 'next',
      access: 'full', wakes_per_hour: 6, version: 1,
    },
    runner: {
      version: 'test', last_seen_at: new Date().toISOString(),
      agents: [{ name: 'Claude', state: 'signed_out', starts: true, signed_in: false,
        sign_in: 'Run claude auth login in PowerShell.' }],
    },
  });
  api.costs.mockResolvedValue({ weeks: [] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatSettings projects={[{ key: 'TST', name: 'Test' }]} scope="TST" />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/Claude is signed out.*claude auth login/)).toBeTruthy();
});

it('keeps a signed-out agent visible but unavailable with its preset sign-in step', () => {
  render(
    <AgentPicker
      agents={[
        { name: 'Claude', state: 'signed_out', sign_in: 'Run claude auth login in PowerShell.' },
        { name: 'Codex', state: 'ready' },
      ]}
      value="Codex"
      empty={false}
      disabled={false}
      onChange={() => undefined}
    />,
  );
  const signedOut = screen.getByRole<HTMLOptionElement>('option', { name: /Claude.*signed out/i });
  expect(signedOut.disabled).toBe(true);
  expect(signedOut.textContent).toContain('claude auth login');
  expect(screen.getByRole('option', { name: 'Codex' })).toBeTruthy();
});

it('names a signed-out agent in the failed turn and its next step', () => {
  render(
    <ChatStatus
      chat={{ status: 'failed', wait_reason: 'Claude is signed out. Run claude auth login in PowerShell.' }}
      role="producer"
      runnerRunning={true}
    />,
  );
  expect(screen.getByText(/Claude is signed out.*claude auth login/)).toBeTruthy();
});
