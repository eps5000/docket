/** Registry-backed identities for DKT-305. Stored declaration keys are never rewritten. */
import type { SharedPartKind } from '@docket/shared';

export interface RegisteredTarget {
  key: string;
  kind: SharedPartKind;
  paths: readonly string[];
  project?: string;
}

export function isGlobalTarget(key: string): boolean {
  return (
    key.startsWith('agent_file:global/') ||
    (key.startsWith('budget:') && !key.startsWith('budget:project/')) ||
    key.startsWith('doc:global/') ||
    key.startsWith('tool:')
  );
}

/** A glob with no wildcard is also a directory prefix, as in the old registry. */
export function pathPattern(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}${/[*?]/.test(glob) ? '' : '(?:/.*)?'}$`);
}

export function targetPaths(target: RegisteredTarget): readonly string[] {
  if (target.paths.length) return target.paths;
  return target.kind === 'file' ? [target.key.slice(5)] : [];
}

/** Never infer that two typed sections or tools are identical from a shared file. */
export function targetsOverlap(a: RegisteredTarget, b: RegisteredTarget): boolean {
  if (a.key === b.key) return a.project === b.project || isGlobalTarget(a.key);
  const workflowAlias = (legacy: RegisteredTarget, typed: RegisteredTarget) =>
    legacy.kind === 'other' &&
    typed.kind === 'workflow' &&
    legacy.key === `other:workflow-notes-${typed.key.slice(9).toLowerCase()}` &&
    legacy.project === typed.project;
  if (workflowAlias(a, b) || workflowAlias(b, a)) return true;
  if (a.kind !== 'file' && b.kind !== 'file') return false;
  const broad = a.kind === 'file' ? a : b;
  const narrow = a.kind === 'file' ? b : a;
  if (narrow.kind === 'file') return false; // Preserve legacy file-only policy.
  if (
    broad.project !== narrow.project &&
    !(isGlobalTarget(narrow.key) && ['agent_file', 'budget'].includes(narrow.kind))
  )
    return false;
  return targetPaths(broad).some((glob) =>
    targetPaths(narrow).some(
      (path) => pathPattern(glob).test(path) || pathPattern(path).test(glob),
    ),
  );
}

export interface ChangedFileFinding {
  parts: string[];
  files: string[];
  ambiguous: string[];
  unmatched: string[];
}

/** Agent-reported paths prove a file touch, never a particular sibling section/tool. */
export function matchChangedFiles(
  files: readonly string[],
  registered: readonly RegisteredTarget[],
  declared: readonly string[],
): ChangedFileFinding {
  const declaredSet = new Set(declared);
  const parts = new Set<string>();
  const flagged = new Set<string>();
  const ambiguous: string[] = [];
  const unmatched: string[] = [];
  for (const file of files) {
    const hits = registered.filter((part) =>
      targetPaths(part).some((glob) => pathPattern(glob).test(file)),
    );
    if (!hits.length) {
      unmatched.push(file);
      continue;
    }
    if (hits.some((part) => declaredSet.has(part.key))) continue;
    const broad = hits.filter((part) => part.kind === 'file');
    // The exact file key wins over named groups; otherwise rank only paths
    // that actually matched this file and report every tied covering group.
    const exactKey = broad.filter((part) => part.key === `file:${file}`);
    const specificity = (part: RegisteredTarget) =>
      Math.max(
        ...targetPaths(part)
          .filter((path) => pathPattern(path).test(file))
          .map((path) => (path === file ? Number.MAX_SAFE_INTEGER : path.length)),
      );
    const ranked = exactKey.length ? exactKey : broad;
    const mostSpecific = ranked.length ? Math.max(...ranked.map(specificity)) : 0;
    const candidates = ranked.length
      ? ranked.filter((part) => specificity(part) === mostSpecific)
      : hits;
    if (!ranked.length && candidates.length !== 1) {
      ambiguous.push(file);
      continue;
    }
    for (const candidate of candidates) parts.add(candidate.key);
    flagged.add(file);
  }
  return {
    parts: [...parts].sort(),
    files: files.filter((f) => flagged.has(f)),
    ambiguous,
    unmatched,
  };
}
