/**
 * Preflight, pull and swap (FR-007). Production runs from a compose pin by
 * digest with `pull_policy: never`, so compose can only start the exact image
 * this tool pulled and verified.
 */
import { join } from 'node:path';
import { must, shortSha } from './proc.mjs';

export const imageRef = (cfg, digest) => `${cfg.imageRepo}@${digest}`;

const composeArgs = (cfg, pin) => [
  'compose',
  ...cfg.composeFiles.flatMap((f) => ['-f', f]),
  '-f',
  pin,
];

/** Write the pin file; returns its path. */
export function writePin(sys, cfg, ref, sha) {
  sys.mkdirp(cfg.stateDir);
  const pin = join(cfg.stateDir, `compose.pin-${shortSha(sha)}.yaml`);
  sys.writeFile(
    pin,
    ['services:', `  ${cfg.service}:`, `    image: ${ref}`, '    pull_policy: never', ''].join(
      '\n',
    ),
  );
  return pin;
}

/** Compose must resolve only to the digest, with the data volume and required mounts. */
export async function preflight(sys, cfg, ref, pin) {
  const opts = { cwd: cfg.composeDir, timeout: 60_000 };
  const images = await sys.run('docker', [...composeArgs(cfg, pin), 'config', '--images'], opts);
  if (images.code !== 0 || images.stdout.trim() !== ref) {
    throw new Error(
      `compose does not resolve only to the digest: ${(images.stdout + images.stderr).trim().slice(0, 300)}`,
    );
  }
  const json = await must(
    sys,
    'docker',
    [...composeArgs(cfg, pin), 'config', '--format', 'json'],
    opts,
  );
  const svc = JSON.parse(json).services?.[cfg.service];
  if (!svc) throw new Error(`compose has no service ${cfg.service}`);
  const vols = (svc.volumes ?? []).map((v) => ({ source: v.source, target: v.target }));
  const targets = vols.map((v) => v.target);
  if (!vols.some((v) => v.target === '/data' && v.source === cfg.volume)) {
    throw new Error(`compose does not mount ${cfg.volume} at /data: ${JSON.stringify(vols)}`);
  }
  const missing = cfg.requiredMounts.filter((t) => !targets.includes(t));
  if (missing.length) throw new Error(`compose is missing mounts ${missing.join(', ')}`);
  return targets.sort();
}

/** Pull by digest and check the pulled image carries it. */
export async function pullImage(sys, ref, digest) {
  const p = await sys.run('docker', ['pull', ref], { timeout: 900_000 });
  if (p.code !== 0) throw new Error(`pull failed: ${(p.stdout + p.stderr).trim().slice(-300)}`);
  const rd = await must(sys, 'docker', [
    'image',
    'inspect',
    ref,
    '--format',
    '{{json .RepoDigests}}',
  ]);
  if (!rd.includes(digest)) throw new Error(`pulled digest mismatch: ${rd.trim().slice(0, 200)}`);
}

/** The image ID production runs now, printed so a failed readback can be undone by hand. */
export async function currentImage(sys, cfg) {
  return (await must(sys, 'docker', ['inspect', cfg.container, '--format', '{{.Image}}'])).trim();
}

export async function liveImageRef(sys, cfg) {
  return (
    await must(sys, 'docker', ['inspect', cfg.container, '--format', '{{.Config.Image}}'])
  ).trim();
}

/** Resolve the running image to a repository digest before changing the service. */
export async function previousImage(sys, cfg) {
  const id = await currentImage(sys, cfg);
  const live = await liveImageRef(sys, cfg);
  if (live.startsWith(`${cfg.imageRepo}@sha256:`)) return { id, ref: live };
  const raw = await must(sys, 'docker', [
    'image',
    'inspect',
    id,
    '--format',
    '{{json .RepoDigests}}',
  ]);
  const ref = JSON.parse(raw).find((v) => v.startsWith(`${cfg.imageRepo}@sha256:`));
  if (!ref) throw new Error(`previous image ${id} has no ${cfg.imageRepo} digest`);
  return { id, ref };
}

export async function composeUp(sys, cfg, pin) {
  const u = await sys.run('docker', [...composeArgs(cfg, pin), 'up', '-d', '--no-build'], {
    cwd: cfg.composeDir,
    timeout: 420_000,
  });
  if (u.code !== 0)
    throw new Error(
      `compose up failed (not retrying): ${(u.stdout + u.stderr).trim().slice(-300)}`,
    );
}

export function readOverride(sys, cfg) {
  return sys.readFile(join(cfg.composeDir, cfg.overrideFile));
}
