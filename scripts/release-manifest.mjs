#!/usr/bin/env node
/**
 * Release versions and manifests (DKT-100 FR-013 to FR-015; docs/RELEASING.md).
 *
 *   node scripts/release-manifest.mjs version
 *     The build's version from `git describe`: the tag itself on a tagged commit,
 *     otherwise a dev version that sorts above the last tag and below any next one.
 *   node scripts/release-manifest.mjs tags <vX.Y.Z | vX.Y.Z-rc.N>
 *     The version, image tags and prerelease flag for a release tag, as JSON.
 *   node scripts/release-manifest.mjs manifest --version V --commit SHA --out FILE [--server-dist DIR]
 *     The image's /app/release.json. Migrations come from the migration journal and
 *     tools from the built server's tools/list (DIR, default server/dist).
 *   node scripts/release-manifest.mjs asset --in FILE --digest sha256:… --out FILE
 *     The GitHub Release copy: the image manifest plus the pushed image digest,
 *     which the image itself can't hold.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const JOURNAL = join(ROOT, 'server', 'src', 'db', 'migrations', 'meta', '_journal.json');

/**
 * The oldest host updater that can install a release built from this commit. Raise
 * it when a release needs something a released updater doesn't do (RELEASING.md).
 */
export const MIN_UPDATER = '0.1.1';

