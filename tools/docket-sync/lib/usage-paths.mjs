// Lexical identities only. Historic log directories need not exist. The
// private vectors never travel in a cursor or across the network.
import { createHash } from 'node:crypto';
const vectors = new WeakMap();
const digest = (value) =>
  createHash('sha256')
    .update(JSON.stringify(['placement-v3.3', value]))
    .digest('hex');
const item = /^([a-z][a-z0-9]*-\d+)(?:-|$)/i;
const repository = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const key = (root, parts) => root + parts.join('/');

function parse(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 4096 ||
    value.trim() !== value ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    return null;
  const drive = /^[a-z]:[\\/]/i.test(value);
  if (!drive && (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')))
    return null;
  const root = drive ? value.slice(0, 2).toLowerCase() + '/' : '/';
  const suffix = drive ? value.slice(3).replaceAll('\\', '/').toLowerCase() : value.slice(1);
  const parts = [];
  for (const part of suffix.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      if (
        drive &&
        (/[<>:"|?*]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/.test(part))
      )
        return null;
      parts.push(part);
    }
  }
  const token = Object.freeze({});
  vectors.set(token, { root, parts, text: key(root, parts), drive });
  return token;
}

export function compare(a, b) {
  return vectors.has(a) && vectors.has(b) && vectors.get(a).text === vectors.get(b).text;
}

export function isWithin(child, parent) {
  const a = vectors.get(child),
    b = vectors.get(parent);
  return !!a && !!b && a.root === b.root && b.parts.every((part, i) => a.parts[i] === part);
}

function worktrees(reply, registered, reject) {
  const rows = reply?.result?.worktrees;
  if (
    reply?.ok !== true ||
    reply.result?.truncated !== false ||
    !Array.isArray(rows) ||
    rows.length > 5000 ||
    reply.result?.hostScope?.omittedHostIds?.length
  )
    return [];
  const seeds = new Set(),
    validated = [];
  for (const row of rows) {
    const [id, embedded, extra] = typeof row?.id === 'string' ? row.id.split('::') : [];
    if (!repository.test(id) || extra !== undefined) continue;
    const token = parse(row.path);
    if (!compare(token, parse(embedded))) {
      reject();
      continue;
    }
    const v = vectors.get(token);
    if (!v.drive || row.path.length > 500) continue;
    if (registered.has(v.text)) seeds.add(id);
    validated.push({ id, token, branch: row.branch });
  }
  return validated.flatMap(({ id, token, branch }) => {
    if (!seeds.has(id) || (branch !== null && typeof branch !== 'string')) return [];
    const ticket = item.exec(vectors.get(token).parts.at(-1))?.at(1)?.toUpperCase();
    if (!ticket) return [];
    if (branch) {
      const name = branch.replace(/^refs\/heads\//, '');
      if (
        item
          .exec(name.slice(name.indexOf('/') + 1))
          ?.at(1)
          ?.toUpperCase() !== ticket
      )
        return [];
    }
    return [token];
  });
}

function registry(rows, { reply, log, provenance }) {
  const registered = new Map(),
    basis = new Set();
  let ambiguous = false;
  const reject = () => {
    ambiguous = true;
  };
  for (const row of rows) {
    // The current settings contract supplies no provenance. DKT-819 can
    // provide validated originals separately, never inferred from a row.
    const source = provenance?.(row);
    const original = source ? source.original : row;
    const token = parse(original);
    const v = vectors.get(token);
    if (!v || (source && source.platform !== (v.drive ? 'windows' : 'posix'))) {
      reject();
      basis.add('invalid');
      continue;
    }
    // Before upstream collapse, a second POSIX segment boundary could
    // instead be a literal backslash or a UNC share. The latter's root
    // alone contradicts a POSIX containment witness. Do not guess.
    const uncertain = !source && !v.drive && original.slice(1).includes('/');
    basis.add(JSON.stringify([source?.platform ?? 'unknown', uncertain, v.text]));
    if (uncertain) {
      reject();
      continue;
    }
    registered.set(v.text, token);
  }
  const extra = worktrees(reply, registered, reject);
  for (const token of extra) registered.set(vectors.get(token).text, token);
  if (ambiguous) log?.('usage_registration_ambiguous', {});
  const codes = new Map([...registered].map(([text, token]) => [digest(text), token]));
  // Restoring an opaque code may locate a previously checked session.
  // Only a successful containment check mints a renderable proof.
  const authorized = new WeakMap();
  const proofs = new Set(codes.values());
  const registeredToken = (t) => authorized.get(t) ?? t;
  const code = (t) =>
    proofs.has(registeredToken(t)) ? digest(vectors.get(registeredToken(t)).text) : null;
  const generation = digest([[...basis].sort(), [...codes.keys()].sort(), ambiguous]);
  return {
    generation,
    inventory: (reader, orca) => digest([reader, generation, orca === true]),
    ambiguous,
    worktrees: extra.map((t) => vectors.get(t).text),
    set: { has: (t) => proofs.has(registeredToken(t)), size: proofs.size },
    hashes: new Set([...codes.keys()].map((c) => c.slice(0, 16))),
    restore: (c) => codes.get(c),
    code,
    render(t) {
      const root = authorized.get(t);
      if (!root) throw Error('missing_placement');
      return vectors.get(root).text;
    },
    admit(first, second) {
      const token = parse(first === undefined ? second : first);
      if (!token || (first !== undefined && second !== undefined && !compare(token, parse(second))))
        return { invalid: true };
      const { root, parts } = vectors.get(token);
      const ancestors = [];
      for (let n = parts.length; n >= 0; n--) {
        const parent = key(root, parts.slice(0, n));
        const registration = registered.get(parent);
        if (registration && isWithin(token, registration)) {
          const proof = Object.freeze({});
          authorized.set(proof, registration);
          return { proof };
        }
        if (ancestors.length < 24) ancestors.push(digest(parent).slice(0, 16));
      }
      return { ancestors };
    },
  };
}

export function canonicalize(value, options = {}) {
  if (options.display) {
    const token = typeof value === 'string' && parse(value.trim());
    return token ? vectors.get(token).text.replace(/^([a-z]:)\/$/, '$1') : null;
  }
  return Array.isArray(value) ? registry(value, options) : parse(value);
}
