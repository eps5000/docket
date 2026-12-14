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

const failedAttempt = (status) => ['failed', 'timedOut', 'interrupted'].includes(status);
const testMessage = (test) => `${test.file}: ${test.title}`;

function reportFile(file) {
  return file.replaceAll('\\', '/').replace(/^(?:\.\/)?(?:web\/)?e2e\//, '');
}

export function exactFileFilter(file) {
  const relative = reportFile(file);
  const escaped = relative.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('/', '[/\\\\]');
  return `[/\\\\]e2e[/\\\\]${escaped}$`;
}

export function annotationFile(file) {
  return `web/e2e/${reportFile(file)}`;
}

/** Pure decision: a failed candidate repeats; another test's first failure is only listed. */
export function confirmationVerdict(candidates, confirmations, elapsedSeconds = 0) {
  const repeated = [];
  const occasional = [];
  const broken = [];
  for (const { file, report, exitCode } of confirmations) {
    if (!report || !Array.isArray(report.suites)) {
      broken.push(`No readable confirmation report: ${file}`);
      continue;
    }
    if (report.errors?.length) {
      broken.push(`Confirmation report has ${report.errors.length} error(s): ${file}`);
    }
    const tests = testsIn(report);
    const byId = new Map(tests.map((test) => [test.id, test]));
    const fileCandidates = candidates.filter((test) => test.file === file);
    const candidateIds = new Set(fileCandidates.map((test) => test.id));
    for (const candidate of fileCandidates) {
      const test = byId.get(candidate.id);
      if (!test) {
        broken.push(`Candidate missing from confirmation: ${testMessage(candidate)}`);
      } else if (test.firstStatus === 'passed') {
        occasional.push(candidate);
      } else if (failedAttempt(test.firstStatus)) {
        repeated.push(candidate);
      } else {
        broken.push(`Candidate did not run in confirmation: ${testMessage(candidate)}`);
      }
    }
    for (const test of tests) {
      if (!candidateIds.has(test.id) && failedAttempt(test.firstStatus)) occasional.push(test);
    }
    if (exitCode === null || exitCode === undefined) {
      broken.push(`Confirmation command did not complete: ${file}`);
    } else if (
      exitCode !== 0 &&
      !tests.some((test) => failedAttempt(test.firstStatus)) &&
      !report.errors?.length
    ) {
      broken.push(`Non-zero confirmation exit without a failed test: ${file}`);
    }
  }
  const lines = [
    '### First-try browser failures',
    `${confirmations.length} file(s) rerun without retries; ${elapsedSeconds} additional browser seconds.`,
    ...occasional.map((test) => `- Occasional: ${testMessage(test)}`),
    ...repeated.map((test) => `- Repeated: ${testMessage(test)}`),
    ...broken.map((message) => `- Broken confirmation: ${message}`),
  ];
  return { failed: repeated.length > 0 || broken.length > 0, repeated, occasional, broken, lines };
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
  const confirmations = [];
  const start = performance.now();
  try {
    for (const [index, file] of files.entries()) {
      const output = join(directory, `${index}.json`);
      const run = spawnSync(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--reporter=list,json',
          '--retries=0',
          exactFileFilter(file),
        ],
        {
          cwd: dirname(resolve(reportPath)),
          env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: output },
          stdio: 'inherit',
        },
      );
      let report = null;
      try {
        report = JSON.parse(readFileSync(output, 'utf8'));
      } catch {
        // The pure verdict reports an absent or unreadable confirmation report.
      }
      confirmations.push({ file, report, exitCode: run.error ? null : run.status });
    }
    const elapsed = Math.round((performance.now() - start) / 1000);
    const verdict = confirmationVerdict(candidates, confirmations, elapsed);
    for (const test of verdict.repeated) {
      process.stdout.write(
        `::error file=${annotationFile(test.file)}::First try failed twice: ${test.title}\n`,
      );
    }
    for (const message of verdict.broken) process.stdout.write(`::error::${message}\n`);
    summarize(verdict.lines);
    if (verdict.failed) process.exitCode = 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: flaky-confirm.mjs <Playwright JSON report>');
  main(process.argv[2]);
}
