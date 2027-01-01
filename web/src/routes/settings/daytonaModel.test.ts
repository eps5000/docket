import { expect, it } from 'vitest';
import { boxAccountSchema, boxProjectSchema } from '@docket/shared';
import { workersFixture } from '../agents/workers.fixture';
import { accountOf, daytonaDraft, preview } from './daytonaModel';

const project = {
  size: { vcpu: 2, ram_gib: 4, disk_gib: 10 },
  auto_delete_min: 60,
  setup: 'echo ready',
};
const draft = {
  ...daytonaDraft(null, project),
  totalCpu: '100',
  totalRam: '200',
  totalDisk: '300',
};

it.each([31, 62, 246, 504, Number.MAX_SAFE_INTEGER])(
  'preserves %i stored minutes on an unrelated edit',
  (minutes) => {
    const account = accountOf(draft);
    account.provider_lifecycle.auto_archive_min = minutes;
    const machine = workersFixture(0).box({
      config: {
        provider: 'daytona',
        create: ['create'],
        reach: ['reach'],
        list: ['list'],
        delete: ['delete'],
        box_settings: account,
      },
    });
    const loaded = daytonaDraft(machine, { ...project, auto_delete_min: minutes });
    const result = preview({ ...loaded, setup: 'echo changed', region: 'us' }, []);
    expect(boxProjectSchema.parse(result.settings).auto_delete_min).toBe(minutes);
    expect(boxAccountSchema.parse(result.account).provider_lifecycle.auto_archive_min).toBe(
      minutes,
    );
  },
);

it.each([
  ['4.1', 'hours', 246],
  ['0.35', 'days', 504],
] as const)('saves %s %s as exact minutes', (value, unit, minutes) => {
  const { settings } = preview({ ...draft, unit, auto_delete_min: value }, []);
  expect(boxProjectSchema.parse(settings).auto_delete_min).toBe(minutes);
});

it('saves 0.35 archive days as 504 minutes', () => {
  const account = accountOf({ ...draft, auto_archive_min: '0.35' });
  expect(boxAccountSchema.parse(account).provider_lifecycle.auto_archive_min).toBe(504);
});

it.each(['0.001', '0.0000001', '0', '-1'])(
  'refuses %s without rounding it into a valid delay',
  (value) => {
    const result = preview({ ...draft, auto_delete_min: value, auto_archive_min: value }, []);
    expect(boxProjectSchema.safeParse(result.settings).success).toBe(false);
    expect(boxAccountSchema.safeParse(result.account).success).toBe(false);
  },
);
