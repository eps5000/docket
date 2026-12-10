import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configMatches, reviewedBytes, verifyInstalled } from './install-files.mjs';
import { FILES } from './install-files.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('config comparison checks every deploy setting except runsRule', () => {
  const source = {
    composeDir: 'C:/compose',
    devEnv: { PORT: '7421' },
    url: 'http://127.0.0.1:7420',
    githubRepo: 'eps5000/docket',
    devStage: 'required',
    runsRule: 'quiet',
  };
  const installed = { ...source, runsRule: 'live' };
  assert.equal(configMatches(source, installed), true);
  for (const key of ['composeDir', 'devEnv', 'url', 'githubRepo', 'devStage']) {
    const changed = { ...installed, [key]: key === 'devEnv' ? { PORT: '9999' } : 'changed' };
    assert.equal(configMatches(source, changed), false, key);
  }
  assert.equal(configMatches({ ...source, devStage: 'skip' }, installed), false);
});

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

test(
  'Live matches the exact runner program argument with or without quotes',
  { skip: process.platform !== 'win32' },
  () => {
    const program = 'C:\\fake-promote\\app\\docket-promote.mjs';
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    const script = `
. '${new URL('./manage.ps1', import.meta.url).pathname.replace(/^\//, '').replace(/\//g, '\\')}'
function Get-CimInstance { param($ClassName,$Filter) return $script:rows }
$p = Paths 'C:\\fake-promote'
$o = @{ node = '${node}' }
$script:rows = @([pscustomobject]@{ CommandLine = '"${node}" ${program} serve --url http://127.0.0.1:7420'; ExecutablePath = '${node}' })
if (-not (Live $p $o)) { throw 'unquoted runner path was missed' }
$script:rows[0].CommandLine = '"${node}" "${program}" serve --url http://127.0.0.1:7420'
if (-not (Live $p $o)) { throw 'quoted runner path was missed' }
$script:rows[0].CommandLine = '"${node}" ${program}.bak serve'
if (Live $p $o) { throw 'runner path suffix matched' }
$script:rows[0].CommandLine = '"${node}" --script=${program} serve'
if (Live $p $o) { throw 'embedded runner path matched' }
'passed'
`;
    assert.match(
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        windowsHide: true,
      }),
      /passed/,
    );
  },
);

test(
  'private live config matches every source key except runsRule and requires dev stage',
  {
    skip: process.platform !== 'win32',
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'docket-promote-config-'));
    const source = join(root, 'source.json');
    const privatePath = join(root, 'deploy-live.json');
    const base = {
      composeDir: 'C:/host/compose',
      devEnv: { PORT: '7421' },
      url: 'http://127.0.0.1:7420',
      githubRepo: 'eps5000/docket',
      devStage: 'required',
      runsRule: 'quiet',
    };
    try {
      await writeFile(source, JSON.stringify(base));
      await writeFile(privatePath, JSON.stringify({ ...base, runsRule: 'live' }));
      const script = `
. '${new URL('./manage.ps1', import.meta.url).pathname.replace(/^\//, '').replace(/\//g, '\\')}'
$p = Paths '${root.replaceAll("'", "''")}'
$p.Helper = '${new URL('./install-files.mjs', import.meta.url).pathname.replace(/^\//, '').replace(/\//g, '\\')}'
$o = @{ deploy_live_source = '${source.replaceAll("'", "''")}'; node = '${process.execPath.replaceAll("'", "''")}' }
CompareDeployLive $p $o
`;
      const invoke = () =>
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
          encoding: 'utf8',
          windowsHide: true,
        });
      invoke();
      await writeFile(source, JSON.stringify({ ...base, composeDir: 'C:/other' }));
      assert.throws(invoke);
      await writeFile(source, JSON.stringify({ ...base, devStage: 'skip' }));
      assert.throws(invoke);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
