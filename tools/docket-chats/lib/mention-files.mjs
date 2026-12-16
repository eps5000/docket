import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { execGit } from './worktree.mjs';

/** The installed host runner is standalone; mirror shared/src/chat-files.ts here. */
function isSensitiveChatFileName(name) {
  return (
    /^(?:id_rsa|id_ed25519|credentials|secrets|service[-_]?account)/i.test(name) ||
    /(?:^|[._-])(?:env|envrc|npmrc|pypirc|netrc|git[-_]?credentials|pem|key|pfx|p12|kdbx|jks|keystore|credentials?|passwords?|secrets?|tokens?|service[-_]?account|private[-_]?key)(?=$|[._-])/i.test(
      name,
    )
  );
}

export function safeMentionFile(path) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.length > 1000 ||
    path.includes('\\') ||
    [...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    path.startsWith('/') ||
    /^[A-Za-z]:/.test(path)
  )
    return false;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return false;
  return parts.every((part) => !isSensitiveChatFileName(part));
}

async function liveRegularFile(root, path) {
  let candidate = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    candidate = join(candidate, part);
    const stat = await lstat(candidate);
    if (stat.isSymbolicLink()) return false;
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) return false;
    const resolved = await realpath(candidate);
    const within = relative(root, resolved);
    if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return false;
  }
  return true;
}

/** Git's index is the only source of file suggestions. Modes exclude links and submodules. */
export async function trackedMentionFiles(cwd, git = execGit) {
  const root = await realpath(cwd);
  const output = await git(cwd, ['ls-files', '--cached', '--stage', '-z', '--full-name'], 15_000);
  const indexed = output
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const tab = entry.indexOf('\t');
      if (tab < 0 || !/^100(?:644|755) [a-f0-9]{40,64} 0$/.test(entry.slice(0, tab))) return [];
      return [entry.slice(tab + 1)];
    });
  const safe = [];
  for (const path of indexed) {
    if (!safeMentionFile(path)) continue;
    try {
      if (await liveRegularFile(root, path)) safe.push(path);
    } catch {
      // A missing or swapped path is not a suggestion.
    }
  }
  return safe;
}

/** Keep each host request well inside Docket's 64 KiB body limit. */
export async function publishMentionFiles(docket, turnId, cwd, git = execGit) {
  const paths = await trackedMentionFiles(cwd, git);
  const chunks = [];
  let chunk = [];
  let bytes = 0;
  for (const path of paths) {
    const size = Buffer.byteLength(JSON.stringify(path), 'utf8') + 1;
    if (chunk.length && (bytes + size > 32_000 || chunk.length >= 400)) {
      chunks.push(chunk);
      chunk = [];
      bytes = 0;
    }
    chunk.push(path);
    bytes += size;
  }
  chunks.push(chunk);
  const snapshot_id = randomUUID();
  for (const [chunk_index, batch] of chunks.entries()) {
    await docket.mentionFiles(turnId, {
      snapshot_id,
      chunk_index,
      paths: batch,
      complete: chunk_index === chunks.length - 1,
    });
  }
  return paths.length;
}
