import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLACEHOLDER = '__DOCKET_WEB_BUNDLE_ID__';

async function filesUnder(root, dir = root) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(root, path)));
    else if (entry.isFile() && entry.name !== 'bundle.json') files.push(path);
  }
  return files;
}

/** Stamp the immutable output, including index.html before its marker is replaced. */
export async function stampBundle(dist) {
  const index = join(dist, 'index.html');
  const html = await readFile(index, 'utf8');
  if (html.split(PLACEHOLDER).length !== 2) throw new Error('Expected one web-bundle placeholder');

  const hash = createHash('sha256');
  for (const file of (await filesUnder(dist)).sort()) {
    hash.update(relative(dist, file).replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(await readFile(file));
    hash.update('\0');
  }
  const id = hash.digest('hex');
  await writeFile(index, html.replace(PLACEHOLDER, id));
  await writeFile(join(dist, 'bundle.json'), JSON.stringify({ web_bundle_id: id }) + '\n');
  return id;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await stampBundle(resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url))));
}
