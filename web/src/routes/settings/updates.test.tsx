// @vitest-environment jsdom
/**
 * Updating Docket from its UI (DKT-100; UI_SPEC §6.7f): the sidebar indicator,
 * Settings → Updates, the confirm dialog and the progress view, against a
 * mocked `GET /api/updater`. The e2e spec (web/e2e/b100-update.spec.ts)
 * drives the same states through a fake updater on the real server.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BootstrapResponse,
  UpdateAttempt,
  UpdateCensus,
  UpdaterStatusResponse,
} from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { UpdateDialogsHost } from '../../app/UpdateDialogsHost';
import { VersionIndicator } from '../../app/VersionIndicator';
import { WHEN_TEXT } from './UpdateDialog';
import { UpdatesCard, UPDATER_UPGRADE } from './UpdatesCard';
import { outcomeText } from './UpdateProgress';
import { setUpdateDialog, stageRows } from './updateModel';

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const RELEASE = {
  version: '0.2.0',
  notes_url: 'https://github.com/example/docket/releases/tag/v0.2.0',
};

const noCensus: UpdateCensus = { open: [], open_total: 0, parked: [], parked_total: 0 };

const status = (over: Partial<UpdaterStatusResponse> = {}): UpdaterStatusResponse => ({
  running: { version: '0.1.0' },
  newest: RELEASE,
  available: [RELEASE],
  check: { at: ago(5 * 60_000), ok: true },
  updater: { connected: true, last_seen_at: ago(30_000), version: '0.1.0', host: 'windows' },
  request: null,
  attempt: null,
  history: [],
  census: noCensus,
  ...over,
});

const attempt = (over: Partial<UpdateAttempt> = {}): UpdateAttempt => ({
  id: 'upd_01JABCDEFGHJK',
  version: '0.2.0',
  from_version: '0.1.0',
  requested_by: 'owner',
  when: 'quiet',
  requested_at: ago(10 * 60_000),
  started_at: ago(9 * 60_000),
  last_report_at: ago(10_000),
  stages: [],
  outcome: null,
  finished_at: null,
  detail: null,
  restore_point: null,
  runs_ended: [],
  parked_kept: null,
  stalled: false,
  acknowledged_at: null,
  ...over,
});

const stage = (
  seq: number,
  st: UpdateAttempt['stages'][number]['stage'],
  state: UpdateAttempt['stages'][number]['state'],
  detail: string | null = null,
) => ({ seq, stage: st, state, detail, at: ago(60_000 - seq * 1000) });

const wrap = (node: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

let current: UpdaterStatusResponse;
const mockStatus = (d: UpdaterStatusResponse) => {
  current = d;
  return vi.spyOn(apiClient, 'updater.get').mockImplementation(async () => current);
};

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(apiClient, 'bootstrap.get').mockResolvedValue({
    projects: [{ key: 'RCP' }],
  } as unknown as BootstrapResponse);
});

afterEach(() => {
  act(() => setUpdateDialog(null));
  cleanup();
  vi.restoreAllMocks();
});

describe('Settings → Updates', () => {
  it('shows a passive reminder and finished work by project beside Update', async () => {
    mockStatus(
      status({
        finished_work: [
          { project: 'DKT', total: 1, items: [{ id: 'DKT-10', title: 'Finished Docket fix' }] },
          { project: 'GF', total: 7, items: [{ id: 'GF-538', title: 'Finished Gameflow epic' }] },
        ],
        finished_work_docket_revision_known: true,
      }),
    );
    wrap(<UpdatesCard />);
    const button = await screen.findByRole('button', { name: 'Update…' });
    const reminder = button.parentElement!.querySelector('[data-update-reminder]')!;
    expect(reminder.textContent).toContain(
      'Update whenever it suits you. Nothing is waiting for it.',
    );
    expect(reminder.textContent).toContain('Docket work finished since this version');
    expect(reminder.textContent).toContain('The newest release may not include all of it yet.');
    expect(reminder.textContent).toContain('Other projects: finished in the last 14 days');
    expect(reminder.textContent).toContain('Docket cannot tell what is live in those projects.');
    expect(reminder.textContent).toContain('DKT (1)');
    expect(reminder.textContent).toContain('GF (7)');
    expect(
      within(reminder as HTMLElement).getByRole('link', { name: 'GF-538 Finished Gameflow epic' }),
    ).toBeTruthy();
  });

  it('shows the versions, the updater and the last check, with Update… enabled', async () => {
    mockStatus(status());
    wrap(<UpdatesCard />);
    expect(await screen.findByText('Docket 0.1.0')).toBeTruthy();
    expect(screen.getByText(/Docket 0\.2\.0/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'What’s new' }).getAttribute('href')).toBe(
      RELEASE.notes_url,
    );
    expect(screen.getByText('✓ Connected')).toBeTruthy();
    expect(screen.getByText(/updater 0\.1\.0 on Windows/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Update…' }).disabled).toBe(false);
    expect(screen.queryByText('Install the updater')).toBeNull();
  });

  it('with no updater, Update… is disabled with its reason in words and the install steps', async () => {
    mockStatus(status({ updater: null, check: null }));
    wrap(<UpdatesCard />);
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Update…' });
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Not installed')).toBeTruthy();
    const reason = screen.getByText(/No updater is installed, so Docket can’t update/);
    expect(button.getAttribute('aria-describedby')).toBe(reason.id);
    expect(screen.getByText('Install the updater')).toBeTruthy();
    expect(screen.getAllByText(/docket-deploy\\manage\.ps1 -Action Install/).length).toBe(1);
  });

  it('an updater that went quiet is Not connected, with the steps to start it', async () => {
    mockStatus(
      status({
        updater: { connected: false, last_seen_at: ago(600_000), version: '0.1.0', host: 'linux' },
      }),
    );
    wrap(<UpdatesCard />);
    expect(await screen.findByText('Not connected')).toBeTruthy();
    expect(screen.getByText(/hasn’t reported in the last 3 minutes/)).toBeTruthy();
    expect(screen.getByText('Start the updater')).toBeTruthy();
  });

  it('up to date: says so and explains the disabled button', async () => {
    mockStatus(status({ newest: null, available: [] }));
    wrap(<UpdatesCard />);
    expect(await screen.findByText('Docket is up to date.')).toBeTruthy();
    expect(screen.getAllByText('Nothing newer is available.').length).toBe(1);
    expect(screen.queryByText(/Update production whenever it suits you/)).toBeNull();
  });

  it('explains when the running Docket version cannot be matched to a synced merge', async () => {
    mockStatus(
      status({
        running: { version: '0.5.0' },
        finished_work: [
          { project: 'GF', total: 1, items: [{ id: 'GF-538', title: 'Finished Gameflow epic' }] },
        ],
        finished_work_docket_revision_known: false,
      }),
    );
    wrap(<UpdatesCard />);
    expect(
      await screen.findByText(
        /Docket can’t tell which finished work your running version already includes/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Other projects: finished in the last 14 days/)).toBeTruthy();
  });

  it('a release that needs a newer updater shows the command that updates it', async () => {
    mockStatus(status({ newest: { ...RELEASE, min_updater: '0.3.0' } }));
    wrap(<UpdatesCard />);
    expect(await screen.findByText(/needs updater 0\.3\.0 or later/)).toBeTruthy();
    expect(screen.getByText(UPDATER_UPGRADE)).toBeTruthy();
  });

  it('a failed check reads "Couldn’t check" with its code', async () => {
    mockStatus(status({ check: { at: ago(60_000), ok: false, error: 'github_unreachable' } }));
    wrap(<UpdatesCard />);
    expect(await screen.findByText(/Couldn’t check: github_unreachable/)).toBeTruthy();
  });

  it('the last attempt shows its outcome as a chip with text', async () => {
    mockStatus(
      status({
        attempt: attempt({ outcome: 'rolled_back', finished_at: ago(60_000) }),
      }),
    );
    wrap(<UpdatesCard />);
    expect(await screen.findByText('Rolled back')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Details' })).toBeTruthy();
  });

  it('lists past attempts and their outcomes in Updates history', async () => {
    mockStatus(
      status({
        history: [
          attempt({ id: 'upd_first123', outcome: 'updated', finished_at: ago(120_000) }),
          attempt({ id: 'upd_second123', outcome: 'rolled_back', finished_at: ago(60_000) }),
        ],
      }),
    );
    wrap(<UpdatesCard />);
    const history = await screen.findByRole('list', { name: 'Update history' });
    expect(within(history).getAllByRole('listitem')).toHaveLength(2);
    expect(within(history).getByText('Updated')).toBeTruthy();
    expect(within(history).getByText('Rolled back')).toBeTruthy();
    expect(within(history).getAllByText(/Docket 0\.1\.0 → 0\.2\.0/)).toHaveLength(2);
    expect(within(history).getAllByText(/owner/)).toHaveLength(2);
  });

  it('a waiting request disables Update… and says so', async () => {
    mockStatus(
      status({
        request: {
          id: 'upd_01JABCDEFGHJK',
          version: '0.2.0',
          from_version: '0.1.0',
          requested_by: 'owner',
          when: 'quiet',
          requested_at: ago(30_000),
          expires_at: new Date(NOW + 9 * 60_000).toISOString(),
          state: 'pending',
        },
      }),
    );
    wrap(<UpdatesCard />);
    expect(
      await screen.findByText('Waiting for the updater to start the update to 0.2.0.'),
    ).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Update…' }).disabled).toBe(true);
  });
});

describe('the sidebar version indicator', () => {
  it('keeps the running version visible if update status is unavailable', async () => {
    vi.spyOn(apiClient, 'bootstrap.get').mockResolvedValue({
      projects: [{ key: 'RCP' }],
      server_version: '0.1.0',
    } as unknown as BootstrapResponse);
    vi.spyOn(apiClient, 'updater.get').mockRejectedValue(new Error('offline'));
    wrap(<VersionIndicator enabled />);
    const button = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Docket 0.1.0 Update status unavailable',
    });
    expect(button.disabled).toBe(true);
  });

  it('shows the running version and an available release, then opens the popup', async () => {
    mockStatus(status());
    const user = userEvent.setup();
    wrap(<VersionIndicator enabled />);
    const button = await screen.findByRole('button', { name: /Docket 0\.1\.0 Update to 0\.2\.0/ });
    expect(button.closest('[data-version-indicator]')?.getAttribute('data-state')).toBe(
      'available',
    );
    await user.click(button);
    const popup = screen.getByRole('dialog', { name: 'Docket installation and updates' });
    expect(within(popup).getByText('Docket 0.1.0')).toBeTruthy();
    expect(within(popup).getByText(/Docket 0\.2\.0/)).toBeTruthy();
    expect(within(popup).getByRole('link', { name: 'What’s new' }).getAttribute('href')).toBe(
      RELEASE.notes_url,
    );
    expect(within(popup).getByText('Connected')).toBeTruthy();
    expect(within(popup).getByRole('button', { name: 'Update…' })).toBeTruthy();
    expect(popup.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button).toBe(document.activeElement);
  });

  it('remains visible when current, but is absent on the first-run screen', async () => {
    const get = mockStatus(status({ newest: null, available: [] }));
    const { unmount } = wrap(<VersionIndicator enabled />);
    expect(await screen.findByRole('button', { name: 'Docket 0.1.0 Up to date' })).toBeTruthy();
    unmount();
    vi.spyOn(apiClient, 'bootstrap.get').mockResolvedValue({
      projects: [],
    } as unknown as BootstrapResponse);
    current = status();
    wrap(<VersionIndicator enabled />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Docket 0\.1\.0/ })).toBeNull();
  });

  it('while an attempt runs it links to the progress view', async () => {
    mockStatus(status({ attempt: attempt({ stages: [stage(1, 'verify', 'running')] }) }));
    const user = userEvent.setup();
    wrap(<VersionIndicator enabled />);
    const button = await screen.findByRole('button', { name: /Updating to 0\.2\.0/ });
    expect(button.closest('[data-version-indicator]')?.getAttribute('data-state')).toBe('running');
    await user.click(button);
    expect(screen.getByRole('button', { name: 'Show progress' })).toBeTruthy();
  });

  it('a waiting request is marked on the indicator', async () => {
    mockStatus(
      status({
        request: {
          id: 'upd_01JABCDEFGHJK',
          version: '0.2.0',
          from_version: '0.1.0',
          requested_by: 'owner',
          when: 'quiet',
          requested_at: ago(30_000),
          expires_at: new Date(NOW + 9 * 60_000).toISOString(),
          state: 'pending',
        },
      }),
    );
    wrap(<VersionIndicator enabled />);
    const button = await screen.findByRole('button', { name: /Waiting to update to 0\.2\.0/ });
    expect(button.closest('[data-version-indicator]')?.getAttribute('data-state')).toBe('waiting');
  });

  it('a failed attempt stays until acknowledged, then offers the release again', async () => {
    const user = userEvent.setup();
    mockStatus(
      status({
        attempt: attempt({
          outcome: 'rolled_back',
          finished_at: ago(60_000),
          stages: [stage(1, 'readback', 'failed', 'tools 50, expected 51')],
          restore_point: { backup: 'docket-2026-11-30.db', at: ago(5 * 60_000) },
        }),
      }),
    );
    const ack = vi.spyOn(apiClient, 'updater.acknowledge').mockImplementation(async () => {
      current = status({
        attempt: { ...current.attempt!, acknowledged_at: new Date().toISOString() },
      });
      return { attempt: current.attempt! };
    });
    wrap(
      <>
        <VersionIndicator enabled />
        <UpdateDialogsHost enabled />
      </>,
    );
    const button = await screen.findByRole('button', { name: /failed and Docket rolled back/ });
    expect(button.closest('[data-version-indicator]')?.getAttribute('data-state')).toBe('failed');
    await user.click(button);
    const popup = screen.getByRole('dialog', { name: 'Docket installation and updates' });
    expect(within(popup).getByText(/failed and Docket rolled back/)).toBeTruthy();
    await user.click(within(popup).getByRole('button', { name: 'Details and acknowledge' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/The update failed at Check it’s healthy/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Acknowledge' }));
    expect(ack).toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: /Docket 0\.1\.0 Update to 0\.2\.0/ })
          .closest('[data-version-indicator]')
          ?.getAttribute('data-state'),
      ).toBe('available'),
    );
  });
});

describe('the confirm dialog', () => {
  const census: UpdateCensus = {
    open: [
      {
        run_id: 'run_a',
        item_id: 'RCP-14',
        item_title: 'Saved recipes',
        label: 'rcp-14-implementer',
        client: 'claude',
        state: 'open',
      },
    ],
    open_total: 3,
    parked: [],
    parked_total: 2,
  };

  it('lists the runs in flight, defaults to Update when quiet, focuses Cancel, and records the request', async () => {
    const user = userEvent.setup();
    mockStatus(status({ census }));
    const request = vi.spyOn(apiClient, 'updater.request').mockResolvedValue({
      mutation_id: 'm1',
      request: {
        id: 'upd_01JABCDEFGHJK',
        version: '0.2.0',
        from_version: '0.1.0',
        requested_by: 'owner',
        when: 'now',
        requested_at: new Date().toISOString(),
        expires_at: new Date().toISOString(),
        state: 'pending',
      },
    });
    wrap(<UpdateDialogsHost enabled />);
    await waitFor(() => expect(current).toBeTruthy());
    act(() => setUpdateDialog('confirm'));
    const dialog = await screen.findByRole('dialog', { name: 'Update Docket to 0.2.0?' });
    expect(document.activeElement?.textContent).toBe('Cancel');
    expect(within(dialog).getByText('3 agents are working')).toBeTruthy();
    expect(within(dialog).getByText('RCP-14')).toBeTruthy();
    expect(within(dialog).getByText('and 2 more')).toBeTruthy();
    expect(within(dialog).getByText('2 parked runs are kept.')).toBeTruthy();
    const quiet = within(dialog).getByRole<HTMLInputElement>('radio', {
      name: new RegExp(WHEN_TEXT.quiet.label),
    });
    expect(quiet.checked).toBe(true);
    expect(within(dialog).getByText('Wait until no agent is working')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: new RegExp(WHEN_TEXT.now.label) }));
    expect(within(dialog).queryByText('Wait until no agent is working')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Update' }));
    expect(request).toHaveBeenCalledWith({ body: { version: '0.2.0', when: 'now' } });
    // The progress view follows.
    expect(await screen.findByRole('dialog', { name: 'Updating Docket to 0.2.0' })).toBeTruthy();
  });

  it('with no open runs, no radios: the request is "when quiet"; a refusal shows in the dialog', async () => {
    const user = userEvent.setup();
    mockStatus(status());
    const request = vi
      .spyOn(apiClient, 'updater.request')
      .mockRejectedValue(new Error('An update request is already waiting.'));
    wrap(<UpdateDialogsHost enabled />);
    await waitFor(() => expect(current).toBeTruthy());
    act(() => setUpdateDialog('confirm'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('radio')).toBeNull();
    const update = within(dialog).getByRole('button', { name: 'Update' });
    await user.click(update);
    expect(request).toHaveBeenCalledWith({ body: { version: '0.2.0', when: 'quiet' } });
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'An update request is already waiting.',
    );
    // Focus never leaves the dialog (B34).
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});

describe('the progress view', () => {
  it('lists the stages with their state in words; to-come stages wait', () => {
    const rows = stageRows(
      attempt({
        stages: [
          stage(1, 'verify', 'running'),
          stage(2, 'verify', 'passed'),
          stage(3, 'gates', 'passed'),
          stage(4, 'backup', 'running'),
        ],
      }),
    );
    expect(rows.map((r) => `${r.stage}:${r.state}`)).toEqual([
      'verify:passed',
      'gates:passed',
      'backup:running',
      'dev_copy:waiting',
      'pull:waiting',
      'swap:waiting',
      'readback:waiting',
    ]);
  });

  it('during the swap says Docket is restarting, never an error', async () => {
    mockStatus(
      status({
        attempt: attempt({
          stages: [stage(1, 'verify', 'passed'), stage(2, 'swap', 'running')],
        }),
      }),
    );
    wrap(<UpdateDialogsHost enabled />);
    // A running attempt reopens the progress view by itself (after a reload).
    const dialog = await screen.findByRole('dialog', { name: 'Updating Docket to 0.2.0' });
    expect(
      within(dialog).getByText('Docket is restarting. This page reconnects when it’s back.'),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(dialog.querySelector('[aria-live="polite"]')?.textContent).toBe('Swap: running');
  });

  it('once closed for an attempt it doesn’t reopen in this tab', async () => {
    const user = userEvent.setup();
    mockStatus(status({ attempt: attempt({ stages: [stage(1, 'verify', 'running')] }) }));
    const { unmount } = wrap(<UpdateDialogsHost enabled />);
    const dialog = await screen.findByRole('dialog');
    await user.click(
      within(dialog.querySelector('footer')!).getByRole('button', { name: 'Close' }),
    );
    unmount();
    wrap(<UpdateDialogsHost enabled />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('an update lists the runs the restart ended and confirms the parked runs were kept', async () => {
    mockStatus(
      status({
        newest: null,
        attempt: attempt({
          outcome: 'updated',
          finished_at: ago(10_000),
          stages: [stage(1, 'swap', 'passed'), stage(2, 'readback', 'passed')],
          runs_ended: ['run_01JABCDEF'],
          parked_kept: true,
        }),
      }),
    );
    wrap(<UpdateDialogsHost enabled />);
    await waitFor(() => expect(current).toBeTruthy());
    act(() => setUpdateDialog('progress'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Docket is now 0.2.0.')).toBeTruthy();
    expect(within(dialog).getByText('The restart ended 1 run:')).toBeTruthy();
    expect(within(dialog).getByText('run_01JABCDEF')).toBeTruthy();
    expect(within(dialog).getByText('Parked runs were kept.')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Acknowledge' })).toBeNull();
  });

  it('outcome sentences: held, rolled back (stage, reason, restore point, lost window), rollback failed', () => {
    const at = '2026-11-30T03:00:00.000Z';
    expect(
      outcomeText(
        attempt({ outcome: 'held', detail: 'agents still busy after 30 minutes.' }),
        '0.1.0',
      ),
    ).toBe('Nothing changed: agents still busy after 30 minutes.');
    const rolled = outcomeText(
      attempt({
        outcome: 'rolled_back',
        stages: [
          stage(1, 'readback', 'failed', 'not ready within 90 s'),
          stage(2, 'rollback', 'passed'),
        ],
        restore_point: { backup: 'b.db', at },
      }),
      '0.1.0',
    );
    expect(rolled).toMatch(
      /^The update failed at Check it’s healthy: not ready within 90 s\. Docket is back on 0\.1\.0 with the backup from .+\. Changes made after .+ were lost\.$/,
    );
    expect(
      outcomeText(
        attempt({
          outcome: 'rollback_failed',
          stages: [stage(1, 'swap', 'failed', 'container exited'), stage(2, 'rollback', 'failed')],
        }),
        '0.1.0',
      ),
    ).toBe('The update failed at Swap: container exited, and rolling back failed too.');
  });

  it('a waiting request can be canceled from the progress view', async () => {
    const user = userEvent.setup();
    mockStatus(
      status({
        request: {
          id: 'upd_01JABCDEFGHJK',
          version: '0.2.0',
          from_version: '0.1.0',
          requested_by: 'owner',
          when: 'quiet',
          requested_at: ago(30_000),
          expires_at: new Date(NOW + 9 * 60_000).toISOString(),
          state: 'pending',
        },
      }),
    );
    const cancel = vi
      .spyOn(apiClient, 'updater.cancel')
      .mockResolvedValue({ mutation_id: 'm', canceled: 'upd_01JABCDEFGHJK' });
    wrap(<UpdateDialogsHost enabled />);
    const dialog = await screen.findByRole('dialog');
    expect(document.activeElement?.textContent).toBe('Close');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
    expect(cancel).toHaveBeenCalled();
  });
});
