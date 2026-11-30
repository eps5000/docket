/**
 * What is being deployed and what it must look like (FR-002, FR-004): the target
 * commit, its CI, its image digest, and the expected migration and tool counts,
 * read from the commit itself through `gh api` (no local clone, so it works on a
 * VPS). Never a constant: a count that can't be read holds the deploy.
 */
import { must, shortSha } from './proc.mjs';

const JOURNAL = 'server/src/db/migrations/meta/_journal.json';
const SNAPSHOT = 'server/tests/contract/snapshot.test.ts';
const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/** The full commit SHA for `ref` (a SHA, short SHA or branch). */
export async function resolveCommit(sys, cfg, ref) {
  const out = await must(
    sys,
    'gh',
    ['api', `repos/${cfg.githubRepo}/commits/${ref}`, '--jq', '.sha'],
    {
      timeout: 60_000,
    },
  );
  const sha = out.trim();
  if (!SHA_RE.test(sha)) throw new Error(`commit ${ref} did not resolve (${sha.slice(0, 60)})`);
  return sha;
}

/**
 * `pass`, `pending` or `failed` for the `ci` and `image` workflows on the commit.
 * The newest run of each name counts (gh lists newest first).
 */
export async function ciState(sys, cfg, sha) {
  const out = await must(
    sys,
    'gh',
    ['run', 'list', '--repo', cfg.githubRepo, '--commit', sha, '--json', 'name,status,conclusion'],
    { timeout: 60_000 },
  );
  const runs = JSON.parse(out || '[]');
  const latest = {};
  for (const r of runs) if (!(r.name in latest)) latest[r.name] = r;
  const names = ['ci', 'image'];
  const summary = names
    .map((n) => `${n}=${latest[n] ? latest[n].conclusion || latest[n].status : 'none'}`)
    .join(' ');
  if (names.some((n) => latest[n]?.status === 'completed' && latest[n].conclusion !== 'success')) {
    return { state: 'failed', summary };
  }
  if (names.every((n) => latest[n]?.status === 'completed' && latest[n].conclusion === 'success')) {
    return { state: 'pass', summary };
  }
  return { state: 'pending', summary };
}

/** The published digest of `sha-<short>`, or null if it doesn't resolve yet. */
export async function imageDigest(sys, cfg, sha) {
  const r = await sys.run(
    'docker',
    [
      'buildx',
      'imagetools',
      'inspect',
      `${cfg.imageRepo}:sha-${shortSha(sha)}`,
      '--format',
      '{{json .Manifest.Digest}}',
    ],
    { timeout: 120_000 },
  );
  const last = r.stdout.trim().split('\n').pop()?.trim().replace(/^"|"$/g, '') ?? '';
  return r.code === 0 && DIGEST_RE.test(last) ? last : null;
}

async function fileAt(sys, cfg, sha, path) {
  return must(
    sys,
    'gh',
    [
      'api',
      '-H',
      'Accept: application/vnd.github.raw+json',
      `repos/${cfg.githubRepo}/contents/${path}?ref=${sha}`,
    ],
    { timeout: 60_000 },
  );
}

/** Parse the migration count from the journal text. */
export function migrationsFrom(text) {
  const journal = JSON.parse(text);
  if (!Array.isArray(journal.entries) || !journal.entries.length)
    throw new Error('journal has no entries');
  return journal.entries.length;
}

/** Parse the tool count from the contract test; the title and assertion must agree. */
export function toolsFrom(text) {
  const m = text.match(
    /it\('lists exactly (\d+) tools[^\n]*\n\s*expect\(tools\)\.toHaveLength\((\d+)\)/,
  );
  if (!m || m[1] !== m[2]) throw new Error(`could not read the tool count from ${SNAPSHOT}`);
  return Number(m[2]);
}

/** Image counts are authoritative after pull; legacy images fall back to source. */
export async function expectedAt(sys, cfg, sha, { imageRef } = {}) {
  if (imageRef) {
    const result = await sys.run(
      'docker',
      [
        'run',
        '--rm',
        '--pull',
        'never',
        '--network',
        'none',
        '--read-only',
        '--entrypoint',
        'cat',
        imageRef,
        '/app/release.json',
      ],
      { timeout: 60_000 },
    );
    if (result.code === 0) {
      let manifest;
      try {
        manifest = JSON.parse(result.stdout);
      } catch {
        throw new Error('image release.json is not JSON');
      }
      if (
        manifest.commit !== sha ||
        !Number.isInteger(manifest.migrations) ||
        manifest.migrations < 1 ||
        !Number.isInteger(manifest.tools) ||
        manifest.tools < 1
      )
        throw new Error('image release.json has wrong commit or counts');
      return { migrations: manifest.migrations, tools: manifest.tools };
    }
    if (!/release\.json.*(No such file|not found)|No such file.*release\.json/i.test(result.stderr))
      throw new Error(`could not read image release.json: ${result.stderr.trim().slice(-200)}`);
  }
  return {
    migrations: migrationsFrom(await fileAt(sys, cfg, sha, JOURNAL)),
    tools: toolsFrom(await fileAt(sys, cfg, sha, SNAPSHOT)),
  };
}
