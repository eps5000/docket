import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { reviewedBytes, verifyInstalled } from './install-files.mjs';
import { FILES } from './install-files.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('installer copies only bytes matching the reviewed git object', async () => {
  const reviewed = Buffer.from('reviewed engine');
  const result = await reviewedBytes({
    source: 'tools/docket-deploy/docket-deploy.mjs',
    commit: 'a'.repeat(40),
    readWorking: async () => reviewed,
    readBlob: async () => reviewed,
  });
  assert.equal(result.sha256, hash(reviewed));
  await assert.rejects(
    reviewedBytes({
      source: 'tools/docket-deploy/docket-deploy.mjs',
      commit: 'a'.repeat(40),
      readWorking: async () => Buffer.from('dirty engine'),
      readBlob: async () => reviewed,
    }),
  );
});

test('Verify flags installed tampering and origin/main engine drift', async () => {
  const source = 'tools/docket-deploy/docket-deploy.mjs';
  const reviewed = Buffer.from('reviewed engine');
  const manifest = {
    commit: 'a'.repeat(40),
    files: FILES.map((file) => ({ ...file, sha256: hash(reviewed) })),
  };
  const readBlob = async (ref) => (ref === 'origin/main' ? Buffer.from('new engine') : reviewed);
  const result = await verifyInstalled({
    manifest,
    readInstalled: async () => reviewed,
    readBlob,
  });
  assert.deepEqual(result, { integrity: true, drift: true });
  assert.equal(
    (
      await verifyInstalled({
        manifest,
        readInstalled: async () => Buffer.from('tampered'),
        readBlob,
      })
    ).integrity,
    false,
  );
  assert.equal(
    (
      await verifyInstalled({
        manifest,
        readInstalled: async () => reviewed,
        readBlob: async () => reviewed,
        readTree: async (ref) =>
          ref === 'origin/main'
            ? [
                ...FILES.filter((entry) => entry.source.startsWith('tools/docket-deploy/')).map(
                  (entry) => entry.source,
                ),
                'tools/docket-deploy/lib/new-gate.mjs',
              ]
            : FILES.filter((entry) => entry.source.startsWith('tools/docket-deploy/')).map(
                (entry) => entry.source,
              ),
      })
    ).drift,
    true,
  );
});

test('manifest rejects duplicate, missing and substituted reviewed files', async () => {
  const entry = FILES[0];
  const readBlob = async () => Buffer.from('bytes');
  const readInstalled = async () => Buffer.from('bytes');
  const file = { ...entry, sha256: hash(Buffer.from('bytes')) };
  await assert.rejects(
    verifyInstalled({
      manifest: { commit: 'a'.repeat(40), files: [file, file] },
      readInstalled,
      readBlob,
    }),
  );
  await assert.rejects(
    verifyInstalled({
      manifest: { commit: 'a'.repeat(40), files: [{ ...file, installed: '../outside' }] },
      readInstalled,
      readBlob,
    }),
  );
});

test('host manager uses headless action and read-only Verify and Status', async () => {
  const source = await readFile(new URL('./manage.ps1', import.meta.url), 'utf8');
  assert.match(source, /windows-task-action\.mjs/);
  assert.match(source, /New-ScheduledTaskPrincipal.*-LogonType Interactive -RunLevel Limited/);
  assert.match(source, /'Verify'/);
  assert.match(source, /'Status'/);
});

test(
  'fake task and process state must agree for read-only Running and Installed proof',
  {
    skip: process.platform !== 'win32',
  },
  () => {
    const script = `
. '${new URL('./manage.ps1', import.meta.url).pathname.replace(/^\//, '').replace(/\//g, '\\')}'
function Owner { return @{ commit = '${'a'.repeat(40)}' } }
function AssertTask { return @([pscustomobject]@{ State = $script:taskState }) }
function Live { return $script:alive }
function SourceProof { return @{ drift = $false } }
function ConfigProof {}
function HostAccess {}
$p = Paths 'C:\\fake-promote'
$script:taskState = 'Running'; $script:alive = $true
Verify 'Running' $p 'Fake Promote'
$script:alive = $false
try { Verify 'Running' $p 'Fake Promote'; throw 'unexpected pass' }
catch { if ($_.Exception.Message -eq 'unexpected pass') { throw } }
$script:taskState = 'Ready'
Verify 'Installed' $p 'Fake Promote'
`;
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    assert.match(output, /PROVEN: Running/);
    assert.match(output, /PROVEN: Installed/);
  },
);
