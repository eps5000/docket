// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StreamChange } from './api';
import { Notifier, writePref } from './notifications';

const { list, read } = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn() }));
vi.mock('../app/queryClient', () => ({
  apiClient: { 'notices.list': list, 'notices.read': read },
}));

const open = {
  id: 'notice-1',
  state: 'look',
  kind: 'unexpected',
  role: 'coordinator',
  subject: 'private-session',
  numbers: { share: 17, pending: 1, ticket: 456 },
  acknowledged_at: null,
  ended_at: null,
};
const raised = { type: 'notice.raised', for_you: false, seq: 2 } as StreamChange;
const updated = { type: 'notice.updated', for_you: false, seq: 3 } as StreamChange;
const navigate = vi.fn();
const fetchNeedsYou = vi.fn();
const tabs: Notifier[] = [];
function start() {
  const tab = new Notifier({ navigate, fetchNeedsYou });
  tabs.push(tab);
  tab.start();
  return tab;
}
class Desktop {
  static permission = 'granted';
  static requestPermission = vi.fn();
  onclick?: () => void;
  close = vi.fn();
  constructor(
    public title: string,
    public options: NotificationOptions,
  ) {
    sent.push(this);
  }
}
const sent: Desktop[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Notification', Desktop);
  vi.spyOn(window, 'focus').mockImplementation(() => {});
  localStorage.clear();
  writePref('on');
  Desktop.permission = 'granted';
  list.mockResolvedValue({ notices: [open], next_cursor: null });
  read.mockResolvedValue({ notice: open });
});
afterEach(() => {
  tabs.splice(0).forEach((tab) => tab.stop());
  sent.length = 0;
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('checks on startup and each minute, then stops, without touching attention', async () => {
  list.mockResolvedValueOnce({ notices: [], next_cursor: null });
  const tab = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(list).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(60000);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    title: 'Unexpected',
    options: { tag: 'docket.notice.notice-1', body: 'One session is using far more than usual.' },
  });
  sent[0]!.onclick?.();
  expect(window.focus).toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledWith('/notices?notice=notice-1');
  expect(sent[0]!.close).toHaveBeenCalled();
  expect(fetchNeedsYou).not.toHaveBeenCalled();
  tab.stop();
  await vi.advanceTimersByTimeAsync(60000);
  expect(list).toHaveBeenCalledTimes(2);
});

it('converges across stream orders, overlapping tabs, growth and reload', async () => {
  const snapshots = [];
  for (const events of [
    [raised, updated, raised],
    [updated, raised, updated],
  ]) {
    localStorage.clear();
    writePref('off');
    const a = start(),
      b = start();
    await vi.advanceTimersByTimeAsync(0);
    writePref('on');
    read.mockResolvedValue({ notice: open });
    await Promise.all(events.map((event, i) => (i % 2 ? a : b).handle(event)));
    expect(sent).toHaveLength(1);
    a.stop();
    b.stop();
    read.mockResolvedValue({ notice: { ...open, version: 4, numbers: { share: 45 } } });
    const reload = start();
    await reload.handle(updated);
    reload.stop();
    expect(sent.splice(0)).toHaveLength(1);
    snapshots.push(JSON.stringify(localStorage));
  }
  expect(snapshots[0]).toEqual(snapshots[1]);
});

it.each([
  { kind: 'expected' },
  { kind: 'missing' },
  { ended_at: 'now' },
  { acknowledged_at: 'now' },
])('rejects stale list candidates on fresh read %j', async (fields) => {
  read.mockResolvedValue({ notice: { ...open, ...fields } });
  await start().handle(updated);
  expect(read).toHaveBeenCalledWith({ params: { id: open.id } });
  expect(sent).toHaveLength(0);
});

it.each([{ acknowledged_at: 'now' }, { ended_at: 'now' }])(
  'never repeats after reversal of %j, whether or not polled',
  async (fields) => {
    const states = [];
    for (const observe of [true, false]) {
      localStorage.clear();
      writePref('on');
      read.mockResolvedValue({ notice: open });
      const tab = start();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(1);
      read.mockResolvedValue({ notice: { ...open, ...fields } });
      if (observe) await vi.advanceTimersByTimeAsync(60000);
      read.mockResolvedValue({ notice: open });
      await vi.advanceTimersByTimeAsync(60000);
      await tab.handle(updated);
      tab.stop();
      expect(sent.splice(0)).toHaveLength(1);
      states.push(JSON.stringify(localStorage));
    }
    expect(states[0]).toEqual(states[1]);
  },
);

it('uses current acknowledgement, never historical growth wording, on a first send', async () => {
  read.mockResolvedValue({ notice: { ...open, acknowledged_at: 'then' } });
  const tab = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toHaveLength(0);
  read.mockResolvedValue({ notice: { ...open, numbers: { ...open.numbers, prior_at: 'then' } } });
  await tab.handle(updated);
  await vi.advanceTimersByTimeAsync(60000);
  expect(sent).toHaveLength(1);
});

it('stays silent without permission or fresh data and rechecks opt-in after reading', async () => {
  Desktop.permission = 'denied';
  const tab = start();
  await tab.handle(raised);
  Desktop.permission = 'granted';
  list.mockRejectedValueOnce(new Error('offline'));
  await tab.handle(updated);
  read.mockImplementationOnce(() => {
    writePref('off');
    return { notice: open };
  });
  await tab.handle(updated);
  writePref('on');
  read.mockResolvedValue({ notice: { ...open, ended_at: 'then' } });
  await tab.handle(updated);
  expect(sent).toHaveLength(0);
  expect(Desktop.requestPermission).not.toHaveBeenCalled();
});

it('ignores late lock grants and reads after the claiming tab stops', async () => {
  const grants: (() => void)[] = [];
  vi.stubGlobal('navigator', {
    locks: {
      request: (_key: string, _options: unknown, grant: () => void) => {
        grants.push(grant);
        return Promise.resolve();
      },
    },
  });
  const first = start();
  const second = start();
  first.stop();
  grants[0]!();
  expect(first.isClaimed).toBe(false);
  read.mockImplementationOnce(() => {
    second.stop();
    return { notice: open };
  });
  grants[1]!();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(0);
});

it('silently ignores unsupported notifications and unavailable permission', async () => {
  vi.stubGlobal('Notification', undefined);
  const tab = start();
  await tab.handle(raised);
  vi.stubGlobal('Notification', {
    get permission() {
      throw new Error('unavailable');
    },
  });
  await tab.handle(updated);
  expect(list).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
});
