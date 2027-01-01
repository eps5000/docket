// Proves the model: node docs/workflow-map/v2/check.mjs
import { machines as all } from './model.mjs';

export function check(machines) {
  const bad = [];
  const sent = new Map();
  const heard = new Map();
  const add = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const [id, m] of Object.entries(machines)) {
    const names = Object.keys(m.states);
    const exits = (n) =>
      m.states[n].end ? [] : [...m.states[n].out, ...(m.always ?? []).filter((g) => g.to !== n)];
    const say = (n, text) => bad.push(`${id} / ${n}: ${text}`);
    for (const n of m.start)
      for (const f of m.states[n].holds)
        if (!m.born?.[n]?.includes(f)) say(n, `starts without "${f}"`);
    for (const n of names) {
      const s = m.states[n];
      if (s.end) continue;
      if (!exits(n).some((g) => g.to !== n)) say(n, 'no way out');
      if (s.who === 'owner' && !s.ask) say(n, 'the owner acts but there is no packet');
      if (s.who !== 'owner' && !s.limit) say(n, 'no time limit');
      const seen = new Set();
      for (const g of exits(n)) {
        if (seen.has(g.on)) say(n, `"${g.on}" leads two ways`);
        seen.add(g.on);
        if (!m.states[g.to]) {
          say(n, `goes to missing state "${g.to}"`);
          continue;
        }
        // The contract: everything the next state relies on must be true on arrival.
        const arrives = new Set([...s.holds.filter((f) => !g.clears.includes(f)), ...g.gives]);
        for (const f of m.states[g.to].holds)
          if (!arrives.has(f)) say(n, `"${g.on}" enters ${g.to} without "${f}"`);
        if (g.on.startsWith('@')) add(heard, `${id}:${g.on.slice(1)}`, n);
        // "max 3" means nothing unless a move says what happens the 4th time.
        const max = Number(/^max (\d+)/.exec(g.bound ?? '')?.[1]);
        if (
          max &&
          ['docket', 'verifier'].includes(g.by) &&
          !s.out.some((x) => x.to !== g.to && x.on.includes(`${max + 1}`))
        )
          say(n, `"${g.on}" stops after ${max} but nothing says what happens next`);
        for (const x of g.sends) add(sent, x, `${id} / ${n}`);
      }
    }
    const walk = (from, next) => {
      const seen = new Set(from);
      const todo = [...from];
      while (todo.length)
        for (const t of next(todo.pop())) if (!seen.has(t)) seen.add(t) && todo.push(t);
      return seen;
    };
    const ok = (g) => m.states[g.to];
    const reached = walk(m.start, (n) =>
      exits(n)
        .filter(ok)
        .map((g) => g.to),
    );
    const back = walk(
      names.filter((n) => m.states[n].end),
      (t) => names.filter((n) => exits(n).some((g) => g.to === t)),
    );
    for (const n of names) {
      if (!reached.has(n)) say(n, 'can never be reached');
      if (!back.has(n)) say(n, 'can never finish');
    }
    // Loops: drop every bounded or owner-chosen move; what is left must have no cycle.
    const free = (n) =>
      exits(n)
        .filter((g) => ok(g) && !g.bound && g.by !== 'owner')
        .map((g) => g.to);
    for (const n of names) if (walk(free(n), free).has(n)) say(n, 'is in a loop with no limit');
  }
  for (const [key, from] of sent)
    if (!heard.has(key)) bad.push(`${from[0]}: sends "${key}" and nothing listens`);
  for (const [key, states] of heard) {
    const [id, name] = key.split(':');
    const m = machines[id];
    if (!sent.has(key)) bad.push(`${id} / ${states[0]}: waits for "${name}" and nothing sends it`);
    const deaf = Object.keys(m.states).filter((n) => !m.states[n].end && !states.includes(n));
    if (deaf.length && !m.late?.[name])
      bad.push(`${id}: "${name}" arriving in ${deaf.join(', ')} is not handled`);
  }
  return [...new Set(bad)];
}

export function count(machines) {
  const states = Object.values(machines).flatMap((m) => Object.values(m.states));
  const moves = Object.values(machines).flatMap((m) => [
    ...Object.values(m.states).flatMap((s) => s.out),
    ...(m.always ?? []),
  ]);
  const by = (f) => moves.filter((g) => f(g.by)).length;
  return {
    machines: Object.keys(machines).length,
    states: states.length,
    moves: moves.length,
    computed: by((b) => b === 'docket'),
    owner: by((b) => b === 'owner'),
    judged: by((b) => b !== 'docket' && b !== 'owner'),
  };
}

if (process.argv[1]?.endsWith('check.mjs')) {
  const bad = check(all);
  console.log(count(all));
  console.log(bad.length ? bad.join('\n') : 'Every check passed');
  process.exitCode = bad.length ? 1 : 0;
}
