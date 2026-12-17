/** Unit tests for the CI planner and gates: `node --test .github/ci/ci.test.mjs`. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, it } from 'node:test';
import { checkShardCoverage, decideGate, GATE_JOBS } from './gate.mjs';
import { DIRS, EXCLUDED, ROUTES, rerunFiles, SERVER, splitParts } from './no-egress-files.mjs';
import { buildMatrix, classify, findPassedTree } from './plan.mjs';
import { affectedAreas, assignShards, buildWebGraph, selectSpecs, specUrls } from './select.mjs';
import { summarize } from './shard-report.mjs';

const REPO = 'owner/repo';
const results = (jobs, result) => Object.fromEntries(jobs.map((job) => [job, { result }]));
const planned = (mode, extra = {}) => ({
  plan: {
    result: 'success',
    outputs: { mode, run_e2e: 'true', run_system: 'true', reason: 'test', ...extra },
  },
});

it('requires the PR compatibility guard before a PR can enter the merge queue', () => {
  const mergify = readFileSync('.mergify.yml', 'utf8');
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const queue = mergify.match(/queue_conditions:\s*\n([\s\S]*?)\n\s*merge_conditions:/)?.[1];
  assert.match(queue ?? '', /check-success=build/);
  assert.match(queue ?? '', /check-success=e2e/);
  const unit = workflow.split(/^  unit:\s*$/m)[1]?.split(/^  [a-z][\w-]*:\s*$/m)[0];
  assert.match(unit ?? '', /fetch-depth: 0/);
  assert.match(unit ?? '', /pnpm --filter @docket\/shared --filter @docket\/web test/);
  const build = workflow.split(/^  build:\s*$/m)[1]?.split(/^  [a-z][\w-]*:\s*$/m)[0];
  assert.match(build ?? '', /needs: \[[^\]]*\bunit\b[^\]]*\]/);
  assert.match(workflow, /pull_request:\s*\n\s*types: \[[^\]]*synchronize/);
});

describe('gates', () => {
  for (const gate of ['build', 'e2e']) {
    it(`${gate} passes only when every job succeeded`, () => {
      const needs = { ...planned('queue'), ...results(GATE_JOBS[gate], 'success') };
      assert.equal(decideGate(gate, needs).ok, true);
    });

    for (const job of GATE_JOBS[gate]) {
      for (const bad of ['failure', 'cancelled', 'skipped']) {
        it(`${gate} fails when ${job} is ${bad}`, () => {
          const needs = {
            ...planned('queue'),
            ...results(GATE_JOBS[gate], 'success'),
            [job]: { result: bad },
          };
          assert.equal(decideGate(gate, needs).ok, false);
        });
      }
      it(`${gate} fails when ${job} is missing`, () => {
        const needs = { ...planned('queue'), ...results(GATE_JOBS[gate], 'success') };
        delete needs[job];
        assert.equal(decideGate(gate, needs).ok, false);
      });
    }

    for (const bad of ['failure', 'cancelled', 'skipped']) {
      it(`${gate} fails when plan is ${bad}`, () => {
        const needs = {
          plan: { result: bad, outputs: {} },
          ...results(GATE_JOBS[gate], 'success'),
        };
        assert.equal(decideGate(gate, needs).ok, false);
      });
    }

    it(`${gate} accepts skipped jobs only for a proven tree match`, () => {
      const skipped = results(GATE_JOBS[gate], 'skipped');
      const match = planned('tree-match', { run_e2e: 'false', run_system: 'false' });
      assert.equal(decideGate(gate, { ...match, ...skipped }).ok, true);
      assert.equal(decideGate(gate, { ...planned('full'), ...skipped }).ok, false);
      assert.equal(decideGate(gate, { ...planned('queue'), ...skipped }).ok, false);
    });

    it(`${gate} fails a tree match where a job ran and failed`, () => {
      const match = planned('tree-match', { run_e2e: 'false', run_system: 'false' });
      const needs = { ...match, ...results(GATE_JOBS[gate], 'skipped') };
      needs[GATE_JOBS[gate][0]] = { result: 'failure' };
      assert.equal(decideGate(gate, needs).ok, false);
    });
  }

  it('e2e on a PR accepts skipped browser jobs only when the plan skipped them', () => {
    const none = planned('pr', { run_e2e: 'false', run_system: 'false' });
    const needs = {
      ...none,
      image: { result: 'success' },
      'e2e-shard': { result: 'skipped' },
      'e2e-system': { result: 'skipped' },
      'perf-browser': { result: 'success' },
    };
    assert.equal(decideGate('e2e', needs).ok, true);
    const wanted = { ...needs, ...planned('pr', { run_e2e: 'true', run_system: 'false' }) };
    assert.equal(decideGate('e2e', wanted).ok, false);
  });

  it('a failed or skipped canonical browser perf job blocks the e2e gate', () => {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      const needs = { ...planned('queue'), ...results(GATE_JOBS.e2e, 'success') };
      needs['perf-browser'] = { result };
      assert.equal(decideGate('e2e', needs).ok, false);
    }
  });

  it('a queue or full run that planned no browser jobs fails', () => {
    for (const mode of ['queue', 'full']) {
      const needs = {
        ...planned(mode, { run_e2e: 'false' }),
        ...results(GATE_JOBS.e2e, 'skipped'),
      };
      assert.equal(decideGate('e2e', needs).ok, false);
    }
  });

  it('full-suite never passes on a partial PR run', () => {
    const needs = { ...planned('pr'), build: { result: 'success' }, e2e: { result: 'success' } };
    assert.equal(decideGate('full-suite', needs).ok, false);
  });

  it('full-suite needs both aggregates', () => {
    for (const mode of ['queue', 'full']) {
      const good = { ...planned(mode), build: { result: 'success' }, e2e: { result: 'success' } };
      assert.equal(decideGate('full-suite', good).ok, true);
      for (const job of ['build', 'e2e']) {
        for (const bad of ['failure', 'cancelled', 'skipped']) {
          assert.equal(decideGate('full-suite', { ...good, [job]: { result: bad } }).ok, false);
        }
      }
    }
  });

  it('an unknown mode fails', () => {
    const needs = { ...planned('surprise'), ...results(GATE_JOBS.build, 'success') };
    assert.equal(decideGate('build', needs).ok, false);
  });
});

describe('shard coverage', () => {
  const spec = (over = {}) => ({ expected: 2, unexpected: 0, flaky: 0, skipped: 0, ...over });

  it('passes when each planned spec ran once', () => {
    const result = checkShardCoverage(
      ['a.spec.ts', 'b.spec.ts'],
      [
        { shard: 1, specs: { 'a.spec.ts': spec() } },
        { shard: 2, specs: { 'b.spec.ts': spec({ flaky: 1 }) } },
      ],
    );
    assert.equal(result.ok, true);
    assert.equal(result.flaky, 1);
  });

  it('fails on a missing, duplicated, unplanned or failed spec', () => {
    const planned = ['a.spec.ts', 'b.spec.ts'];
    const a = { shard: 1, specs: { 'a.spec.ts': spec() } };
    assert.equal(checkShardCoverage(planned, [a]).ok, false);
    assert.equal(
      checkShardCoverage(planned, [
        a,
        { shard: 2, specs: { 'a.spec.ts': spec(), 'b.spec.ts': spec() } },
      ]).ok,
      false,
    );
    assert.equal(
      checkShardCoverage(['a.spec.ts'], [a, { shard: 2, specs: { 'c.spec.ts': spec() } }]).ok,
      false,
    );
    assert.equal(
      checkShardCoverage(
        ['a.spec.ts'],
        [{ shard: 1, specs: { 'a.spec.ts': spec({ unexpected: 1 }) } }],
      ).ok,
      false,
    );
  });

  it('reads a Playwright JSON report', () => {
    const summary = summarize(
      {
        stats: { duration: 10 },
        suites: [
          {
            file: 'a.spec.ts',
            specs: [{ file: 'a.spec.ts', tests: [{ status: 'expected' }, { status: 'flaky' }] }],
            suites: [{ specs: [{ file: 'a.spec.ts', tests: [{ status: 'unexpected' }] }] }],
          },
        ],
      },
      3,
    );
    assert.deepEqual(summary.specs['a.spec.ts'], {
      expected: 1,
      unexpected: 1,
      flaky: 1,
      skipped: 0,
    });
  });
});

describe('spec selection', () => {
  const specs = ['a11y.spec.ts', 'smoke.spec.ts', 'us7-work.spec.ts', 'us3-review.spec.ts'];
  const specSources = new Map([
    ['a11y.spec.ts', 'await page.goto(path);'],
    ['smoke.spec.ts', "await page.goto('/');"],
    ['us7-work.spec.ts', "await page.goto('/work?layout=list');"],
    ['us3-review.spec.ts', "await page.goto('/review/1');"],
  ]);
  const webGraph = buildWebGraph(
    new Map([
      ['web/src/main.tsx', "import './app/router';"],
      [
        'web/src/app/router.tsx',
        "import { Work } from '../routes/work/Work';\nimport { R } from '../routes/review/R';",
      ],
      ['web/src/app/Header.tsx', "import { Logo } from '../components/Logo';"],
      ['web/src/components/Logo.tsx', ''],
      ['web/src/components/Chip.tsx', ''],
      ['web/src/routes/work/Work.tsx', "import { Chip } from '../../components/Chip';"],
      ['web/src/routes/work/Work.test.tsx', "import { Work } from './Work';"],
      ['web/src/routes/review/R.tsx', ''],
      ['web/src/lib/orphan.ts', ''],
    ]),
  );
  const select = (...changed) => selectSpecs({ changed, specs, specSources, webGraph });

  for (const file of [
    'shared/src/index.ts',
    'server/src/app.ts',
    'package.json',
    'pnpm-lock.yaml',
    '.github/workflows/ci.yml',
    '.github/ci/plan.mjs',
    '.mergify.yml',
    'docker/Dockerfile',
    'web/playwright.config.ts',
    'web/package.json',
    'web/e2e/fixtures/index.ts',
    'web/e2e/global-setup.ts',
    'docs/templates/AGENTS-docket.md',
    'design/sample-data.json',
    'skills/docket-worker/SKILL.md',
    'tools/docket-relay/x.ps1',
    'web/src/main.tsx',
    'web/src/app/Header.tsx',
    'web/src/components/Logo.tsx',
    'web/src/lib/orphan.ts',
    'web/src/routes/work/Deleted.tsx',
    'something/new.txt',
  ]) {
    it(`falls back to everything for ${file}`, () => {
      const result = select('docs/README.md', file);
      assert.equal(result.scope, 'all');
      assert.deepEqual(result.specs, specs);
    });
  }

  it('falls back to everything when the changed files are unknown', () => {
    assert.equal(select().scope, 'all');
    assert.equal(selectSpecs({ changed: null, specs, specSources, webGraph }).scope, 'all');
  });

  it('runs no browser spec for documents only', () => {
    const result = select('docs/BUILD_SPEC.md', 'README.md', 'specs/001/spec.md');
    assert.equal(result.scope, 'none');
  });

  it('runs no browser spec for a web unit test', () => {
    assert.equal(select('web/src/routes/work/Work.test.tsx').scope, 'none');
  });

  it('runs just the spec that changed', () => {
    assert.deepEqual(select('web/e2e/us3-review.spec.ts').specs, ['us3-review.spec.ts']);
  });

  it('follows imports to the route, plus smoke and specs it cannot read', () => {
    const result = select('web/src/components/Chip.tsx');
    assert.equal(result.scope, 'some');
    assert.deepEqual(result.specs, ['a11y.spec.ts', 'smoke.spec.ts', 'us7-work.spec.ts']);
  });

  it('reads literal goto targets, and refuses dynamic ones', () => {
    assert.deepEqual([...specUrls("a.goto('/work?x=1'); a.goto('/')")].sort(), ['/', '/work']);
    assert.equal(specUrls('a.goto(path)'), null);
    assert.equal(specUrls("a.goto('/work'); a.goto(path)"), null);
    assert.equal(specUrls('no navigation'), null);
  });

  it('treats a shell import as reaching everything', () => {
    assert.equal(affectedAreas('web/src/components/Logo.tsx', webGraph), null);
  });
});

describe('shards', () => {
  const timings = { 'a.spec.ts': 60, 'b.spec.ts': 50, 'c.spec.ts': 40, 'd.spec.ts': 30 };

  it('uses every spec exactly once and balances by time', () => {
    const shards = assignShards(Object.keys(timings), timings, 2);
    assert.deepEqual(shards.flatMap((s) => s.specs).sort(), Object.keys(timings).sort());
    assert.ok(Math.abs(shards[0].seconds - shards[1].seconds) <= 20);
  });

  it('gives a new spec a typical duration', () => {
    const matrix = buildMatrix(['new.spec.ts', ...Object.keys(timings)], timings, 4);
    const listed = matrix.flatMap((row) => row.specs.split(' '));
    assert.equal(listed.length, 5);
    assert.ok(listed.includes('e2e/new.spec.ts'));
  });

  it('marks only the shard holding the kit spec', () => {
    const matrix = buildMatrix(['kit.spec.ts', ...Object.keys(timings)], timings, 4);
    assert.equal(matrix.filter((row) => row.kit).length, 1);
  });

  it('every server test file is in a directory a CI job runs', () => {
    const covered = new Set(['unit', 'integration', 'contract', 'perf']);
    const dirs = readdirSync('server/tests', { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'fixtures')
      .map((entry) => entry.name);
    assert.deepEqual(
      dirs.filter((dir) => !covered.has(dir)),
      [],
    );
    const loose = readdirSync('server/tests').filter((name) => name.endsWith('.test.ts'));
    assert.deepEqual(loose, []);
  });

  it('runs the first/post-write and canonical seven-sample Work specs in its own perf job', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    assert.match(
      workflow,
      /perf-browser:[\s\S]*?lscpu[\s\S]*?playwright test e2e\/perf-scale\.spec\.ts -g 'Work board and list cold first and post-write' --retries=0[\s\S]*?playwright test e2e\/perf\/canonical-first-layout\.spec\.ts --retries=0/,
    );
    assert.ok(GATE_JOBS.e2e.includes('perf-browser'));
  });

  it('browser install-deps jobs pin a supported runner', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const setup = readFileSync('.github/actions/e2e-setup/action.yml', 'utf8');
    assert.match(setup, /playwright install-deps chromium/);
    const jobs = workflow.split(/(?=^  [a-z][a-z0-9-]*:\s*$)/m);
    const browserJobs = jobs.filter((job) =>
      /\.\/\.github\/actions\/e2e-setup|playwright install-deps/.test(job),
    );
    assert.deepEqual(
      browserJobs.map((job) => job.match(/^  ([a-z][a-z0-9-]*):/m)?.[1]).sort(),
      ['e2e-shard', 'e2e-system', 'perf-browser'].sort(),
    );
    for (const job of browserJobs) {
      const name = job.match(/^  ([a-z][a-z0-9-]*):/m)?.[1];
      const runner = job.match(/^\s+runs-on:\s*(\S+)/m)?.[1];
      assert.notEqual(runner, 'ubuntu-latest', `${name} cannot use the moving runner`);
      assert.equal(runner, 'ubuntu-24.04', `${name} must use the pinned image`);
    }
  });

  it('limits every browser dependency install to Ubuntu package sources', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const setup = readFileSync('.github/actions/e2e-setup/action.yml', 'utf8');
    const browserJobs = workflow
      .split(/(?=^  [a-z][a-z0-9-]*:\s*$)/m)
      .filter((job) => /\.\/\.github\/actions\/e2e-setup|playwright install-deps/.test(job));
    assert.equal(browserJobs.length, 3);
    for (const job of browserJobs) {
      assert.match(job, /uses: \.\/\.github\/actions\/e2e-setup/);
      assert.doesNotMatch(job, /playwright install-deps/);
    }

    const guardStart = setup.indexOf('- name: Disable non-Ubuntu package sources');
    const installStart = setup.indexOf("- name: Install Chromium's system libraries");
    assert.ok(
      guardStart >= 0 && guardStart < installStart,
      'source guard must precede install-deps',
    );
    const guard = setup.slice(guardStart, installStart);
    assert.match(guard, /set -euo pipefail/);
    assert.match(guard, /\/etc\/apt\/sources\.list\.d\/\*\.list/);
    assert.match(guard, /\/etc\/apt\/sources\.list\.d\/\*\.sources/);
    assert.match(guard, /ubuntu\*\.list\|ubuntu\*\.sources/);
    assert.match(guard, /sudo mv -- "\$source" "\$source\.disabled-for-playwright"/);
    assert.doesNotMatch(guard, /\|\|\s*true/);
    const install = setup.slice(installStart, setup.indexOf('- name: Download the image'));
    assert.match(install, /playwright install-deps chromium/);
    assert.doesNotMatch(install, /\|\|\s*true/);
    assert.doesNotMatch(install, /continue-on-error:\s*true/);
  });

  it('reuses browser system packages and bounds a slow Ubuntu mirror without extending the shard', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const setup = readFileSync('.github/actions/e2e-setup/action.yml', 'utf8');
    const shard = workflow.split(/^  e2e-shard:\s*$/m)[1]?.split(/^  [a-z][\w-]*:\s*$/m)[0];
    assert.match(shard ?? '', /timeout-minutes: 20/);
    assert.match(setup, /Restore Chromium system package archives[\s\S]*?actions\/cache@v4/);
    assert.match(setup, /playwright-apt-lists/);
    assert.match(setup, /key: playwright-apt-.*steps\.apt-cache-date\.outputs\.date/);
    assert.match(setup, /restore-keys: playwright-apt-.*steps\.playwright\.outputs\.version/);
    assert.match(setup, /sudo cp -- .*\.deb \/var\/cache\/apt\/archives\//);
    assert.match(setup, /sudo apt-get autoclean/);
    assert.match(setup, /playwright-apt-archives" -maxdepth 1 -type f -name '\*\.deb' -delete/);
    assert.match(setup, /limit=80/);
    assert.match(
      setup,
      /if ! compgen -G "\$RUNNER_TEMP\/playwright-apt-archives\/\*\.deb"[\s\S]*?limit=240/,
    );
    assert.match(
      setup,
      /timeout --signal=TERM --kill-after=5s "\$\{limit\}s" pnpm --filter @docket\/web exec playwright install-deps chromium/,
    );
    assert.match(setup, /Slow Ubuntu package server/);
    const warm = readFileSync('.github/workflows/browser-cache.yml', 'utf8');
    assert.match(warm, /branches: \[main\]/);
    assert.match(warm, /runs-on: ubuntu-24\.04/);
    assert.match(warm, /uses: \.\/\.github\/actions\/e2e-setup[\s\S]*?packages-only: 'true'/);
  });
});

describe('server integration headroom', () => {
  it('runs both route halves, every other integration file, and canonical performance within the measured limit', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const routes = readFileSync('server/tests/integration/routes.test.ts', 'utf8');
    const job = workflow.split(/^  server-integration:\s*$/m)[1]?.split(/^  [a-z][\w-]*:\s*$/m)[0];
    assert.ok(job, 'server integration job exists');
    assert.match(job, /timeout-minutes: 15/);
    assert.match(job, /part: \[1, 2\]/);
    assert.match(
      job,
      /name: Integration files and first route half\s+if: matrix\.part == 1[\s\S]*?DOCKET_ROUTE_PART: '1'[\s\S]*?vitest run tests\/integration\s/,
    );
    assert.match(
      job,
      /name: Second route half\s+if: matrix\.part == 2[\s\S]*?DOCKET_ROUTE_PART: '2'[\s\S]*?vitest run tests\/integration\/routes\.test\.ts/,
    );
    assert.match(job, /name: Canonical owner-view performance\s+if: matrix\.part == 2/);
    assert.match(
      job,
      /name: Needs you question entries performance\s+if: matrix\.part == 2\s+run: .*vitest\.perf\.config\.ts tests\/perf\/dkt659-needs-you\.test\.ts/,
    );
    assert.match(routes, /ROUTE_IDS\.filter\(\(_, index\) => index % 2 === routePart - 1\)/);
  });
});

describe('no-network contract rerun (DKT-751)', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = workflow.split(/^  contract-no-network:\s*$/m)[1]?.split(/^  [a-z][\w-]*:\s*$/m)[0];

  it('runs every part with its own route half and the egress audit, within its limit', () => {
    assert.ok(job, 'contract-no-network job exists');
    assert.match(
      job,
      /name: Contract suite with no network \(part \$\{\{ matrix\.part \}\} of 2\)/,
    );
    assert.match(job, /timeout-minutes: 15/);
    assert.match(job, /part: \[1, 2\]/);
    assert.match(job, /node \.github\/ci\/no-egress-files\.mjs \$\{\{ matrix\.part \}\} 2\)\n/);
    assert.match(job, /--network none/);
    assert.match(job, /-e DOCKET_ROUTE_PART=\$\{\{ matrix\.part \}\}/);
    assert.match(job, /NODE_OPTIONS=--import=\/w\/docker\/no-egress\/egress-audit\.mjs/);
    assert.match(job, /if \[ -s egress-contract\.jsonl \]; then[\s\S]*?exit 1/);
    const routes = readFileSync('server/tests/integration/routes.test.ts', 'utf8');
    assert.match(routes, /ROUTE_IDS\.filter\(\(_, index\) => index % 2 === routePart - 1\)/);
  });

  it('covers every contract and integration file once, and the route matrix in every part', () => {
    const all = DIRS.flatMap((dir) =>
      readdirSync(`${SERVER}/${dir}`, { recursive: true })
        .map((name) => `${dir}/${String(name).replaceAll('\\', '/')}`)
        .filter((path) => path.endsWith('.test.ts') && !EXCLUDED.includes(path)),
    );
    assert.ok(all.includes(ROUTES));
    assert.ok(all.length > 200, `${all.length} files`);
    const parts = splitParts(rerunFiles(), (file) => statSync(`${SERVER}/${file}`).size, 2);
    for (const file of all) {
      const count = parts.filter((part) => part.includes(file)).length;
      assert.equal(count, file === ROUTES ? 2 : 1, file);
    }
    assert.equal(parts.flat().length, all.length + 1);
    // Vitest reads each path as a filter, so none may sit inside another path.
    for (const file of all) {
      assert.deepEqual(
        all.filter((other) => other.includes(file)),
        [file],
      );
    }
  });

  it('deals files largest first to the lighter part', () => {
    const sizes = { 'a.test.ts': 50, 'b.test.ts': 40, 'c.test.ts': 30, 'd.test.ts': 20 };
    const parts = splitParts([...Object.keys(sizes), ROUTES], (file) => sizes[file], 2);
    assert.deepEqual(parts, [
      ['a.test.ts', 'd.test.ts', ROUTES],
      ['b.test.ts', 'c.test.ts', ROUTES],
    ]);
  });
});

describe('event classification', () => {
  const pr = (ref, repo = REPO) => ({
    pull_request: { head: { ref, sha: 'head-sha', repo: { full_name: repo } } },
  });

  it('recognizes the queue draft, on its head commit', () => {
    assert.deepEqual(classify('pull_request', pr('mergify/merge-queue/abc'), REPO), {
      kind: 'queue',
      sha: 'head-sha',
    });
  });

  it('a fork cannot pose as the queue', () => {
    assert.equal(
      classify('pull_request', pr('mergify/merge-queue/abc', 'evil/repo'), REPO).kind,
      'pr',
    );
  });

  it('ordinary PRs and main', () => {
    assert.equal(classify('pull_request', pr('feature'), REPO).kind, 'pr');
    assert.equal(classify('push', { ref: 'refs/heads/main' }, REPO).kind, 'main');
    assert.equal(classify('push', { ref: 'refs/heads/other' }, REPO).kind, 'other');
  });
});

describe('tree match', () => {
  const run = (over = {}) => ({
    id: 1,
    event: 'pull_request',
    head_branch: 'mergify/merge-queue/abc',
    head_sha: 'draft',
    head_repository: { full_name: REPO },
    ...over,
  });
  const fakeApi =
    ({ runs, trees, jobs }) =>
    async (path) => {
      if (path.includes('/workflows/ci.yml/runs')) return { workflow_runs: runs };
      const commit = /git\/commits\/(.+)$/.exec(path);
      if (commit) return { tree: { sha: trees[commit[1]] } };
      const runJobs = /actions\/runs\/(\d+)\/jobs/.exec(path);
      if (runJobs) return { jobs: jobs[runJobs[1]] ?? [] };
      throw new Error(`unexpected ${path}`);
    };
  const passed = [{ name: 'full-suite', status: 'completed', conclusion: 'success' }];
  const find = (world, tree = 'T') =>
    findPassedTree({ api: fakeApi(world), repository: REPO, tree, currentRunId: 99 });

  it('finds an identical tree that passed the full suite', async () => {
    const match = await find({ runs: [run()], trees: { draft: 'T' }, jobs: { 1: passed } });
    assert.deepEqual(match, { runId: 1, sha: 'draft' });
  });

  it('refuses a different tree', async () => {
    assert.equal(await find({ runs: [run()], trees: { draft: 'U' }, jobs: { 1: passed } }), null);
  });

  for (const [label, jobs] of [
    ['failed', [{ name: 'full-suite', status: 'completed', conclusion: 'failure' }]],
    ['cancelled', [{ name: 'full-suite', status: 'completed', conclusion: 'cancelled' }]],
    ['skipped', [{ name: 'full-suite', status: 'completed', conclusion: 'skipped' }]],
    ['unfinished', [{ name: 'full-suite', status: 'in_progress', conclusion: null }]],
    ['absent', [{ name: 'build', status: 'completed', conclusion: 'success' }]],
  ]) {
    it(`refuses a run whose full-suite is ${label}`, async () => {
      assert.equal(await find({ runs: [run()], trees: { draft: 'T' }, jobs: { 1: jobs } }), null);
    });
  }

  it('refuses a fork, an ordinary PR branch, and this run itself', async () => {
    for (const over of [
      { head_repository: { full_name: 'evil/repo' } },
      { head_branch: 'feature' },
      { id: 99 },
      { event: 'push', head_branch: 'feature' },
    ]) {
      const id = over.id ?? 1;
      const match = await find({
        runs: [run(over)],
        trees: { draft: 'T' },
        jobs: { [id]: passed },
      });
      assert.equal(match, null);
    }
  });

  it('accepts an earlier main run with the same tree', async () => {
    const main = run({ event: 'push', head_branch: 'main', head_sha: 'old' });
    const match = await find({ runs: [main], trees: { old: 'T' }, jobs: { 1: passed } });
    assert.deepEqual(match, { runId: 1, sha: 'old' });
  });
});

describe('draft pull requests (owner decision 68)', () => {
  const workflow = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  const jobsText = workflow.slice(workflow.indexOf('\njobs:\n'));
  const jobs = [
    ...jobsText.matchAll(/^ {2}([a-z0-9-]+):\n([\s\S]*?)(?=^ {2}[a-z0-9-]+:\n|(?![\s\S]))/gm),
  ];
  const DRAFT_OK =
    "((startsWith(github.head_ref, 'mergify/merge-queue/') && github.event.action != 'ready_for_review') || (!startsWith(github.head_ref, 'mergify/merge-queue/') && github.event.pull_request.draft != true))";

  it('starts a run when a draft is marked ready', () => {
    assert.match(
      workflow,
      /^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]$/m,
    );
  });

  it('skips every job on a draft PR, and on a queue draft only when it is marked ready', () => {
    assert.ok(jobs.length >= 12, `found ${jobs.length} jobs`);
    for (const [, name, body] of jobs) {
      const condition = body.match(/^ {4}if: (.*)$/m)?.[1] ?? '';
      assert.ok(condition.includes(DRAFT_OK), `${name}: ${condition}`);
    }
  });

  it('keeps the aggregates reporting on failure, except on a draft PR', () => {
    for (const [, name, body] of jobs) {
      if (!['build', 'e2e', 'full-suite'].includes(name)) continue;
      assert.match(body, /^ {4}if: always\(\) && \(\(startsWith\(github\.head_ref/m, name);
    }
  });
});
