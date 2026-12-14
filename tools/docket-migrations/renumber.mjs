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
  // One invocation observes the current main, even when this worktree has not fetched it yet.
  const remotes = git(root, 'remote').toString('utf8').split(/\r?\n/);
  if (remotes.includes('origin')) git(root, 'fetch', '--no-tags', 'origin', 'main');
  const base = git(root, 'merge-base', 'HEAD', MAIN).toString('utf8').trim();
  const branchJournalPath = join(root, JOURNAL);
  const branchBytes = readFileSync(branchJournalPath);
  const branch = readJournal(branchBytes, 'branch');
  const baseJournal = readJournal(show(root, base, JOURNAL), 'merge base');
  const mainJournal = readJournal(show(root, MAIN, JOURNAL), MAIN);
  for (const [journal, source] of [
    [baseJournal, 'merge base'],
    [branch, 'branch'],
    [mainJournal, MAIN],
  ])
    checkJournal(journal, source);
  sameBaseEntries(baseJournal, branch, 'branch');
  sameBaseEntries(baseJournal, mainJournal, MAIN);

  const baseTags = new Set(baseJournal.entries.map(({ tag }) => tag));
  const mainTags = new Set(mainJournal.entries.map(({ tag }) => tag));
  const branchOnly = branch.entries.filter(({ tag }) => {
    if (baseTags.has(tag)) return false;
    if (!mainTags.has(tag)) return true;
    const local = join(root, MIGRATIONS, `${tag}.sql`);
    if (!existsSync(local)) throw new Error(`Missing branch SQL file ${tag}.sql`);
    return !readFileSync(local).equals(show(root, MAIN, `${MIGRATIONS}/${tag}.sql`));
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
    if (!existsSync(source)) throw new Error(`Missing branch SQL file ${entry.tag}.sql`);
    if (source !== target && existsSync(target))
      throw new Error(`Target already exists: ${tag}.sql`);
    renamed.push({
      source,
      target,
      bytes: readFileSync(source),
      oldTag: entry.tag,
      tag,
      entry: { ...entry, idx, when: whenBase + offset + 1, tag },
    });
    if (tag !== entry.tag) replacements.push([entry.tag, tag]);
  }

  for (const { tag } of mainJournal.entries) {
    const path = join(root, MIGRATIONS, `${tag}.sql`);
    if (existsSync(path) && !branchOnly.some((entry) => entry.tag === tag)) {
      const mainBytes = show(root, MAIN, `${MIGRATIONS}/${tag}.sql`);
      if (!readFileSync(path).equals(mainBytes))
        throw new Error(`Local SQL file ${tag}.sql differs from main; merge it manually`);
    }
  }

  // A journal containing main's entries still conflicts in Git unless main is
  // integrated. Resolve only the migration files this command knows about.
  const mainAhead = Number(git(root, 'rev-list', '--count', `HEAD..${MAIN}`).toString('utf8')) > 0;
  if (mainAhead) {
    if (git(root, 'status', '--porcelain', '--untracked-files=all').toString('utf8').trim())
      throw new Error('Commit or remove worktree changes before renumbering against newer main');
    let mergeError;
    try {
      git(root, 'merge', '--no-commit', '--no-ff', MAIN);
    } catch (error) {
      mergeError = error;
    }
    const unmerged = git(root, 'diff', '--name-only', '--diff-filter=U', '-z')
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    const allowed = new Set([
      JOURNAL,
      ...branchOnly
        .filter(({ tag }) => mainTags.has(tag))
        .map(({ tag }) => `${MIGRATIONS}/${tag}.sql`),
    ]);
    const unrelated = unmerged.filter((path) => !allowed.has(path));
    if (unrelated.length > 0 || (mergeError && unmerged.length === 0)) {
      git(root, 'merge', '--abort');
      throw new Error(
        unrelated.length > 0
          ? `Unrelated merge conflicts: ${unrelated.join(', ')}`
          : `Could not merge ${MAIN}: ${mergeError.message}`,
      );
    }
  }

  for (const { source, target, bytes, oldTag } of renamed) {
    if (!existsSync(target) || !readFileSync(target).equals(bytes)) writeFileSync(target, bytes);
    if (source !== target && !mainTags.has(oldTag) && existsSync(source)) unlinkSync(source);
  }
  for (const { tag } of mainJournal.entries) {
    const path = join(root, MIGRATIONS, `${tag}.sql`);
    const mainBytes = show(root, MAIN, `${MIGRATIONS}/${tag}.sql`);
    if (!existsSync(path) || !readFileSync(path).equals(mainBytes)) writeFileSync(path, mainBytes);
  }

  const newJournal = {
    ...mainJournal,
    entries: [...mainJournal.entries, ...renamed.map(({ entry }) => entry)],
  };
  const nextBytes = `${JSON.stringify(newJournal, null, 2)}\n`;
  if (readFileSync(branchJournalPath, 'utf8') !== nextBytes)
    writeFileSync(branchJournalPath, nextBytes);

  const paths = git(root, 'ls-files', '-c', '-o', '--exclude-standard', '-z')
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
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
  if (mainAhead) {
    git(root, 'add', '-A');
    git(root, 'commit', '--no-edit');
  }
  console.log(
    `Renumbered ${renamed.map(({ oldTag, tag }) => `${oldTag} -> ${tag}`).join(', ')}; updated ${changed.length} reference file(s).`,
  );
}

try {
  main();
} catch (error) {
  console.error(`Migration renumber failed: ${error.message}`);
  process.exitCode = 1;
}
