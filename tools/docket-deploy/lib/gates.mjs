/**
 * The host gates (FR-002), re-read before every stage. An unreadable gate is a
 * red gate: any failure to read one holds the deploy.
 */
import { censusHolds, readCensus } from './census.mjs';
import { must, readyz } from './proc.mjs';

/** Free physical memory in GiB: CIM on Windows, MemAvailable on Linux. */
export async function freeRamGiB(sys) {
  if (sys.platform === 'win32') {
    const out = await must(
      sys,
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory',
      ],
      { timeout: 60_000 },
    );
    const kb = Number(out.trim().replace(',', '.'));
    if (!Number.isFinite(kb)) throw new Error(`free memory unreadable: ${out.trim().slice(0, 60)}`);
    return kb / 1024 / 1024;
  }
  const info = sys.readFile('/proc/meminfo').toString('utf8');
  const m = info.match(/^MemAvailable:\s+(\d+)\s+kB/m);
  if (!m) throw new Error('MemAvailable missing from /proc/meminfo');
  return Number(m[1]) / 1024 / 1024;
}

/** `[{ name, args }]` for every process, names without `.exe`. */
async function processes(sys) {
  if (sys.platform === 'win32') {
    const out = await must(
      sys,
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process | Select-Object Name,CommandLine | ConvertTo-Json -Compress',
      ],
      { timeout: 60_000 },
    );
    const list = JSON.parse(out.trim() || '[]');
    return (Array.isArray(list) ? list : [list]).map((p) => ({
      name: String(p.Name ?? '').replace(/\.exe$/i, ''),
      args: String(p.CommandLine ?? ''),
    }));
  }
  const out = await must(sys, 'ps', ['-eo', 'comm=,args='], { timeout: 30_000 });
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, ...rest] = l.trim().split(/\s+/);
      return { name, args: rest.join(' ') };
    });
}

/** Heavy processes from the setting. An entry "chrome --headless" means name plus argument. */
export async function heavyProcesses(sys, list) {
  if (!list.length) return [];
  const procs = await processes(sys);
  const found = [];
  for (const entry of list) {
    const [name, ...need] = entry.split(' ');
    const arg = need.join(' ');
    const n = procs.filter(
      (p) => p.name.toLowerCase() === name.toLowerCase() && (!arg || p.args.includes(arg)),
    ).length;
    if (n) found.push(`${entry} x${n}`);
  }
  return found;
}

export async function runningContainers(sys) {
  const out = await must(sys, 'docker', ['ps', '--format', '{{.Names}}'], { timeout: 30_000 });
  return out.split(/\s+/).filter(Boolean);
}

/**
 * Read every gate. Returns `{ holds, census, facts }`; `holds` empty means green.
 * `ctx`: `{ ownRun, baseline, phase }`.
 */
export async function readGates(sys, cfg, ctx = {}) {
  const facts = {};
  const rule = ctx.stageOnly ? 'quiet' : cfg.runsRule;
  let census;
  try {
    facts.free_gib = Math.round((await freeRamGiB(sys)) * 100) / 100;
    facts.heavy = rule === 'live' ? [] : await heavyProcesses(sys, cfg.heavyProcesses);
    facts.containers = await runningContainers(sys);
    census = await readCensus(sys, cfg.container, {
      windowS: cfg.agentWriteWindowS,
      ownRun: ctx.ownRun,
    });
    facts.ready = await readyz(sys, cfg.url);
  } catch (err) {
    return { holds: [`gate could not be read: ${err?.message ?? err}`], census: null, facts };
  }
  facts.open = census.open.length;
  facts.parked = census.parked.length;
  facts.leases = census.leases.length;
  facts.agent_writes = census.writes.length;
  const holds = [];
  const missing = cfg.expectedContainers.filter((c) => !facts.containers.includes(c));
  if (missing.length) holds.push(`containers missing: ${missing.join(', ')}`);
  if (facts.free_gib < cfg.minFreeRamGiB) {
    holds.push(`free RAM ${facts.free_gib} GiB is below ${cfg.minFreeRamGiB} GiB`);
  }
  if (facts.heavy.length) holds.push(`heavy processes running: ${facts.heavy.join(', ')}`);
  holds.push(
    ...censusHolds(census, {
      rule,
      ownRun: ctx.ownRun,
      baseline: ctx.baseline,
      phase: ctx.phase,
      allowEndedRuns: ctx.allowEndedRuns,
      requireParked: ctx.requireParked,
      skipParked: ctx.skipParked,
      skipOpenRuns: ctx.skipOpenRuns,
      skipLeases: ctx.skipLeases,
      skipAgentWrites: ctx.skipAgentWrites,
      now: sys.now(),
    }),
  );
  if (!facts.ready) holds.push('readyz is not ready');
  delete facts.containers;
  return { holds, census, facts };
}
