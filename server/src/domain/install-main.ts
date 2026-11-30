/**
 * What a project's main branch holds of its Docket install (owner decision 56;
 * BUILD_SPEC §5.39). The helper on the host reads it (B76; Docket runs no git):
 * `git show` of the manifest on origin's copy of the main branch, else the
 * local one, parsed there so only Docket's own identifiers and hashes are
 * sent. No fetch, so it's as current as the repo's last fetch. Without fresh
 * facts from the helper it's `unknown`, and callers must say so rather than
 * guess.
 */
import { INSTALL_CLIENTS, installLayout, type InstallClient } from '@docket/shared';
import type { Db } from '../db/client.js';
import { freshHostGit } from './host-git.js';
import type { ManifestMap } from './installs.js';
import { validBranch } from './radar.js';

export type MainManifest =
  | { state: 'unknown'; branch: string | null }
  | { state: 'absent'; branch: string }
  | { state: 'present'; branch: string; install_id: string | null; manifest: ManifestMap };

/** B76: the manifests the helper reads on the main branch, per client. */
export function manifestRequest(): { client: InstallClient; paths: string[] }[] {
  return INSTALL_CLIENTS.map((client) => {
    const layout = installLayout(client, 'repo');
    return { client, paths: [layout.manifest, layout.legacyManifest] };
  });
}

/** Each client's manifest on the project's main branch, from the helper's fresh facts. */
export function readMainManifests(
  db: Db,
  project: { key: string; repo_path: string | null; main_branch: string },
  clients: readonly InstallClient[],
  now: string,
): Map<InstallClient, MainManifest> {
  const branch = project.main_branch;
  const out = new Map<InstallClient, MainManifest>();
  if (!project.repo_path || !validBranch(branch)) {
    for (const c of clients) out.set(c, { state: 'unknown', branch: null });
    return out;
  }
  const facts = freshHostGit(db, project, now);
  for (const client of clients) {
    const m = facts?.manifests[client];
    if (!m || m.state === 'unknown') {
      out.set(client, { state: 'unknown', branch });
    } else if (m.state === 'absent') {
      out.set(client, { state: 'absent', branch });
    } else {
      const manifest: ManifestMap = {};
      for (const f of m.files) manifest[f.key] = { version_id: f.version_id, sha256: f.sha256 };
      out.set(client, { state: 'present', branch, install_id: m.install_id, manifest });
    }
  }
  return out;
}

/**
 * DKT-60 FR-209: where the project's constitution is, in the order the helper
 * tries them on main: the path recorded at the kit approval, else
 * `docs/CONSTITUTION.md` (also DKT's own path since DKT-96), else the legacy
 * `.specify/memory/constitution.md` for other projects.
 */
export const CONSTITUTION_FALLBACK_PATHS = [
  'docs/CONSTITUTION.md',
  '.specify/memory/constitution.md',
] as const;

const CONSTITUTION_PATH_RE = /^[A-Za-z0-9._/-]{1,300}$/;

export function constitutionRequest(recorded: string | null): { paths: string[] } {
  const own =
    recorded && CONSTITUTION_PATH_RE.test(recorded) && !recorded.split('/').includes('..')
      ? recorded.replace(/^\.\//, '')
      : null;
  return { paths: own ? [own] : [...CONSTITUTION_FALLBACK_PATHS] };
}

/** The constitution on main as the helper last read it; `unknown` without fresh facts. */
export type MainConstitution =
  | { state: 'unknown' }
  | { state: 'absent' }
  | { state: 'present'; path: string; starter: string | null };

export function readMainConstitution(
  db: Db,
  project: { key: string; repo_path: string | null; main_branch: string },
  now: string,
): MainConstitution {
  if (!project.repo_path || !validBranch(project.main_branch)) return { state: 'unknown' };
  const c = freshHostGit(db, project, now)?.constitution;
  if (!c || c.state === 'unknown') return { state: 'unknown' };
  if (c.state === 'absent' || !c.path) return { state: 'absent' };
  return { state: 'present', path: c.path, starter: c.starter };
}
