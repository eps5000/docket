import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  annotationFile,
  confirmationVerdict,
  exactFileFilter,
  firstTryFlakes,
} from './flaky-confirm.mjs';

const spec = (file, id, title, status, attempts) => ({
  id,
  file,
  title,
  tests: [
    { projectName: 'chromium', status, results: attempts.map((result) => ({ status: result })) },
  ],
});

const report = (...specs) => ({
  suites: specs.map((entry) => ({ file: entry.file, title: entry.file, specs: [entry] })),
});

const confirm = (candidates, second, exitCode = 0) =>
  confirmationVerdict(candidates, [{ file: candidates[0].file, report: second, exitCode }], 2);

describe('first-try browser failure confirmation', () => {
  it('does not rerun a file when every test passed first time', () => {
    const clean = report(
      spec('e2e/clean.spec.ts', 'clean-id', 'clean test', 'expected', ['passed']),
    );
    assert.deepEqual(firstTryFlakes(clean), []);
  });

  it('fails a persistent first-try failure and names its test and file', () => {
    const first = report(
      spec('e2e/always.spec.ts', 'always-id', 'always fails first', 'flaky', ['failed', 'passed']),
    );
    const candidates = firstTryFlakes(first);
    assert.deepEqual(
      candidates.map(({ file, title }) => ({ file, title })),
      [{ file: 'e2e/always.spec.ts', title: 'always fails first' }],
    );
    const second = report(
      spec('e2e/always.spec.ts', 'always-id', 'always fails first', 'unexpected', ['failed']),
    );
    const result = confirm(candidates, second, 1);
    assert.equal(result.failed, true);
    assert.equal(result.repeated.length, 1);
    assert.match(result.lines.join('\n'), /e2e\/always\.spec\.ts.*always fails first/);
  });

  it('lists a one-off first failure while keeping the confirmation green', () => {
    const first = report(
      spec('e2e/occasional.spec.ts', 'occasional-id', 'fails only once', 'flaky', [
        'failed',
        'passed',
      ]),
    );
    const candidates = firstTryFlakes(first);
    const second = report(
      spec('e2e/occasional.spec.ts', 'occasional-id', 'fails only once', 'expected', ['passed']),
    );
    const result = confirm(candidates, second);
    assert.equal(result.failed, false);
    assert.deepEqual(result.repeated, []);
    assert.deepEqual(
      result.occasional.map(({ file, title }) => ({ file, title })),
      [{ file: 'e2e/occasional.spec.ts', title: 'fails only once' }],
    );
  });

  it('keeps A green and names B when only B fails once in A’s confirmation file', () => {
    const first = report(
      spec('e2e/paired.spec.ts', 'a-id', 'A', 'flaky', ['failed', 'passed']),
      spec('e2e/paired.spec.ts', 'b-id', 'B', 'expected', ['passed']),
    );
    const second = report(
      spec('e2e/paired.spec.ts', 'a-id', 'A', 'expected', ['passed']),
      spec('e2e/paired.spec.ts', 'b-id', 'B', 'unexpected', ['failed']),
    );
    const result = confirm(firstTryFlakes(first), second, 1);
    assert.equal(result.failed, false);
    assert.deepEqual(result.repeated, []);
    assert.deepEqual(
      result.occasional.map((test) => test.title),
      ['A', 'B'],
    );
    assert.match(result.lines.join('\n'), /Occasional: e2e\/paired\.spec\.ts: B/);
  });

  it('fails when the confirmation report is absent or unreadable', () => {
    const first = report(spec('paired.spec.ts', 'a-id', 'A', 'flaky', ['failed', 'passed']));
    const candidates = firstTryFlakes(first);
    const result = confirm(candidates, null, 1);
    assert.equal(result.failed, true);
    assert.match(result.lines.join('\n'), /No readable confirmation report: paired\.spec\.ts/);
  });

  it('fails when the confirmation report contains a global error', () => {
    const first = report(spec('paired.spec.ts', 'a-id', 'A', 'flaky', ['failed', 'passed']));
    const candidates = firstTryFlakes(first);
    const second = {
      ...report(spec('paired.spec.ts', 'a-id', 'A', 'expected', ['passed'])),
      errors: [{ message: 'setup broke' }],
    };
    const result = confirm(candidates, second, 1);
    assert.equal(result.failed, true);
    assert.match(result.lines.join('\n'), /Confirmation report has 1 error/);
  });

  it('fails when the candidate is missing from the confirmation report', () => {
    const first = report(spec('paired.spec.ts', 'a-id', 'A', 'flaky', ['failed', 'passed']));
    const candidates = firstTryFlakes(first);
    const second = report(spec('paired.spec.ts', 'b-id', 'B', 'expected', ['passed']));
    const result = confirm(candidates, second);
    assert.equal(result.failed, true);
    assert.match(
      result.lines.join('\n'),
      /Candidate missing from confirmation: paired\.spec\.ts: A/,
    );
  });

  it('fails when a non-zero command exit has no failed test to explain it', () => {
    const first = report(spec('paired.spec.ts', 'a-id', 'A', 'flaky', ['failed', 'passed']));
    const candidates = firstTryFlakes(first);
    const second = report(spec('paired.spec.ts', 'a-id', 'A', 'expected', ['passed']));
    const result = confirm(candidates, second, 1);
    assert.equal(result.failed, true);
    assert.match(result.lines.join('\n'), /Non-zero confirmation exit without a failed test/);
  });

  it('selects only the exact spec file and uses the real testDir for annotations', () => {
    const roadmap = new RegExp(exactFileFilter('roadmap.spec.ts'));
    assert.equal(roadmap.test('/repo/web/e2e/roadmap.spec.ts'), true);
    assert.equal(roadmap.test('/repo/web/e2e/dkt406-stalled-roadmap.spec.ts'), false);
    assert.equal(roadmap.test('/repo/web/e2e/roadmapXspec.ts'), false);
    const layout = new RegExp(exactFileFilter('layout.spec.ts'));
    assert.equal(layout.test('/repo/web/e2e/layout.spec.ts'), true);
    assert.equal(layout.test('/repo/web/e2e/perf/canonical-first-layout.spec.ts'), false);
    assert.equal(annotationFile('roadmap.spec.ts'), 'web/e2e/roadmap.spec.ts');
    assert.equal(annotationFile('e2e/roadmap.spec.ts'), 'web/e2e/roadmap.spec.ts');
  });
});
