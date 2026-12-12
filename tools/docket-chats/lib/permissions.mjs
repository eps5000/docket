import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';

const readKinds = new Set(['read', 'search', 'think']);
const permittedKinds = new Set([
  'read',
  'search',
  'think',
  'edit',
  'delete',
  'move',
  'execute',
  'fetch',
  'switch_mode',
]);

function inside(path, cwd) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  if (path.split(/[\\/]/).includes('..')) return false;
  const target = resolve(path);
  const root = resolve(cwd);
  const remainder = relative(root, target);
  if (remainder === '..' || remainder.startsWith(`..${sep}`) || isAbsolute(remainder)) return false;
  const volumeRoot = parse(target).root;
  let current = volumeRoot;
  let missing = false;
  for (const segment of target.slice(volumeRoot.length).split(sep).filter(Boolean)) {
    current = join(current, segment);
    if (missing) continue;
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) return false;
      const actual = realpathSync.native(current);
      const normalize = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
      if (normalize(actual) !== normalize(current)) return false;
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
      missing = true;
    }
  }
  return true;
}

export function allowsPermission(access, params, cwd) {
  const call = params?.toolCall;
  if (!call || !['full', 'read'].includes(access)) return false;
  if (!permittedKinds.has(call.kind) || !Array.isArray(call.locations) || !call.locations.length)
    return false;
  if (call.locations.some(({ path }) => !inside(path, cwd))) return false;
  if (access === 'full') return true;
  return readKinds.has(call.kind);
}

export function readOnlyMode(modes) {
  return (
    modes?.availableModes?.find(
      ({ id, name }) => /^read[-_ ]?only$/i.test(id) || /^read[-_ ]?only$/i.test(name),
    )?.id || null
  );
}
