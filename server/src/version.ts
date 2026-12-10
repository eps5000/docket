/**
 * The app version (DKT-100 FR-014): the image's /app/release.json, written at build
 * time from `git describe` (scripts/release-manifest.mjs), else server/package.json.
 */
import { readFileSync, statSync } from 'node:fs';

/**
 * The version from the first readable file that names one. In the image,
 * dist/version.js sits at /app/server/dist, so ../../release.json is /app/release.json;
 * src/version.ts and dist/version.js both sit one level below package.json.
 */
export function readAppVersion(
  files: URL[] = [
    new URL('../../release.json', import.meta.url),
    new URL('../package.json', import.meta.url),
  ],
): string {
  for (const file of files) {
    try {
      const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
      if (typeof version === 'string' && version !== '') return version;
    } catch {
      // Missing or unreadable: try the next file.
    }
  }
  return '0.0.0';
}

export const APP_VERSION = readAppVersion();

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

/** Exact commit baked into the running image. An absent manifest leaves retirement waiting. */
export function readAppCommit(
  file: URL = new URL('../../release.json', import.meta.url),
): string | null {
  try {
    const { commit } = JSON.parse(readFileSync(file, 'utf8')) as { commit?: unknown };
    return typeof commit === 'string' && /^[0-9a-f]{40}$/i.test(commit)
      ? commit.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

export const APP_COMMIT = readAppCommit();
