// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatSettings, CHAT_RUNNER_INSTALL } from './ChatSettings';

const api = vi.hoisted(() => ({ settings: vi.fn(), costs: vi.fn(), save: vi.fn() }));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.settings': api.settings,
    'chats.weeklyCost': api.costs,
    'chats.saveSettings': api.save,
  },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const base = {
  agent: 'Claude',
  model: 'Sonnet',
  fallback: ['Codex'],
  custom_agents: [],
  on_usage_limit: 'next',
  access: 'full',
  wakes_per_hour: 6,
  version: 1,
} as const;
const projects = [{ key: 'RCP', name: 'Recipes' }] as Parameters<
  typeof ChatSettings
>[0]['projects'];
function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ChatSettings projects={projects} scope="RCP" />
    </QueryClientProvider>,
  );
}

it('shows runner state, saves agent order, model, limits and access, and lists weekly cost', async () => {
  api.settings.mockResolvedValue({
    settings: base,
    runner: {
      version: '1.0',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'Claude', state: 'ready', starts: true, signed_in: true },
        { name: 'Codex', state: 'ready', starts: true, signed_in: true },
      ],
    },
  });
  api.costs.mockResolvedValue({
    weeks: [
      { week_start: '2026-12-07', advisor_usd: 0.25, epic_usd: 0.5, turns: 3, estimated_usd: 0.75 },
    ],
  });
  api.save.mockResolvedValue({ settings: { ...base, version: 2 } });
  show();
  await screen.findByText(/Running · 1\.0/);
  expect(screen.getAllByRole('table')).toHaveLength(2);
  expect(screen.getByText('2026-12-07')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Use Codex by default' }));
  fireEvent.change(screen.getByLabelText('Default model'), { target: { value: 'gpt-5' } });
  fireEvent.change(screen.getByLabelText('On a usage limit'), { target: { value: 'wait' } });
  fireEvent.change(screen.getByLabelText('Wakes per epic chat, per hour'), {
    target: { value: '3' },
  });
  fireEvent.change(screen.getByLabelText('What chat agents may do'), {
    target: { value: 'read_docket' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add to fallback' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save chat settings' }));
  await waitFor(() => expect(api.save).toHaveBeenCalled());
  expect(api.save.mock.calls[0]![0].body).toMatchObject({
    agent: 'Codex',
    model: 'gpt-5',
    fallback: ['Claude'],
    on_usage_limit: 'wait',
    wakes_per_hour: 3,
    access: 'read_docket',
  });
});

it('shows the single install command when offline and adds a custom ACP command', async () => {
  api.settings.mockResolvedValue({
    settings: { ...base, agent: null, fallback: [] },
    runner: null,
  });
  api.costs.mockResolvedValue({ weeks: [] });
  api.save.mockResolvedValue({ settings: { ...base, agent: null, fallback: [], version: 2 } });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  show();
  await screen.findByText('Runner not running');
  expect(screen.getByText(CHAT_RUNNER_INSTALL)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(CHAT_RUNNER_INSTALL));
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Mine' } });
  fireEvent.change(screen.getByLabelText('ACP start command'), {
    target: { value: 'my-agent --acp' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add an agent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save chat settings' }));
  await waitFor(() => expect(api.save).toHaveBeenCalled());
  expect(api.save.mock.calls[0]![0].body.custom_agents).toEqual([
    { name: 'Mine', command: 'my-agent', args: ['--acp'] },
  ]);
});

it('keeps the last runner version and seen time visible when the heartbeat is stale', async () => {
  api.settings.mockResolvedValue({
    settings: base,
    runner: {
      version: '1.4',
      last_seen_at: '2020-01-01T00:00:00.000Z',
      agents: [{ name: 'Claude', state: 'ready', starts: true, signed_in: true }],
    },
  });
  api.costs.mockResolvedValue({ weeks: [] });
  show();
  expect(await screen.findByText(/Runner not running · 1\.4 · last seen/)).toBeTruthy();
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: 'Use Claude by default' }).disabled,
  ).toBe(true);
});

it('shows an unavailable agent startup reason on its Settings row', async () => {
  api.settings.mockResolvedValue({
    settings: base,
    runner: {
      version: '1.4',
      last_seen_at: new Date().toISOString(),
      agents: [
        {
          name: 'Codex',
          state: 'unavailable',
          starts: false,
          signed_in: false,
          reason: 'needs a newer Node',
        },
      ],
    },
  });
  api.costs.mockResolvedValue({ weeks: [] });
  show();
  const row = (await screen.findByRole('row', { name: /Codex/ })) as HTMLTableRowElement;
  expect(row.textContent).toContain('needs a newer Node');
});

it('allows an agent whose sign-in status is unknown to be selected', async () => {
  api.settings.mockResolvedValue({
    settings: { ...base, agent: null, fallback: [] },
    runner: {
      version: '1.4',
      last_seen_at: new Date().toISOString(),
      agents: [{ name: 'Codex', state: 'auth_unknown', starts: true, signed_in: null }],
    },
  });
  api.costs.mockResolvedValue({ weeks: [] });
  show();
  expect(
    (await screen.findByRole<HTMLInputElement>('radio', { name: 'Use Codex by default' })).disabled,
  ).toBe(false);
});
