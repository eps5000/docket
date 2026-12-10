#!/usr/bin/env node
/** Copy only reviewed git bytes; Verify catches tampering and deploy-engine drift. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const APP = [
  'README.md',
  'command-host.mjs',
  'commands.mjs',
  'docket-promote.mjs',
  'install-files.mjs',
  'launch.ps1',
  'manage.ps1',
  'promote-command.mjs',
  'smoke-command.mjs',
];
const DEPLOY_LIB = [
  'backup.mjs',
  'census.mjs',
  'config.mjs',
  'deploy.mjs',
  'dev-stage.mjs',
  'docket-api.mjs',
  'expect.mjs',
  'gates.mjs',
  'proc.mjs',
  'readback.mjs',
  'releases.mjs',
  'rollback.mjs',
  'state.mjs',
  'swap.mjs',
  'updater.mjs',
  'version.mjs',
  'watch.mjs',
];
export const FILES = [
  ...APP.map((name) => ({
    source: `tools/docket-promote/${name}`,
    installed: `app/${name}`,
  })),
  { source: 'tools/docket-deploy/docket-deploy.mjs', installed: 'app/deploy/docket-deploy.mjs' },
  ...DEPLOY_LIB.map((name) => ({
    source: `tools/docket-deploy/lib/${name}`,
    installed: `app/deploy/lib/${name}`,
  })),
];
const engineSources = () =>
  FILES.filter((file) => file.source.startsWith('tools/docket-deploy/'))
    .map((file) => file.source)
    .sort();
const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
export function configMatches(source, installed) {
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    !installed ||
    typeof installed !== 'object' ||
    Array.isArray(installed)
  )
    return false;
  if (
    source.devStage !== 'required' ||
    installed.devStage !== 'required' ||
    installed.runsRule !== 'live'
  )
    return false;
  const withoutRule = ({ runsRule: _rule, ...rest }) => rest;
  return isDeepStrictEqual(withoutRule(source), withoutRule(installed));
}

export async function reviewedBytes({ source, commit, readWorking, readBlob }) {
  if (!/^[0-9a-f]{40}$/i.test(commit)) throw new Error('reviewed commit is invalid');
  const [working, committed] = await Promise.all([readWorking(source), readBlob(commit, source)]);
  if (!Buffer.from(working).equals(Buffer.from(committed)))
    throw new Error('source differs from reviewed commit');
  return { bytes: Buffer.from(committed), sha256: sha(committed) };
}

export async function verifyInstalled({ manifest, readInstalled, readBlob, readTree }) {
  if (!/^[0-9a-f]{40}$/i.test(manifest?.commit) || !Array.isArray(manifest.files))
    throw new Error('install manifest is invalid');
  if (
    manifest.files.length !== FILES.length ||
    FILES.some(
      (expected, index) =>
        manifest.files[index]?.source !== expected.source ||
        manifest.files[index]?.installed !== expected.installed,
    )
  )
    throw new Error('install manifest does not list the reviewed files exactly');
  let integrity = true;
  let drift = false;
  let mainSources = null;
  if (readTree) {
    if (!sameList(await readTree(manifest.commit), engineSources())) integrity = false;
    mainSources = await readTree('origin/main');
    if (!sameList(mainSources, engineSources())) drift = true;
  }
  for (const file of manifest.files) {
    if (!/^[0-9a-f]{64}$/i.test(file.sha256 ?? ''))
      throw new Error('install manifest hash is invalid');
    const installed = await readInstalled(file.installed);
    const committed = await readBlob(manifest.commit, file.source);
    if (sha(installed) !== file.sha256 || sha(committed) !== file.sha256) integrity = false;
    if (file.source.startsWith('tools/docket-deploy/')) {
      if (mainSources && !mainSources.includes(file.source)) continue;
      const main = await readBlob('origin/main', file.source);
      if (sha(main) !== file.sha256) drift = true;
    }
  }
  return { integrity, drift };
}

const pathOf = (root, relative) => join(root, ...relative.split('/'));
async function noLinks(path) {
  let cursor = path;
  while (cursor) {
    try {
      if ((await lstat(cursor)).isSymbolicLink()) throw new Error('linked install path');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = join(cursor, '..');
    if (parent === cursor) break;
    cursor = parent;
  }
}
async function writeAtomic(target, bytes) {
  const temp = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await rename(temp, target);
  } finally {
    const { rm } = await import('node:fs/promises');
    await rm(temp, { force: true });
  }
}
function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'buffer',
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
}
function flags(args) {
  const out = new Map();
  for (let i = 1; i < args.length; i += 2) out.set(args[i], args[i + 1]);
  return out;
}

async function main(args) {
  const mode = args[0];
  const opts = flags(args);
  const sourceRoot = opts.get('--source');
  const root = opts.get('--root');
  if (mode === 'config-verify') {
    const sourceConfig = opts.get('--source-config');
    if (!sourceConfig || !root || !isAbsolute(sourceConfig) || !isAbsolute(root))
      throw new Error('absolute source config and root are required');
    const source = JSON.parse((await readFile(sourceConfig, 'utf8')).replace(/^\uFEFF/, ''));
    const installed = JSON.parse(
      (await readFile(join(root, 'deploy-live.json'), 'utf8')).replace(/^\uFEFF/, ''),
    );
    if (!configMatches(source, installed))
      throw new Error('promote settings differ from live source');
    console.log(JSON.stringify({ match: true }));
    return;
  }
  if (!sourceRoot || !root || !isAbsolute(sourceRoot) || !isAbsolute(root))
    throw new Error('absolute --source and --root are required');
  const blob = async (ref, source) => git(sourceRoot, ['show', `${ref}:${source}`]);
  const tree = async (ref) =>
    git(sourceRoot, ['ls-tree', '-r', '--name-only', ref, '--', 'tools/docket-deploy'])
      .toString()
      .split(/\r?\n/)
      .filter(
        (file) =>
          file === 'tools/docket-deploy/docket-deploy.mjs' ||
          /^tools\/docket-deploy\/lib\/[^/]+\.mjs$/.test(file),
      );
  if (mode === 'install') {
    const commit = opts.get('--commit')?.toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('reviewed commit is invalid');
    if (git(sourceRoot, ['rev-parse', 'HEAD']).toString().trim().toLowerCase() !== commit)
      throw new Error('checkout HEAD differs from reviewed commit');
    if (
      git(sourceRoot, [
        'status',
        '--porcelain',
        '--',
        'tools/docket-promote',
        'tools/docket-deploy',
      ])
        .toString()
        .trim()
    )
      throw new Error('reviewed source paths are dirty');
    if (!sameList(await tree(commit), engineSources()))
      throw new Error('reviewed deploy engine file set changed');
    const files = [];
    for (const file of FILES) {
      const reviewed = await reviewedBytes({
        ...file,
        commit,
        readWorking: (source) => readFile(pathOf(sourceRoot, source)),
        readBlob: blob,
      });
      files.push({ ...file, ...reviewed });
    }
    for (const file of files) {
      const target = pathOf(root, file.installed);
      await noLinks(target);
      await mkdir(join(target, '..'), { recursive: true });
      await writeAtomic(target, file.bytes);
    }
    const manifest = {
      format: 1,
      commit,
      sourceRoot,
      files: files.map(({ source, installed, sha256 }) => ({ source, installed, sha256 })),
    };
    await noLinks(join(root, 'manifest.json'));
    await writeAtomic(join(root, 'manifest.json'), JSON.stringify(manifest));
    console.log(JSON.stringify({ integrity: true, drift: false, commit }));
    return;
  }
  if (mode === 'verify') {
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    if (manifest.format !== 1 || manifest.sourceRoot !== sourceRoot)
      throw new Error('manifest source does not match');
    const result = await verifyInstalled({
      manifest,
      readInstalled: (installed) => readFile(pathOf(root, installed)),
      readBlob: blob,
      readTree: tree,
    });
    console.log(JSON.stringify({ ...result, commit: manifest.commit }));
    if (!result.integrity) process.exitCode = 2;
    return;
  }
  throw new Error('use install or verify');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('reviewed file install or verification failed');
    process.exitCode = 2;
  });
}
