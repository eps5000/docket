import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

function testsIn(report) {
  const tests = [];
  function visit(suite, parents = []) {
    const fileTitle =
      suite.file && (suite.title === suite.file || suite.title === basename(suite.file));
    const names = suite.title && !fileTitle ? [...parents, suite.title] : parents;
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        tests.push({
          id: `${spec.id}:${test.projectName}`,
          file: spec.file ?? suite.file,
          title: [...names, spec.title].filter(Boolean).join(' > '),
          status: test.status,
          firstStatus: test.results?.[0]?.status,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, names);
  }
  for (const suite of report.suites ?? []) visit(suite);
  return tests;
}

export function firstTryFlakes(report) {
  return testsIn(report).filter((test) => test.status === 'flaky' && test.firstStatus !== 'passed');
}

export function classifyConfirmation(candidates, report) {
  const confirmed = new Map(testsIn(report).map((test) => [test.id, test]));
  const repeated = [];
  const occasional = [];
  for (const candidate of candidates) {
    const test = confirmed.get(candidate.id);
    const result = { ...candidate, message: `${candidate.file}: ${candidate.title}` };
    if (!test || test.firstStatus !== 'passed') repeated.push(result);
    else occasional.push(result);
  }
  return { repeated, occasional };
}

function summarize(lines) {
  const summary = `${lines.join('\n')}\n`;
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

function main(reportPath) {
  const source = JSON.parse(readFileSync(reportPath, 'utf8'));
  const candidates = firstTryFlakes(source);
  if (candidates.length === 0) {
    summarize([
      '### First-try browser failures',
      'None. 0 files rerun; 0 additional browser seconds.',
    ]);
    return;
  }

  const files = [...new Set(candidates.map((test) => test.file))];
  const directory = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'flaky-confirm-'));
  const reports = [];
  const failedFiles = [];
  const start = performance.now();
  try {
    for (const [index, file] of files.entries()) {
      const output = join(directory, `${index}.json`);
      const args = ['exec', 'playwright', 'test', '--reporter=list,json', '--retries=0'];
      if (process.env.PLAYWRIGHT_CONFIRM_CONFIG) {
        args.push(`--config=${process.env.PLAYWRIGHT_CONFIRM_CONFIG}`);
      }
      args.push(file);
      const run = spawnSync('pnpm', args, {
        cwd: dirname(resolve(reportPath)),
        env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: output },
        stdio: 'inherit',
      });
      if (run.error) throw run.error;
      if (run.status !== 0) failedFiles.push(file);
      try {
        reports.push(JSON.parse(readFileSync(output, 'utf8')));
      } catch {
        failedFiles.push(file);
      }
    }
    const elapsed = Math.round((performance.now() - start) / 1000);
    const confirmation = classifyConfirmation(candidates, {
      suites: reports.flatMap((report) => report.suites ?? []),
    });
    const lines = [
      '### First-try browser failures',
      `${files.length} file(s) rerun without retries; ${elapsed} additional browser seconds.`,
      ...confirmation.occasional.map((test) => `- Occasional: ${test.message}`),
      ...confirmation.repeated.map((test) => `- Repeated: ${test.message}`),
    ];
    for (const test of confirmation.repeated) {
      process.stdout.write(`::error file=${test.file}::First try failed twice: ${test.title}\n`);
    }
    for (const file of new Set(failedFiles)) lines.push(`- Confirmation file failed: ${file}`);
    summarize(lines);
    if (confirmation.repeated.length || failedFiles.length) process.exitCode = 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: flaky-confirm.mjs <Playwright JSON report>');
  main(process.argv[2]);
}
