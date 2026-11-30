/**
 * `watch` (replaces post_deploy_watch.py): sample `/healthz` for a while after a
 * deploy, then time a few read endpoints and take the run census. Read-only.
 */
import { readCensus } from './census.mjs';

const ENDPOINTS = ['/', '/api/bootstrap', '/api/workspaces'];

export async function watch(sys, cfg, { seconds = cfg.watchSeconds, intervalMs = 500 } = {}) {
  const samples = [];
  let failures = 0;
  const end = sys.now() + seconds * 1000;
  while (sys.now() < end) {
    const t = sys.now();
    try {
      const res = await sys.http(cfg.url + '/healthz', { timeout: 10_000 });
      if (res.status === 200) samples.push(sys.now() - t);
      else failures++;
    } catch {
      failures++;
    }
    await sys.sleep(intervalMs);
  }
  samples.sort((a, b) => a - b);
  const health = {
    samples: samples.length,
    failures,
    p50_ms: samples.length ? samples[Math.floor(samples.length / 2)] : null,
    max_ms: samples.length ? samples[samples.length - 1] : null,
  };
  const endpoints = [];
  for (const path of ENDPOINTS) {
    const t = sys.now();
    try {
      const res = await sys.http(cfg.url + path);
      endpoints.push({ path, status: res.status, ms: sys.now() - t, bytes: res.text.length });
    } catch (err) {
      endpoints.push({ path, error: String(err?.message ?? err).slice(0, 120) });
    }
  }
  let runs = null;
  try {
    const c = await readCensus(sys, cfg.container, { windowS: seconds });
    runs = {
      open: c.open.length,
      parked: c.parked.length,
      restarted: c.restarted.length,
      agent_writes: c.writes.length,
    };
  } catch (err) {
    runs = { error: String(err?.message ?? err).slice(0, 120) };
  }
  const healthy = health.samples > 0 && failures === 0 && endpoints.every((e) => e.status === 200);
  return { healthy, health, endpoints, runs };
}
