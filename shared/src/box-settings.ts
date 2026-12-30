import { z } from 'zod';
import { findSecret } from './secrets.js';

const whole = z.number().int().positive();
const plain = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !findSecret(s), 'Remove the secret from this field');
const size = z.strictObject({ vcpu: whole, ram_gib: whole, disk_gib: whole });
const rate = z.number().positive();
export const boxAccountSchema = z.strictObject({
  rates: z.strictObject({
    vcpu_hour: rate,
    ram_gib_hour: rate,
    disk_gib_hour: rate,
    free_disk_gib: z.number().int().nonnegative(),
    as_of: z.iso.date(),
    set_by_owner: z.boolean(),
  }),
  account_limits: size,
  region: plain.refine((s) => !/[\r\n\0]/.test(s), 'Use a single line').optional(),
  time_limits: z.strictObject({ create_min: whole, setup_min: whole, snapshot_min: whole }),
  provider_lifecycle: z.strictObject({ auto_stop_min: whole, auto_archive_min: whole }),
});
export const boxProjectSchema = z
  .strictObject({
    size,
    auto_delete_min: z.union([whole, z.literal('never')]),
    setup: plain.optional(),
    dockerfile: plain
      .refine(
        (s) =>
          !/^([/\\]|[a-z]:)/i.test(s) &&
          !s.split(/[/\\]/).some((p) => !p || p === '..' || p === '.') &&
          !s.includes('\0'),
        'Use a file inside this repository',
      )
      .optional(),
  })
  .refine((s) => s.setup || s.dockerfile, {
    path: ['setup'],
    message: 'Supply a setup command or Dockerfile',
  });
export type BoxAccount = z.infer<typeof boxAccountSchema>;
export type BoxProject = z.infer<typeof boxProjectSchema>;

/** Account preview and claim use the same unrounded rates. A snapshot name depends
 * on repository contents, so only the runner can supply it after checkout. */
export function resolveBoxSettings(
  account: BoxAccount,
  project: BoxProject,
  others: readonly BoxProject[] = [],
  snapshot?: string,
) {
  const { rates: r, account_limits: limits, provider_lifecycle: l, region } = account;
  const { size: s, auto_delete_min } = project;
  const hourly_price_usd =
    s.vcpu * r.vcpu_hour +
    s.ram_gib * r.ram_gib_hour +
    Math.max(0, s.disk_gib - r.free_disk_gib) * r.disk_gib_hour;
  const largest = { ...s };
  for (const { size } of others)
    for (const k of ['vcpu', 'ram_gib', 'disk_gib'] as const)
      largest[k] = Math.max(largest[k], size[k]);
  const suggested_slots = Math.floor(
    Math.min(
      limits.vcpu / largest.vcpu,
      limits.ram_gib / largest.ram_gib,
      limits.disk_gib / largest.disk_gib,
    ),
  );
  const create_flags = [
    ...(region ? ['--region', region] : []),
    '--auto-stop',
    String(l.auto_stop_min),
    '--auto-archive',
    String(l.auto_archive_min),
    '--cpu',
    String(s.vcpu),
    '--memory',
    String(s.ram_gib),
    '--disk',
    String(s.disk_gib),
    '--auto-delete',
    String(auto_delete_min),
    ...(project.dockerfile && snapshot ? ['--snapshot', snapshot] : []),
  ];
  return { hourly_price_usd, suggested_slots, create_flags };
}