const NUM = '(0|[1-9]\\d*)';
const IDENT = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const SEMVER_RE = new RegExp(
  `^${NUM}\\.${NUM}\\.${NUM}(?:-(${IDENT}(?:\\.${IDENT})*))?(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$`,
);
const TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/;
const DESCRIBE_RE =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?-(\d+)-g([0-9a-f]{4,40})$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/** Parse a semver 2.0 version, or throw. */
export function parseVersion(v) {
  const m = typeof v === 'string' ? SEMVER_RE.exec(v) : null;
  if (!m) throw new Error(`not a semver version: ${JSON.stringify(v)}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

function compareIdent(a, b) {
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  if (an && bn) return Math.sign(Number(a) - Number(b));
  if (an) return -1;
  if (bn) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semver precedence: negative, zero or positive. Build metadata is ignored. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return Math.sign(x[k] - y[k]);
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const c = compareIdent(x.pre[i], y.pre[i]);
    if (c) return c;
  }
  return Math.sign(x.pre.length - y.pre.length);
}

/**
 * The version for `git describe --tags --long` output (FR-014):
 * - on a tag: the tag without its `v`;
 * - after a release vX.Y.Z: `X.Y.(Z+1)-dev.<n>+g<sha>`;
 * - after a prerelease vX.Y.Z-rc.N: `X.Y.Z-rc.N.dev.<n>+g<sha>`.
 */
export function versionFromDescribe(described) {
  const m = DESCRIBE_RE.exec(String(described).trim());
  if (!m) throw new Error(`not a vX.Y.Z or vX.Y.Z-rc.N describe: ${JSON.stringify(described)}`);
  const [, major, minor, patch, rc, count, sha] = m;
  const n = Number(count);
  const base = `${major}.${minor}.${patch}${rc ? `-rc.${rc}` : ''}`;
  if (n === 0) return base;
  if (rc) return `${base}.dev.${n}+g${sha}`;
  return `${major}.${minor}.${Number(patch) + 1}-dev.${n}+g${sha}`;
}

/** With no version tag yet: `0.0.1-dev.<commits>+g<sha>`. */
export function versionWithoutTag(commits, sha) {
  return `0.0.1-dev.${commits}+g${sha}`;
}

/** The version of the checkout at `cwd`, from git. */
export function gitVersion(cwd = ROOT) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  // Only vX.Y.Z and vX.Y.Z-rc.N tags name versions; any other tag is ignored.
  const tags = git('tag', '--merged', 'HEAD')
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => TAG_RE.test(t));
  const described = tags.length
    ? git(
        'describe',
        '--tags',
        '--long',
        '--abbrev=7',
        ...tags.flatMap((t) => ['--match', t]),
        'HEAD',
      )
    : null;
  if (described) return versionFromDescribe(described);
  return versionWithoutTag(
    Number(git('rev-list', '--count', 'HEAD')),
    git('rev-parse', '--short=7', 'HEAD'),
  );
}

/** What a release tag publishes: GHCR tags X.Y.Z and X.Y for a release, X.Y.Z-rc.N alone for a prerelease. */
export function releaseTags(tag) {
  const m = TAG_RE.exec(String(tag));
  if (!m) throw new Error(`not a release tag (vX.Y.Z or vX.Y.Z-rc.N): ${JSON.stringify(tag)}`);
  const version = String(tag).slice(1);
  const prerelease = Boolean(m[4]);
  return { version, tags: prerelease ? [version] : [version, `${m[1]}.${m[2]}`], prerelease };
}

/** The migration count from the journal text. */
export function migrationsFrom(text) {
  const journal = JSON.parse(text);
  if (!Array.isArray(journal.entries) || !journal.entries.length)
    throw new Error('the migration journal has no entries');
  return journal.entries.length;
}

/** The full catalog from the built server's tools/list (TOOL_LIST in mcp/register.js). */
export async function toolsFromBuild(serverDist) {
  const mod = await import(pathToFileURL(join(resolve(serverDist), 'mcp', 'register.js')).href);
  if (!Array.isArray(mod.TOOL_LIST))
    throw new Error(`no TOOL_LIST in ${serverDist}/mcp/register.js`);
  const relay_tools = mod.TOOL_LIST.map((tool) => tool.name);
  const discard = 'record_question_relay_discard';
  if (
    !relay_tools.includes(discard) ||
    relay_tools.some((name) => typeof name !== 'string' || !name.trim()) ||
    new Set(relay_tools).size !== relay_tools.length
  )
    throw new Error('Invalid built relay tool catalog');
  return { relay_tools, ordinary_tools: relay_tools.filter((name) => name !== discard) };
}

const count = (name, n) => {
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`${name} must be a positive whole number, not ${n}`);
  return n;
};

/** The image's /app/release.json. It never holds a digest: an image can't name its own. */
export function buildManifest({ version, commit, migrations, tools, minUpdater = MIN_UPDATER }) {
  parseVersion(version);
  parseVersion(minUpdater);
  if (!SHA_RE.test(commit) && commit !== 'unknown')
    throw new Error(`commit must be a full 40-character SHA, not ${JSON.stringify(commit)}`);
  return {
    version,
    commit,
    migrations: count('migrations', migrations),
    tools: count('tools', tools),
    min_updater: minUpdater,
  };
}

/** The GitHub Release asset: the image manifest plus the digest the push returned. */
export function releaseAsset(manifest, digest) {
  if ('digest' in manifest) throw new Error('the image manifest already has a digest');
  if (!DIGEST_RE.test(digest)) throw new Error(`not an image digest: ${JSON.stringify(digest)}`);
  return { ...manifest, digest };
}

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined)
      throw new Error(`bad argument ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

const write = (file, json) => writeFileSync(file, JSON.stringify(json, null, 2) + '\n');

async function main([cmd, ...rest]) {
  if (cmd === 'version') return console.log(gitVersion());
  if (cmd === 'tags') return console.log(JSON.stringify(releaseTags(rest[0])));
  const f = flags(rest);
  if (cmd === 'manifest') {
    const views = await toolsFromBuild(f['server-dist'] ?? join(ROOT, 'server', 'dist'));
    const manifest = buildManifest({
      version: f.version,
      commit: f.commit,
      migrations: migrationsFrom(readFileSync(JOURNAL, 'utf8')),
      tools: views.relay_tools.length,
    });
    Object.assign(manifest, views);
    write(f.out, manifest);
    return console.log(JSON.stringify(manifest));
  }
  if (cmd === 'asset') {
    const asset = releaseAsset(JSON.parse(readFileSync(f.in, 'utf8')), f.digest);
    write(f.out, asset);
    return console.log(JSON.stringify(asset));
  }
  throw new Error('usage: release-manifest.mjs version | tags <tag> | manifest … | asset …');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`release-manifest: ${err.message}`);
    process.exit(1);
  });
}
