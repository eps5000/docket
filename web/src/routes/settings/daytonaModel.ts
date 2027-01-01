import { resolveBoxSettings, type BoxAccount, type BoxProject } from '@docket/shared';
import type { Machine } from '../agents/workersModel';

// DKT-731 planning set v3. Only dated prices and runner timeouts are suggestions.
const prices = {
  vcpu_hour: 0.0504,
  ram_gib_hour: 0.0162,
  disk_gib_hour: 0.000108,
  free_disk_gib: 5,
  as_of: '2026-12-15',
  set_by_owner: false,
};
export function daytonaDraft(machine: Machine | null, project?: BoxProject) {
  const account = (machine?.config as { box_settings?: BoxAccount } | undefined)?.box_settings;
  const rates = account?.rates ?? prices;
  const limits = account?.account_limits;
  const time = account?.time_limits;
  const life = account?.provider_lifecycle;
  const minutes = project?.auto_delete_min;
  const unit = minutes === 'never' ? 'never' : minutes && minutes % 1440 === 0 ? 'days' : 'hours';
  return {
    name: machine?.name ?? '',
    shared: machine?.project_key === null,
    slots: String(machine?.slots ?? ''),
    weekly_cap_usd: String(machine?.weekly_cap_usd ?? ''),
    region: account?.region ?? '',
    create_min: String(time?.create_min ?? 8),
    setup_min: String(time?.setup_min ?? 15),
    snapshot_min: String(time?.snapshot_min ?? 30),
    auto_stop_min: String(life?.auto_stop_min ?? 45),
    auto_archive_min: String((life?.auto_archive_min ?? 1440) / 1440),
    totalCpu: String(limits?.vcpu ?? ''),
    totalRam: String(limits?.ram_gib ?? ''),
    totalDisk: String(limits?.disk_gib ?? ''),
    vcpu_hour: String(rates.vcpu_hour),
    ram_gib_hour: String(rates.ram_gib_hour),
    disk_gib_hour: String(rates.disk_gib_hour),
    free_disk_gib: String(rates.free_disk_gib),
    as_of: rates.as_of,
    set_by_owner: rates.set_by_owner,
    vcpu: String(project?.size.vcpu ?? ''),
    ram_gib: String(project?.size.ram_gib ?? ''),
    disk_gib: String(project?.size.disk_gib ?? ''),
    unit,
    auto_delete_min:
      typeof minutes === 'number' ? String(minutes / (unit === 'days' ? 1440 : 60)) : '',
    setup: project?.setup ?? '',
    dockerfile: project?.dockerfile ?? '',
  };
}
export type Draft = ReturnType<typeof daytonaDraft>;
export function accountOf(d: Draft): BoxAccount {
  return {
    rates: {
      vcpu_hour: +d.vcpu_hour,
      ram_gib_hour: +d.ram_gib_hour,
      disk_gib_hour: +d.disk_gib_hour,
      free_disk_gib: +d.free_disk_gib,
      as_of: d.as_of,
      set_by_owner: d.set_by_owner,
    },
    account_limits: { vcpu: +d.totalCpu, ram_gib: +d.totalRam, disk_gib: +d.totalDisk },
    ...(d.region.trim() ? { region: d.region.trim() } : {}),
    time_limits: {
      create_min: +d.create_min,
      setup_min: +d.setup_min,
      snapshot_min: +d.snapshot_min,
    },
    provider_lifecycle: {
      auto_stop_min: +d.auto_stop_min,
      auto_archive_min: +d.auto_archive_min * 1440,
    },
  };
}
export function preview(d: Draft, others: BoxProject[]) {
  const account = accountOf(d);
  const settings: BoxProject = {
    size: { vcpu: +d.vcpu, ram_gib: +d.ram_gib, disk_gib: +d.disk_gib },
    auto_delete_min:
      d.unit === 'never' ? 'never' : +d.auto_delete_min * (d.unit === 'days' ? 1440 : 60),
    ...(d.setup.trim() ? { setup: d.setup.trim() } : {}),
    ...(d.dockerfile.trim() ? { dockerfile: d.dockerfile.trim() } : {}),
  };
  const { size } = settings;
  const keys = ['vcpu', 'ram_gib', 'disk_gib'] as const;
  const complete = (s: BoxProject['size']) =>
    keys.every((k) => Number.isSafeInteger(s[k]) && s[k] > 0);
  const limits = complete(account.account_limits);
  const sized = complete(size);
  const tier = limits && account.account_limits.vcpu <= 10;
  const tooBig =
    tier &&
    [settings, ...others].some(({ size: s }) => s.vcpu > 4 || s.ram_gib > 8 || s.disk_gib > 10);
  const { hourly_price_usd, suggested_slots } = resolveBoxSettings(account, settings, others);
  const slots = limits && sized ? suggested_slots : null;
  const parts = keys.map((k, i) => {
    const largest = Math.max(size[k], ...others.map((p) => p.size[k]));
    return (
      ['vCPU', 'memory', 'disk'][i] + ' allows ' + Math.floor(account.account_limits[k] / largest)
    );
  });
  return {
    account,
    settings,
    limits,
    sized,
    tier,
    tooBig,
    slots,
    parts,
    price: sized ? hourly_price_usd : null,
  };
}
