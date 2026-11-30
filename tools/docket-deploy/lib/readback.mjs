/**
 * Readback (FR-008): read what actually runs after the swap. A clean compose exit
 * proves nothing; the digest, tools, migrations, restarts and runs must match.
 */
import { readGates } from './gates.mjs';
import { mcpTools, must, waitReady } from './proc.mjs';

/** Returns `{ holds, facts }`; `holds` empty means the new version is live and right. */
export async function readback(
  sys,
  cfg,
  { ref, expected, baseline, ownRun, overrideBefore, readOverride, allowEndedRuns, requireParked },
) {
  if (!(await waitReady(sys, cfg.url, cfg.readyTimeoutS * 1000))) {
    return { holds: [`not ready within ${cfg.readyTimeoutS} s`], facts: {} };
  }
  const gates = await readGates(sys, cfg, {
    ownRun,
    baseline,
    phase: 'readback',
    allowEndedRuns,
    requireParked,
  });
  if (!gates.census) return { holds: gates.holds, facts: gates.facts };
  const holds = [...gates.holds];
  const facts = { ...gates.facts };
  const [cfgImage, imageId, status, restarts] = (
    await must(sys, 'docker', [
      'inspect',
      cfg.container,
      '--format',
      '{{.Config.Image}}|{{.Image}}|{{.State.Status}}|{{.RestartCount}}',
    ])
  )
    .trim()
    .split('|');
  const wantId = (
    await must(sys, 'docker', ['image', 'inspect', ref, '--format', '{{.Id}}'])
  ).trim();
  facts.image = cfgImage;
  facts.status = status;
  facts.restarts = Number(restarts);
  if (cfgImage !== ref || imageId !== wantId)
    holds.push(`running image is not the digest (${cfgImage})`);
  if (status !== 'running' || restarts !== '0')
    holds.push(`container ${status} with ${restarts} restarts`);
  let tools = [];
  try {
    tools = await mcpTools(sys, cfg.url);
  } catch (err) {
    holds.push(`tools could not be read: ${err?.message ?? err}`);
  }
  facts.tools = tools.length;
  if (tools.length !== expected.tools)
    holds.push(`tools ${tools.length}, expected ${expected.tools}`);
  const missing = cfg.requiredTools.filter((t) => !tools.includes(t));
  if (missing.length) holds.push(`required tools missing: ${missing.join(', ')}`);
  facts.migrations = gates.census.migrations;
  if (gates.census.migrations !== expected.migrations) {
    holds.push(`migrations ${gates.census.migrations}, expected ${expected.migrations}`);
  }
  if (overrideBefore && !overrideBefore.equals(readOverride()))
    holds.push('the override file changed');
  if (ownRun) facts.own_run = gates.census.own?.state ?? 'missing';
  if (baseline) {
    facts.runs_ended = gates.census.restarted
      .filter((r) => !baseline.restarted.includes(r.id))
      .map((r) => r.id);
    facts.parked_kept = baseline.parkedIds.every((id) =>
      gates.census.parked.some((r) => r.id === id),
    );
  }
  return { holds, facts };
}
