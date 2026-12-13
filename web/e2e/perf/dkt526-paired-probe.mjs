// Temporary DKT-526 hosted comparison. One fresh fixture copy, server, and
// Chromium process per layout; no Work request is made before the navigation.
/* global window, location, document, MutationObserver */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';

const origin = 'http://127.0.0.1:7420';
const fixture = process.env.DOCKET_PROBE_FIXTURE;
const order = process.env.DOCKET_PROBE_ORDER;
const job = process.env.DOCKET_PROBE_JOB;
if (!fixture || !['AB', 'BA', 'TU', 'UT'].includes(order))
  throw Error('fixture and AB/BA or traced/untraced order required');
const traceComparison = order === 'TU' || order === 'UT';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cgroupRoot = process.env.DOCKET_PROBE_CGROUP_ROOT ?? '/sys/fs/cgroup';
const optionalText = (path) => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EACCES') return null;
    throw error;
  }
};
const cpuQuota = () => {
  const v2 = optionalText(`${cgroupRoot}/cpu.max`);
  if (v2 !== null) return v2;
  const quota = optionalText(`${cgroupRoot}/cpu/cpu.cfs_quota_us`);
  const period = optionalText(`${cgroupRoot}/cpu/cpu.cfs_period_us`);
  return quota !== null && period !== null ? `${quota} ${period}` : null;
};
const cpuStat = () =>
  optionalText(`${cgroupRoot}/cpu.stat`) ?? optionalText(`${cgroupRoot}/cpu/cpu.stat`);
const cpu = os.cpus();
const runner = {
  job,
  order,
  model: cpu[0]?.model,
  logicalCpus: cpu.length,
  mhz: cpu.map((core) => core.speed),
  totalMem: os.totalmem(),
  loadavg: os.loadavg(),
  cpuQuota: cpuQuota(),
  cpuStat: cpuStat(),
};
console.log(`PROBE_RUNNER ${JSON.stringify(runner)}`);
if (process.env.DOCKET_PROBE_PREFLIGHT === '1') process.exit(0);
const { chromium } = await import('@playwright/test');

