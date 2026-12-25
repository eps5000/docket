// Lexical only. Never resolve against the collector's cwd or filesystem.
import { posix, win32 } from 'node:path';

function form(platform, root, parts) {
  return Object.freeze({ platform, root, parts: Object.freeze(parts) });
}

/** Parse an original observation on a specified platform. No default host. */
export function canonicalize(raw, platform) {
  if (typeof raw !== 'string' || raw.includes('\0') || !raw.isWellFormed()) return null;
  if (platform === 'posix' && posix.isAbsolute(raw)) {
    return form(platform, '/', posix.normalize(raw).split('/').filter(Boolean));
  }
  if (platform !== 'win32' || !win32.isAbsolute(raw)) return null;

  const { root } = win32.parse(raw);
  const volume = root
    .split('\\')
    .flatMap((part) => part.split('/'))
    .filter(Boolean);
  let identity;
  if (volume.length === 1 && volume[0].endsWith(':')) {
    identity = volume[0];
  } else if (volume.length === 2) {
    const [server, share] = volume;
    if (['?', '.', '..'].includes(server) || ['.', '..'].includes(share)) return null;
    identity = '//' + server + '/' + share;
  } else {
    // Root-relative paths depend on the current drive.
    return null;
  }
  const normalized = win32.normalize(raw);
  const tail = normalized.slice(win32.parse(normalized).root.length);
  return form(platform, identity.toLowerCase(), tail.toLowerCase().split('\\').filter(Boolean));
}

/**
 * Only a trusted tag supplies the original spelling. Legacy normalization
 * can erase arbitrarily many literal POSIX trailing backslashes. For any cwd
 * some sibling excludes it, even on an exact match. A collapsed UNC spelling
 * also loses its volume. Only a fully qualified drive survives this boundary.
 */
export function readings(registration, provenance) {
  if (provenance !== undefined) {
    const original = canonicalize(registration, provenance);
    return original ? [original] : [];
  }
  const windows = canonicalize(registration, 'win32');
  return windows && !windows.root.startsWith('//') ? [windows] : [];
}

/** Locale-independent total order on canonical forms. */
export function compare(left, right) {
  const a = JSON.stringify([left.platform, left.root, left.parts]);
  const b = JSON.stringify([right.platform, right.root, right.parts]);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Supply a fresh cwd on every call. For a repo-ID seed, pass its embedded
 * path as argument four. An explicitly missing seed fails closed.
 */
export function isWithin(cwd, registration, provenance, embeddedPath) {
  const roots = readings(registration, provenance);
  if (!roots.length) return false;
  if (arguments.length >= 4) {
    const seed = readings(embeddedPath, provenance);
    if (seed.length !== roots.length || roots.some((root, i) => compare(root, seed[i]) !== 0))
      return false;
  }
  return roots.every(({ platform, root, parts }) => {
    const current = canonicalize(cwd, platform);
    return current?.root === root && parts.every((part, i) => current.parts[i] === part);
  });
}
