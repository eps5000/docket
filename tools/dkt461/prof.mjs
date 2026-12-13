/** Prints the hottest server functions (self and inclusive ms) of a .cpuprofile directory, and the longest busy stretches with their stacks. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[2];
const skipMs = Number(process.argv[3] ?? 0);
for (const f of readdirSync(dir).filter((x) => x.endsWith('.cpuprofile'))) {
  const p = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  for (const n of p.nodes) for (const c of n.children ?? []) byId.get(c).parent = n.id;
  const name = (n) =>
    `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-3).join('/')}:${n.callFrame.lineNumber + 1}`;
  const self = new Map();
  const incl = new Map();
  const stack = (id) => {
    const s = [];
    for (let n = byId.get(id); n; n = byId.get(n.parent)) s.push(name(n));
    return s;
  };
  let t = p.startTime;
  let busy = null;
  const stretches = [];
  p.samples.forEach((id, i) => {
    const d = p.timeDeltas[i] / 1000;
    t += p.timeDeltas[i];
    const at = (t - p.startTime) / 1000;
    if (at < skipMs) return;
    const n = byId.get(id);
    const fn = n.callFrame.functionName;
    const idle = fn === '(idle)' || fn === '(program)';
    if (idle) {
      if (busy && d > 1) {
        stretches.push(busy);
        busy = null;
      }
      return;
    }
    self.set(name(n), (self.get(name(n)) ?? 0) + d);
    const st = [...new Set(stack(id))];
    for (const s of st) incl.set(s, (incl.get(s) ?? 0) + d);
    busy ??= { at, ms: 0, fns: new Map() };
    busy.ms += d;
    for (const s of st) busy.fns.set(s, (busy.fns.get(s) ?? 0) + d);
  });
  if (busy) stretches.push(busy);
  const app = (k) => !/node_modules|^\(|node:|:0$/.test(k) && /dist\//.test(k);
  const show = (m, k, filter = () => true) =>
    [...m]
      .filter(([x]) => filter(x))
      .sort((a, b) => b[1] - a[1])
      .slice(0, k)
      .map(([x, v]) => `  ${v.toFixed(0).padStart(7)} ${x}`)
      .join('\n');
  console.log(`== self ${f}\n${show(self, 20)}\n== inclusive (app)\n${show(incl, 45, app)}`);
  console.log('== longest stretches');
  for (const s of stretches.sort((a, b) => b.ms - a.ms).slice(0, 5))
    console.log(`at ${(s.at / 1000).toFixed(1)}s ${s.ms.toFixed(0)}ms\n${show(s.fns, 14, app)}`);
}
