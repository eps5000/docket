/** Published releases, ancestry and digest checks (DKT-110, FR-017/018). */
import { must } from './proc.mjs';
import { compareVersions, newerThan, parseVersion } from './version.mjs';

const SHA = /^[0-9a-f]{40}$/i;
const DIGEST = /^sha256:[0-9a-f]{64}$/i;
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/;
const REPORT_LIMIT = 20; // shared/src/api/updater.ts UPDATE_RELEASES_MAX

export class ReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReleaseError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new ReleaseError(code, message);
};
const reportTime = (sys) => new Date(sys.now()).toISOString();

/** The running image is authoritative for both version and commit. */
export async function runningRelease(sys, cfg) {
  let raw;
  try {
    raw = await must(sys, 'docker', ['exec', cfg.container, 'cat', '/app/release.json']);
  } catch (err) {
    fail('running_manifest_unavailable', String(err.message));
  }
  let value;
  try {
    value = JSON.parse(raw);
    parseVersion(value.version);
  } catch {
    fail('running_manifest_invalid', 'running image has an invalid release.json');
  }
  if (!SHA.test(value.commit)) fail('running_commit_unknown', 'running commit is unavailable');
  return { version: value.version, commit: value.commit };
}

/** GitHub's paginated release list; only exact version tags are accepted. */
export async function publishedReleases(sys, cfg) {
  let raw;
  try {
    raw = await must(
      sys,
      'gh',
      ['api', '--paginate', '--slurp', `repos/${cfg.githubRepo}/releases?per_page=100`],
      { timeout: 60_000 },
    );
  } catch (err) {
    fail('github_unavailable', String(err.message));
  }
  let pages;
  try {
    pages = JSON.parse(raw);
  } catch {
    fail('github_invalid', 'GitHub returned invalid release JSON');
  }
  if (!Array.isArray(pages)) fail('github_invalid', 'GitHub returned invalid release pages');
  return pages.flat().filter((r) => r && !r.draft && TAG.test(r.tag_name ?? ''));
}

async function descendant(sys, cfg, running, candidate) {
  if (running === candidate) return true;
  let raw;
  try {
    raw = await must(
      sys,
      'gh',
      ['api', `repos/${cfg.githubRepo}/compare/${running}...${candidate}`],
      { timeout: 60_000 },
    );
  } catch (err) {
    fail('github_unavailable', String(err.message));
  }
  let status;
  try {
    status = JSON.parse(raw).status;
  } catch {
    /* handled below */
  }
  if (!['ahead', 'identical', 'behind', 'diverged'].includes(status))
    fail('github_invalid', 'GitHub returned an invalid compare status');
  return status === 'ahead' || status === 'identical';
}

function assetOf(release) {
  const matches = release.assets?.filter((a) => a.name === 'release.json') ?? [];
  if (
    matches.length !== 1 ||
    !/^https:\/\/github\.com\//.test(matches[0].browser_download_url ?? '')
  )
    fail('manifest_missing', `${release.tag_name} has no unique release.json asset`);
  return matches[0];
}

/** Read and validate the published asset; the image digest must agree with GHCR. */
export async function releaseManifest(sys, cfg, release, { verifyDigest = true } = {}) {
  const version = release.tag_name.slice(1);
  const asset = assetOf(release);
  let response;
  try {
    response = await sys.http(asset.browser_download_url, { timeout: 60_000 });
  } catch (err) {
    fail('github_unavailable', String(err.message));
  }
  if (response.status !== 200) fail('github_unavailable', `release.json HTTP ${response.status}`);
  let data;
  try {
    data = JSON.parse(response.text);
  } catch {
    fail('manifest_invalid', 'release.json is not JSON');
  }
  try {
    parseVersion(data.version);
    parseVersion(data.min_updater);
  } catch {
    fail('manifest_invalid', 'release.json has invalid versions');
  }
  if (
    data.version !== version ||
    !SHA.test(data.commit ?? '') ||
    !DIGEST.test(data.digest ?? '') ||
    !Number.isInteger(data.migrations) ||
    data.migrations < 1 ||
    !Number.isInteger(data.tools) ||
    data.tools < 1
  )
    fail('manifest_invalid', `${release.tag_name} has an invalid release.json`);
  if (verifyDigest) {
    let raw;
    try {
      raw = await must(
        sys,
        'docker',
        [
          'buildx',
          'imagetools',
          'inspect',
          `${cfg.imageRepo}:${version}`,
          '--format',
          '{{json .Manifest.Digest}}',
        ],
        { timeout: 120_000 },
      );
    } catch (err) {
      fail('registry_unavailable', String(err.message));
    }
    let actual;
    try {
      actual = JSON.parse(raw.trim());
    } catch {
      fail('registry_invalid', 'GHCR returned an invalid digest');
    }
    if (actual !== data.digest)
      fail('digest_mismatch', `${release.tag_name} GHCR digest differs from release.json`);
  }
  return data;
}

async function assess(sys, cfg, release, running, opts) {
  const version = release.tag_name.slice(1);
  if ((release.prerelease || version.includes('-')) && !opts.includePrereleases)
    fail('prerelease_disabled', `${version} is a prerelease and includePrereleases is off`);
  if (!newerThan(version, running.version))
    fail('not_newer', `${version} is not newer than running ${running.version}`);
  const manifest = await releaseManifest(sys, cfg, release);
  if (!(await descendant(sys, cfg, running.commit, manifest.commit)))
    fail('not_descendant', `${version} commit does not descend from the running commit`);
  return {
    manifest,
    summary: {
      version,
      notes_url: release.html_url,
      commit: manifest.commit,
      ...(release.published_at ? { published_at: release.published_at } : {}),
      min_updater: manifest.min_updater,
      prerelease: version.includes('-'),
    },
  };
}

/** Check for offers. Offline or malformed published data yields a timed failed check. */
export async function checkReleases(sys, cfg, opts = {}) {
  const at = reportTime(sys);
  try {
    const running = await runningRelease(sys, cfg);
    const published = await publishedReleases(sys, cfg);
    const available = [];
    for (const release of published) {
      const version = release.tag_name.slice(1);
      if (
        ((release.prerelease || version.includes('-')) && !opts.includePrereleases) ||
        !newerThan(version, running.version)
      )
        continue;
      try {
        const { summary } = await assess(sys, cfg, release, running, opts);
        available.push(summary);
      } catch (err) {
        if (err.code !== 'not_descendant') throw err;
      }
    }
    available.sort((a, b) => compareVersions(b.version, a.version));
    return { available: available.slice(0, REPORT_LIMIT), check: { at, ok: true } };
  } catch (err) {
    return { available: [], check: { at, ok: false, error: err.code ?? 'release_check_failed' } };
  }
}

/** Recheck the exact request at action time; never trust a stale offer from Docket. */
export async function verifyRequestedRelease(sys, cfg, version, opts = {}) {
  parseVersion(version);
  const running = await runningRelease(sys, cfg);
  const published = await publishedReleases(sys, cfg);
  const release = published.find((r) => r.tag_name === `v${version}`);
  if (!release) fail('not_published', `${version} is not a published GitHub Release`);
  return assess(sys, cfg, release, running, opts);
}
