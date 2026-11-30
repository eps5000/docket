/**
 * The app version (DKT-100 FR-014): the image's /app/release.json, written at build
 * time from `git describe` (scripts/release-manifest.mjs), else server/package.json.
 */
import { readFileSync } from 'node:fs';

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
