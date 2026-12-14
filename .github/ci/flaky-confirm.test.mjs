import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyConfirmation, firstTryFlakes } from './flaky-confirm.mjs';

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
    const result = classifyConfirmation(candidates, second);
    assert.equal(result.repeated.length, 1);
    assert.match(result.repeated[0].message, /e2e\/always\.spec\.ts.*always fails first/);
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
    const result = classifyConfirmation(candidates, second);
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
    const result = classifyConfirmation(firstTryFlakes(first), second);
    assert.deepEqual(result.repeated, []);
    assert.deepEqual(result.occasional.map((test) => test.title), ['A', 'B']);
  });
});
