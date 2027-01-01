import { expect, it } from 'vitest';
import { resolveBoxSettings, boxProjectSchema, boxAccountSchema } from '../src/box-settings.js';
const account = {
  account_limits: { vcpu: 96, ram_gib: 192, disk_gib: 120 },
  rates: {
    vcpu_hour: 0.0504,
    ram_gib_hour: 0.0162,
    disk_gib_hour: 0.000108,
    free_disk_gib: 5,
    as_of: '2026-12-01',
    set_by_owner: false,
  },
  time_limits: { create_min: 8, setup_min: 15, snapshot_min: 30 },
  provider_lifecycle: { auto_stop_min: 45, auto_archive_min: 1440 },
};
const project = {
  size: { vcpu: 8, ram_gib: 16, disk_gib: 10 },
  auto_delete_min: 'never' as const,
  dockerfile: 'box/Dockerfile',
};
it('prices the selected size but suggests capacity across all sizes', () => {
  const result = resolveBoxSettings(account, project);
  expect(result.hourly_price_usd).toBeCloseTo(0.66294, 7);
  expect(result.suggested_slots).toBe(12);
  expect(result.create_flags).not.toContain('--region');
  const other = { ...project, size: { vcpu: 4, ram_gib: 8, disk_gib: 5 } };
  const preview = resolveBoxSettings(
    { ...account, account_limits: { ...account.account_limits, disk_gib: 1000 } },
    other,
    [project],
    'image',
  );
  expect(preview.suggested_slots).toBe(12);
  expect(preview.hourly_price_usd).toBeCloseTo(0.3312, 7);
  expect(preview.create_flags.slice(-4)).toEqual(['--auto-delete', 'never', '--snapshot', 'image']);
});
it('requires positive whole sizes and minutes, and a safe tool source', () => {
  expect(boxProjectSchema.parse(project)).toEqual(project);
  expect(boxAccountSchema.parse(account)).toEqual(account);
  for (const bad of [undefined, 0, -1, 1.5, '1']) {
    expect(boxProjectSchema.safeParse({ ...project, auto_delete_min: bad }).success).toBe(false);
    expect(
      boxProjectSchema.safeParse({ ...project, size: { ...project.size, vcpu: bad } }).success,
    ).toBe(false);
  }
  for (const dockerfile of [
    undefined,
    '',
    '../Dockerfile',
    'C:\\file',
    '/file',
    'sk-' + 'x'.repeat(24),
  ])
    expect(boxProjectSchema.safeParse({ ...project, dockerfile }).success).toBe(false);
  expect(boxProjectSchema.safeParse({ ...project, setup: 'sk-' + 'x'.repeat(24) }).success).toBe(
    false,
  );
});
