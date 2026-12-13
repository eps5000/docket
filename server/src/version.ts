/**
 * The app version (DKT-100 FR-014): the image's /app/release.json, written at build
 * time from `git describe` (scripts/release-manifest.mjs), else server/package.json.
 */
import { readFileSync, statSync } from 'node:fs';

const releaseFile = new URL('../../release.json', import.meta.url);
const packageFile = new URL('../package.json', import.meta.url);

/** In the image, dist/version.js resolves ../../release.json to /app/release.json. */
export function readAppManifest(file: URL = releaseFile): {
  version: string | null;
  commit: string | null;
} {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; commit?: unknown };
    return {
      version: typeof data.version === 'string' && data.version !== '' ? data.version : null,
      commit:
        typeof data.commit === 'string' && /^[0-9a-f]{40}$/i.test(data.commit)
          ? data.commit.toLowerCase()
          : null,
    };
  } catch {
    return { version: null, commit: null };
  }
}

/** The version from the first readable file that names one. */
export function readAppVersion(files: URL[] = [releaseFile, packageFile]): string {
  for (const file of files) {
    const version = readAppManifest(file).version;
    if (version) return version;
  }
  return '0.0.0';
}

const appManifest = readAppManifest();
export const APP_VERSION = appManifest.version ?? readAppVersion([packageFile]);
export const APP_COMMIT = appManifest.commit;

/** Identity stamped into the served index.html after Vite builds the web assets. */
let webBundleCache:
  { href: string; mtimeMs: number; ctimeMs: number; size: number; id: string } | undefined;

export function readWebBundleId(
  file: URL = new URL('../../web/dist/bundle.json', import.meta.url),
): string {
  try {
    const stat = statSync(file);
    if (
      webBundleCache?.href === file.href &&
      webBundleCache.mtimeMs === stat.mtimeMs &&
      webBundleCache.ctimeMs === stat.ctimeMs &&
      webBundleCache.size === stat.size
    )
      return webBundleCache.id;
    const { web_bundle_id } = JSON.parse(readFileSync(file, 'utf8')) as {
      web_bundle_id?: unknown;
    };
    if (typeof web_bundle_id === 'string' && /^[0-9a-f]{64}$/.test(web_bundle_id)) {
      webBundleCache = {
        href: file.href,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        size: stat.size,
        id: web_bundle_id,
      };
      return web_bundle_id;
    }
  } catch {
    // A source-only server may run without a built web app.
  }
  return 'unbuilt';
}

/** Exact commit baked into the running image. */
export function readAppCommit(file: URL = releaseFile): string | null {
  return readAppManifest(file).commit;
}
