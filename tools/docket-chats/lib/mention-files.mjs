import { randomUUID } from 'node:crypto';
import { execGit } from './worktree.mjs';

/** Git's index is the only source of file suggestions. Modes exclude links and submodules. */
export async function trackedMentionFiles(cwd, git = execGit) {
  const output = await git(cwd, ['ls-files', '--cached', '--stage', '-z', '--full-name'], 15_000);
  return output
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const tab = entry.indexOf('\t');
      if (tab < 0 || !/^100(?:644|755) [a-f0-9]{40,64} 0$/.test(entry.slice(0, tab))) return [];
      return [entry.slice(tab + 1)];
    });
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
