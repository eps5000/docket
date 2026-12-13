/** Counts for browser journeys come from the files the server ships, not a fixed roster. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const skillsRoot = join(root, 'skills');
const skillFiles = readdirSync(skillsRoot, { withFileTypes: true }).flatMap((entry) => {
  if (!entry.isDirectory() || !existsSync(join(skillsRoot, entry.name, 'SKILL.md'))) return [];
  const references = join(skillsRoot, entry.name, 'references');
  return [
    `skill:${entry.name}`,
    ...(existsSync(references)
      ? readdirSync(references, { withFileTypes: true })
          .filter((ref) => ref.isFile() && ref.name.endsWith('.md'))
          .map((ref) => `skill:${entry.name}--${ref.name.slice(0, -3)}`)
      : []),
  ];
});

for (const file of ['AGENTS-docket.md', 'ONBOARDING-guide.md']) {
  if (!existsSync(join(root, 'docs', 'templates', file))) {
    throw new Error(`Missing shipped agent file: ${file}`);
  }
}

// CI does not build @docket/shared before loading e2e specs. Count the declared
// INSTALLED_SCRIPT_KEYS from source so a new installed script changes the expectation.
const installSource = readFileSync(join(root, 'shared', 'src', 'install.ts'), 'utf8');
function scriptKeyCount(name: string): number {
  const body = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const;`).exec(
    installSource,
  )?.[1];
  if (!body) throw new Error(`Missing ${name} declaration`);
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'))
    .reduce((count, line) => {
      const spread = /^\.\.\.([A-Z_]+),$/.exec(line);
      if (spread) return count + scriptKeyCount(spread[1]!);
      if (/^`\$\{SCRIPT_PREFIX\}\$\{[A-Z_0-9]+\}`,$/.test(line)) return count + 1;
      throw new Error(`Unrecognized ${name} entry: ${line}`);
    }, 0);
}

const installed = skillFiles.length + 1; // AGENTS.md block; onboarding guide is read separately.

/** Default table includes the onboarding guide and one heading row. */
export const defaultAgentFileRows = installed + 2;
/** A repo install includes every installed agent file, the scripts and its connection. */
export const repoInstallFileCount = installed + scriptKeyCount('INSTALLED_SCRIPT_KEYS') + 1;
/** The run's instruction summary shows one file by name, then this many more. */
export const otherInstructionFiles = installed - 1;
/** Each docket-worker reference should exist in the installed repo. */
export const workerReferenceNames = skillFiles
  .filter((key) => key.startsWith('skill:docket-worker--'))
  .map((key) => `${key.slice('skill:docket-worker--'.length)}.md`)
  .sort();
