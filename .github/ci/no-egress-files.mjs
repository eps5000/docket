/**
 * DKT-751: the files one part of the no-network contract rerun (FR-106) runs.
 *
 *   node .github/ci/no-egress-files.mjs <part> <count>   (prints server-relative paths)
 *
 * Every contract and integration file runs in exactly one part, except the route matrix,
 * which runs in every part and splits itself by DOCKET_ROUTE_PART (DKT-697). Files are dealt
 * largest first to the part with fewer bytes so far: size tracks run time well enough to keep
 * the parts within a few percent, with no timing file to maintain.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SERVER = 'server';
export const DIRS = ['tests/contract', 'tests/integration'];
export const ROUTES = 'tests/integration/routes.test.ts';
/** Proves the network is off; runs in server-integration, not in the rerun. */
export const EXCLUDED = ['tests/integration/no-egress.test.ts'];

/** Every file the rerun covers, server-relative, sorted. */
export function rerunFiles(root = SERVER) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.test.ts') && !EXCLUDED.includes(path)) files.push(path);
    }
  };
  for (const dir of DIRS) walk(dir);
  return files.sort();
}

/** @returns {string[][]} the files of each part; the route matrix is in every part. */
export function splitParts(files, sizeOf, count) {
  const parts = Array.from({ length: count }, () => ({ bytes: 0, files: [] }));
  const rest = files.filter((file) => file !== ROUTES);
  rest.sort((a, b) => sizeOf(b) - sizeOf(a) || (a < b ? -1 : 1));
  for (const file of rest) {
    const lightest = parts.reduce((best, part) => (part.bytes < best.bytes ? part : best));
    lightest.files.push(file);
    lightest.bytes += sizeOf(file);
  }
  return parts.map((part) => [...part.files.sort(), ...(files.includes(ROUTES) ? [ROUTES] : [])]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const part = Number(process.argv[2]);
  const count = Number(process.argv[3]);
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    !Number.isInteger(part) ||
    part < 1 ||
    part > count
  ) {
    console.error('usage: node .github/ci/no-egress-files.mjs <part> <count>');
    process.exit(2);
  }
  const sizeOf = (file) => statSync(join(SERVER, file)).size;
  console.log(splitParts(rerunFiles(), sizeOf, count)[part - 1].join('\n'));
}
