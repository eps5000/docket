import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realpathSync } from 'node:fs';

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
  let target = resolve(path);
  const missing = [];
  while (true) {
    try {
      target = realpathSync(target);
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
      const parent = resolve(target, '..');
      if (parent === target) return false;
      missing.unshift(target.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      target = parent;
    }
  }
  target = resolve(target, ...missing);
  let root;
  try {
    root = realpathSync(cwd);
  } catch {
    return false;
  }
  const remainder = relative(root, target);
  return (
    remainder === '' ||
    (remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder))
  );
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
