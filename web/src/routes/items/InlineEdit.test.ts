import type { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiClient } from '../../app/queryClient';
import { toastSuccess } from '../../lib/undo';
import { savePatch } from './InlineEdit';

vi.mock('../../app/queryClient', () => ({ apiClient: { 'items.patch': vi.fn() } }));
vi.mock('../../lib/undo', () => ({
  showToast: vi.fn(),
  showErrorToast: vi.fn(),
  toastSuccess: vi.fn(),
  withWarnings: (message: string) => message,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

it('does not signal a completed inline save before the refreshed item is available', async () => {
  vi.mocked(apiClient['items.patch']).mockResolvedValue({
    mutation_id: 'mut_saved',
    warnings: [],
  } as unknown as Awaited<ReturnType<(typeof apiClient)['items.patch']>>);
  let finishRefresh!: () => void;
  const refresh = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  const queryClient = {
    invalidateQueries: vi.fn(() => refresh),
  } as unknown as QueryClient;

  const saving = savePatch(
    queryClient,
    { id: 'RCP-24', version: 1 },
    { description_md: 'Updated description' },
  );
  await vi.waitFor(() => expect(queryClient.invalidateQueries).toHaveBeenCalledOnce());
  expect(toastSuccess).not.toHaveBeenCalled();

  finishRefresh();
  expect(await saving).toMatchObject({ ok: true, mutation_id: 'mut_saved' });
});
