const { appendFileSync } = require('node:fs');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const histogram = monitorEventLoopDelay({ resolution: 10 });
histogram.enable();
const fullRun = monitorEventLoopDelay({ resolution: 10 });
fullRun.enable();
let prior = process.cpuUsage();
let priorAt = process.hrtime.bigint();
setInterval(() => {
  const now = process.hrtime.bigint();
  const cpu = process.cpuUsage(prior);
  const elapsedUs = Number(now - priorAt) / 1000;
  appendFileSync(
    '/data/dkt393-lag.jsonl',
    JSON.stringify({
      at: new Date().toISOString(),
      max_ms: histogram.max / 1e6,
      p95_ms: histogram.percentile(95) / 1e6,
      full_p95_ms: fullRun.percentile(95) / 1e6,
      cpu_pct: ((cpu.user + cpu.system) / elapsedUs) * 100,
    }) + '\n',
  );
  histogram.reset();
  prior = process.cpuUsage();
  priorAt = now;
}, 1000).unref();