function differencePaths(a, b, path = '$', out = []) {
  if (out.length >= 30 || Object.is(a, b)) return out;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}.length`);
    for (let i = 0; i < Math.min(a.length, b.length) && out.length < 30; i++)
      differencePaths(a[i], b[i], `${path}[*]`, out);
    return out;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (out.length >= 30) break;
      differencePaths(a[key], b[key], `${path}.${key.replace(/^[A-Z]+-\d+$/, '*')}`, out);
    }
    return out;
  }
  out.push(path);
  return out;
}

async function waitForServer(name) {
  for (let i = 0; i < 120; i++) {
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.ok) return;
    } catch {
      // The fresh container is still starting.
    }
    await sleep(250);
  }
  throw Error(`Health timeout: ${name}\n${docker('logs', name)}`);
}

async function ownerWrite() {
  const before = await fetch(`${origin}/api/items/PXF-1`);
  if (!before.ok) throw Error(`Read before owner write: ${before.status}`);
  const { item } = await before.json();
  const csrfCookie = before.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith('docket_csrf'))
    ?.split(';')[0];
  if (!csrfCookie) throw Error('Owner read did not issue a CSRF cookie');
  const csrf = decodeURIComponent(csrfCookie.slice(csrfCookie.indexOf('=') + 1));
  const response = await fetch(`${origin}/api/items/PXF-1`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      origin,
      cookie: csrfCookie,
      'x-docket-csrf': csrf,
    },
    body: JSON.stringify({ expected_version: item.version, title: `${item.title} (probe write)` }),
  });
  if (!response.ok) throw Error(`Owner write: ${response.status} ${await response.text()}`);
}

async function measure(variant, layout, postWrite, serial, mode) {
  const name = `dkt526-probe-${job}-${serial}`;
  const volume = name;
  const image = variant === 'A' ? 'docket:local' : 'docket:probe-b';
  docker('volume', 'create', volume);
  let browser;
  try {
    docker(
      'run',
      '--rm',
      '--user',
      'root',
      '-v',
      `${fixture}:/fixture:ro`,
      '-v',
      `${volume}:/data`,
      '--entrypoint',
      'sh',
      image,
      '-c',
      'cp -a /fixture/. /data/ && chown -R 10001:10001 /data',
    );
    docker(
      'run',
      '-d',
      '--name',
      name,
      '-p',
      '127.0.0.1:7420:7420',
      '-v',
      `${volume}:/data`,
      image,
    );
    await waitForServer(name);
    if (postWrite) await ownerWrite();

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      localStorage.setItem('docket.notifications', 'off');
      window.__probeLongTasks = [];
      window.__probeUi = {};
      const uiReady = () => {
        const marks = window.__probeUi;
        if (marks.project === undefined && document.querySelector('.scopebtn .nm')?.textContent?.trim())
          marks.project = performance.now();
        if (marks.needsYou === undefined && document.querySelector('[data-nav="overview"] .badge'))
          marks.needsYou = performance.now();
        if (marks.title === undefined && /^\(\d+\) Docket$/.test(document.title))
          marks.title = performance.now();
        if (marks.firstTitle === undefined && document.title)
          marks.firstTitle = performance.now();
      };
      new MutationObserver(uiReady).observe(document, { childList: true, subtree: true, characterData: true });
      uiReady();
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries())
          window.__probeLongTasks.push({ at: entry.startTime, ms: entry.duration });
      }).observe({ entryTypes: ['longtask'] });
      const ready = () => {
        const selector = location.search.includes('layout=list')
          ? '[data-layout="list"] tbody tr'
          : '.epic-board .epiccard';
        if (document.querySelector(selector) && window.__probeFirstLayout === undefined)
          window.__probeFirstLayout = performance.now();
      };
      new MutationObserver(ready).observe(document, { childList: true, subtree: true });
    });
    const page = await context.newPage();
    const clientMarkers = [];
    let workRequestCount = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/work') workRequestCount++;
    });
    page.on('console', (message) => {
      const match = message.text().match(/^(DKT526_(?:EARLY|RESOURCE)) (\{.*\})$/);
      if (!match) return;
      try {
        clientMarkers.push({ marker: match[1], ...JSON.parse(match[2]) });
      } catch {
        // The diagnostic marker is best effort; browser timing still records the request.
      }
    });
    const trace = [];
    let cdp;
    let complete;
    if (mode === 'T') {
      cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      cdp.on('Tracing.dataCollected', ({ value }) => trace.push(...value));
      complete = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.start', {
        categories: 'devtools.timeline,v8,blink.user_timing',
        transferMode: 'ReportEvents',
      });
    }
    const workResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/work',
    );
    const bootstrapResponse = page
      .waitForResponse((response) => new URL(response.url()).pathname === '/api/bootstrap', {
        timeout: 10_000,
      })
      .catch(() => null);
    const needsYouResponse = page
      .waitForResponse((response) => new URL(response.url()).pathname === '/api/needs-you', {
        timeout: 10_000,
      })
      .catch(() => null);
    const path = layout === 'list' ? '/work?layout=list' : '/work';
    await page.goto(`${origin}${path}`);
    await page.waitForFunction(() => window.__probeFirstLayout !== undefined);
    const timing = await page.evaluate(() => {
      const entries = performance.getEntriesByType('resource');
      const work = entries.find((entry) => new URL(entry.name).pathname === '/api/work');
      const bootstrap = entries.find((entry) => new URL(entry.name).pathname === '/api/bootstrap');
      const needsYou = entries.find((entry) => new URL(entry.name).pathname === '/api/needs-you');
      const scripts = entries.filter((entry) => entry.initiatorType === 'script');
      const main = [...scripts].sort((a, b) => b.decodedBodySize - a.decodedBodySize)[0];
      const navigation = performance.getEntriesByType('navigation')[0];
      return {
        timeOriginMs: performance.timeOrigin,
        layoutMs: window.__probeFirstLayout,
        navigationMs: navigation?.responseEnd ?? -1,
        workStartMs: work?.startTime ?? -1,
        workTtfbMs: work?.responseStart ?? -1,
        workEndMs: work?.responseEnd ?? -1,
        workDecodedBytes: work?.decodedBodySize ?? -1,
        bootstrap: bootstrap
          ? {
              start: bootstrap.startTime,
              firstByte: bootstrap.responseStart,
              end: bootstrap.responseEnd,
            }
          : null,
        needsYou: needsYou
          ? {
              start: needsYou.startTime,
              firstByte: needsYou.responseStart,
              end: needsYou.responseEnd,
            }
          : null,
        mainBundle: main
          ? {
              url: new URL(main.name).pathname,
              startMs: main.startTime,
              firstByteMs: main.responseStart,
              endMs: main.responseEnd,
              downloadMs: main.responseEnd - main.responseStart,
              transferBytes: main.transferSize,
              decodedBytes: main.decodedBodySize,
            }
          : null,
        scriptCount: scripts.length,
        longTasksBeforeWork: (window.__probeLongTasks ?? []).filter(
          (entry) => entry.at < (work?.startTime ?? 0),
        ),
      };
    });
    const response = await workResponse;
    const workBody = await response.body();
    const bootstrapReply = await bootstrapResponse;
    if (bootstrapReply) await bootstrapReply.body();
    const needsYouReply = await needsYouResponse;
    if (needsYouReply) await needsYouReply.body();
    await page.waitForTimeout(50);
    const finishedResources = await page.evaluate(() => {
      const resources = performance.getEntriesByType('resource');
      const entry = resources.find(
        (resource) => new URL(resource.name).pathname === '/api/bootstrap',
      );
      return entry
        ? { start: entry.startTime, firstByte: entry.responseStart, end: entry.responseEnd }
        : null;
    });
    if (finishedResources) timing.bootstrap = finishedResources;
    const ui = await page.evaluate(() => ({ ...window.__probeUi, finalTitle: document.title }));
    if (variant === 'B') await page.waitForTimeout(25);
    const metrics = cdp ? (await cdp.send('Performance.getMetrics')).metrics : [];
    if (cdp) {
      await cdp.send('Tracing.end');
      await complete;
    }
    const mainName = timing.mainBundle?.url.split('/').at(-1);
    const matching = trace.filter(
      (event) => mainName && JSON.stringify(event.args ?? {}).includes(mainName),
    );
    const traceTimings = {};
    for (const event of matching) {
      if (!event.dur) continue;
      traceTimings[event.name] = (traceTimings[event.name] ?? 0) + event.dur / 1000;
    }
    const pageMetrics = Object.fromEntries(
      metrics
        .filter((metric) =>
          ['ScriptDuration', 'V8CompileDuration', 'TaskDuration'].includes(metric.name),
        )
        .map((metric) => [metric.name, Math.round(metric.value * 1000)]),
    );
    const serverEvents = docker('logs', name)
      .split(/\r?\n/)
      .flatMap((line) => {
        const marker = line.indexOf('DKT526_SERVER ');
        if (marker < 0) return [];
        try {
          const data = JSON.parse(line.slice(marker + 'DKT526_SERVER '.length));
          return [{ ...data, atFromNavigationMs: data.at - timing.timeOriginMs }];
        } catch {
          return [];
        }
      });
    const result = {
      variant,
      mode,
      layout,
      postWrite,
      ...timing,
      ui,
      serverShareMs: timing.workTtfbMs - timing.workStartMs,
      browserShareMs: timing.layoutMs - (timing.workTtfbMs - timing.workStartMs),
      browserBeforeWorkMs: timing.workStartMs,
      browserAfterWorkMs: timing.layoutMs - timing.workEndMs,
      workTransferMs: timing.workEndMs - timing.workTtfbMs,
      workStatus: response.status(),
      workRequestCount,
      workBodyBytes: workBody.length,
      workBodySha256: createHash('sha256').update(workBody).digest('hex'),
      clientMarkers,
      serverEvents,
      bundleTraceMs: traceTimings,
      pageJsMs: pageMetrics,
      traceMainEventNames: [...new Set(matching.map((event) => event.name))],
      cpuMhz: os.cpus().map((core) => core.speed),
      cpuStat: cpuStat(),
    };
    Object.defineProperty(result, 'workJson', {
      value: JSON.parse(workBody.toString('utf8')),
      enumerable: false,
    });
    console.log(`PROBE_RESULT ${JSON.stringify(result)}`);
    if (response.status() !== 200 || timing.workStartMs < 0 || !timing.mainBundle)
      throw Error(`Missing Work or main bundle: ${variant} ${layout} ${postWrite}`);
    await context.close();
    return result;
  } finally {
    await browser?.close();
    try {
      docker('rm', '-f', name);
    } catch {
      // The container may have stopped itself.
    }
    docker('volume', 'rm', volume);
  }
}

let serial = 0;
const untracedMisses = [];
const pairedResults = new Map();
const diagnosticIssues = [];
for (const slot of order) {
  const variant = traceComparison ? 'B' : slot;
  const mode = traceComparison ? slot : 'U';
  for (const [layout, postWrite] of [
    ['board', false],
    ['list', false],
    ['board', true],
    ['list', true],
  ]) {
    serial++;
    const result = await measure(variant, layout, postWrite, serial, mode);
    pairedResults.set(`${variant}:${layout}:${postWrite}`, result);
    if (traceComparison && mode === 'U' && result.layoutMs >= 1_000)
      untracedMisses.push(
        `${layout}${postWrite ? ' post-write' : ' first'} ${Math.round(result.layoutMs)} ms`,
      );
  }
}
if (!traceComparison) {
  for (const [layout, postWrite] of [
    ['board', false],
    ['list', false],
    ['board', true],
    ['list', true],
  ]) {
    const a = pairedResults.get(`A:${layout}:${postWrite}`);
    const b = pairedResults.get(`B:${layout}:${postWrite}`);
    const sameBody = a.workBodySha256 === b.workBodySha256;
    const diffPaths = sameBody ? [] : [...new Set(differencePaths(a.workJson, b.workJson))];
    const oneRequest = a.workRequestCount === 1 && b.workRequestCount === 1;
    const earlyUsed = b.clientMarkers.some(
      (marker) => marker.marker === 'DKT526_EARLY' && marker.event === 'used',
    );
    const hasServerTiming = b.serverEvents.some(
      (event) => event.event === 'handler-start' && event.id === 'work.get',
    );
    console.log(
      `PROBE_PAIR ${JSON.stringify({ layout, postWrite, sameBody, diffPaths, oneRequest, earlyUsed, hasServerTiming, aMs: a.layoutMs, bMs: b.layoutMs })}`,
    );
    if ((!sameBody && !postWrite) || !oneRequest)
      diagnosticIssues.push(
        `${layout} ${postWrite}: body=${sameBody} one=${oneRequest} used=${earlyUsed} server=${hasServerTiming}`,
      );
  }
}
if (untracedMisses.length)
  throw Error(`Untraced first-attempt 1000 ms gate missed: ${untracedMisses.join(', ')}`);
if (diagnosticIssues.length) throw Error(`Diagnostic mismatch: ${diagnosticIssues.join(', ')}`);
