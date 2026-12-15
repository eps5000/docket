#!/usr/bin/env node
/** Renumber this branch's new migrations after origin/main advances. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const JOURNAL = 'server/src/db/migrations/meta/_journal.json';
const MIGRATIONS = 'server/src/db/migrations';
const MAIN = 'origin/main';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, maxBuffer: 20_000_000 });
}

function show(cwd, ref, path) {
  return git(cwd, 'show', `${ref}:${path}`);
}

function pendingMerge(cwd) {
  try {
    return git(cwd, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').toString('utf8').trim();
  } catch {
    return null;
  }
}

function unmergedPaths(cwd) {
  return git(cwd, 'diff', '--name-only', '--diff-filter=U', '-z')
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
}

function readJournal(bytes, source) {
  const journal = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(journal.entries)) throw new Error(`${source} has no journal entries`);
  return journal;
}

function checkJournal(journal, source) {
  for (const [index, entry] of journal.entries.entries()) {
    if (entry.idx !== index || !entry.tag.startsWith(`${String(index).padStart(4, '0')}_`))
      throw new Error(`${source} has a number gap or mismatch at entry ${index}`);
    if (index > 0 && entry.when <= journal.entries[index - 1].when)
      throw new Error(`${source} has a non-increasing when at entry ${index}`);
  }
}

function sameBaseEntries(base, other, source) {
  for (const [index, entry] of base.entries.entries()) {
    if (JSON.stringify(entry) !== JSON.stringify(other.entries[index]))
      throw new Error(`${source} changed existing migration ${entry.tag}; merge it manually`);
  }
}

function textWithReplacements(bytes, replacements) {
  if (bytes.includes(0)) return null;
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) return null;
  let updated = text;
  for (const [from, to] of replacements) updated = updated.split(from).join(to);
  return updated === text ? null : updated;
}

function main() {
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel').toString('utf8').trim();
  const openMerge = pendingMerge(root);
  if (openMerge) {
    const originMain = git(root, 'rev-parse', MAIN).toString('utf8').trim();
    if (openMerge !== originMain)
      throw new Error('Another merge is open; finish it or run git merge --abort first');
  } else {
    // One invocation observes current main even when this worktree has not fetched it yet.
    const remotes = git(root, 'remote').toString('utf8').split(/\r?\n/);
    if (remotes.includes('origin')) git(root, 'fetch', '--no-tags', 'origin', 'main');
  }
  const mainRef = openMerge ?? MAIN;
  const base = git(root, 'merge-base', 'HEAD', mainRef).toString('utf8').trim();
  const branchJournalPath = join(root, JOURNAL);
  // An already-open merge may have conflict markers in the working journal.
  const branchBytes = openMerge ? show(root, 'HEAD', JOURNAL) : readFileSync(branchJournalPath);
  const branch = readJournal(branchBytes, 'branch');
  const baseJournal = readJournal(show(root, base, JOURNAL), 'merge base');
  const mainJournal = readJournal(show(root, mainRef, JOURNAL), mainRef);
  for (const [journal, source] of [
    [baseJournal, 'merge base'],
    [branch, 'branch'],
    [mainJournal, mainRef],
  ])
    checkJournal(journal, source);
  sameBaseEntries(baseJournal, branch, 'branch');
  sameBaseEntries(baseJournal, mainJournal, mainRef);

  const baseTags = new Set(baseJournal.entries.map(({ tag }) => tag));
  const mainTags = new Set(mainJournal.entries.map(({ tag }) => tag));
  const branchSql = (tag) => {
    const path = `${MIGRATIONS}/${tag}.sql`;
    return openMerge ? show(root, 'HEAD', path) : readFileSync(join(root, path));
  };
  const branchOnly = branch.entries.filter(({ tag }) => {
    if (baseTags.has(tag)) return false;
    if (!mainTags.has(tag)) return true;
    return !branchSql(tag).equals(show(root, mainRef, `${MIGRATIONS}/${tag}.sql`));
  });
  if (branchOnly.length === 0) {
    console.log('No branch migrations to renumber.');
    return;
  }

  const replacements = [];
  const renamed = [];
  const whenBase = mainJournal.entries.at(-1)?.when ?? 0;
  for (const [offset, entry] of branchOnly.entries()) {
    const idx = mainJournal.entries.length + offset;
    const tag = `${String(idx).padStart(4, '0')}_${entry.tag.replace(/^\d{4}_/, '')}`;
    const source = join(root, MIGRATIONS, `${entry.tag}.sql`);
    const target = join(root, MIGRATIONS, `${tag}.sql`);
    if (!openMerge && !existsSync(source))
      throw new Error(`Missing branch SQL file ${entry.tag}.sql`);
    if (source !== target && existsSync(target))
      throw new Error(`Target already exists: ${tag}.sql`);
    renamed.push({
      source,
      target,
      bytes: branchSql(entry.tag),
      oldTag: entry.tag,
      tag,
      entry: { ...entry, idx, when: whenBase + offset + 1, tag },
    });
    if (tag !== entry.tag) replacements.push([entry.tag, tag]);
  }

  for (const { tag } of mainJournal.entries) {
    const path = join(root, MIGRATIONS, `${tag}.sql`);
    if (existsSync(path) && !branchOnly.some((entry) => entry.tag === tag)) {
      const mainBytes = show(root, mainRef, `${MIGRATIONS}/${tag}.sql`);
      if (!readFileSync(path).equals(mainBytes))
        throw new Error(`Local SQL file ${tag}.sql differs from main; merge it manually`);
    }
  }

  // A journal containing main's entries still conflicts in Git unless main is
  // integrated. Resolve only the migration files this command knows about.
  const mainAhead =
    Number(git(root, 'rev-list', '--count', `HEAD..${mainRef}`).toString('utf8')) > 0;
  if (mainAhead && !openMerge) {
    if (git(root, 'status', '--porcelain', '--untracked-files=all').toString('utf8').trim())
      throw new Error('Commit or remove worktree changes before renumbering against newer main');
    try {
      git(root, 'merge', '--no-commit', '--no-ff', mainRef);
    } catch (error) {
      if (!pendingMerge(root)) throw new Error(`Could not merge ${mainRef}: ${error.message}`);
    }
  }

  for (const { source, target, bytes, oldTag } of renamed) {
    if (!existsSync(target) || !readFileSync(target).equals(bytes)) writeFileSync(target, bytes);
    if (source !== target && !mainTags.has(oldTag) && existsSync(source)) unlinkSync(source);
  }
  for (const { tag } of mainJournal.entries) {
    const path = join(root, MIGRATIONS, `${tag}.sql`);
    const mainBytes = show(root, mainRef, `${MIGRATIONS}/${tag}.sql`);
    if (!existsSync(path) || !readFileSync(path).equals(mainBytes)) writeFileSync(path, mainBytes);
  }

  const newJournal = {
    ...mainJournal,
    entries: [...mainJournal.entries, ...renamed.map(({ entry }) => entry)],
  };
  const nextBytes = `${JSON.stringify(newJournal, null, 2)}\n`;
  if (readFileSync(branchJournalPath, 'utf8') !== nextBytes)
    writeFileSync(branchJournalPath, nextBytes);

  const paths = [
    ...new Set(
      git(root, 'ls-files', '-c', '-o', '--exclude-standard', '-z')
        .toString('utf8')
        .split('\0')
        .filter(Boolean),
    ),
  ];
  const changed = [];
  for (const path of paths) {
    if (path === JOURNAL) continue;
    const absolute = join(root, path);
    if (!existsSync(absolute)) continue;
    const updated = textWithReplacements(readFileSync(absolute), replacements);
    if (updated !== null) {
      writeFileSync(absolute, updated);
      changed.push(path);
    }
  }
  console.log(
    `Renumbered ${renamed.map(({ oldTag, tag }) => `${oldTag} -> ${tag}`).join(', ')}; updated ${changed.length} reference file(s).`,
  );
  if (mainAhead || openMerge) {
    const unresolved = new Set(unmergedPaths(root));
    const stagePaths = [
      ...new Set([
        JOURNAL,
        ...renamed.flatMap(({ oldTag, tag }) => [
          `${MIGRATIONS}/${oldTag}.sql`,
          `${MIGRATIONS}/${tag}.sql`,
        ]),
        ...mainJournal.entries
          .slice(baseJournal.entries.length)
          .map(({ tag }) => `${MIGRATIONS}/${tag}.sql`),
        ...changed.filter((path) => !unresolved.has(path)),
      ]),
    ];
    git(root, 'add', '-A', '--', ...stagePaths);
    const remaining = unmergedPaths(root);
    if (remaining.length > 0) {
      console.log('Migration renumbering is done and staged. The merge remains open.');
      console.log(`Resolve these other files: ${remaining.join(', ')}`);
      console.log('Resolve them, run git add on those files, then git commit finishes the merge.');
      return 3;
    }
    git(root, 'commit', '--no-edit');
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`Migration renumber failed: ${error.message}`);
  process.exitCode = 1;
}
