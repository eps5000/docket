// Draws the map and the contract tables from model.mjs. Needs Graphviz (dot).
// node docs/workflow-map/v2/render.mjs
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { check, count } from './check.mjs';
import { machines } from './model.mjs';
import { today } from './today.mjs';

const bad = check(machines);
for (const [id, m] of Object.entries(machines))
  for (const n of new Set([...Object.keys(m.states), ...Object.keys(today[id] ?? {})]))
    if (!today[id]?.[n] || !m.states[n])
      bad.push(`today.mjs and model.mjs disagree on ${id} / ${n}`);
const MARK = { yes: '#2E7D32', partly: '#B26A00', no: '#B71C1C' };
const tally = (id) =>
  Object.values(today[id]).reduce((t, [k]) => ({ ...t, [k]: t[k] + 1 }), {
    yes: 0,
    partly: 0,
    no: 0,
  });
if (bad.length) throw new Error(`Fix the model first:\n${bad.join('\n')}`);

const COLORS = {
  owner: '#F8CECC',
  docket: '#D5E8D4',
  nobody: '#E6E6E6',
  verifier: '#E1D5E7',
  'QA agent': '#E1D5E7',
  producer: '#FFE6CC',
  coordinator: '#FFF2CC',
  'feature owner': '#FAD9D5',
};
const color = (who) => COLORS[who] ?? '#DAE8FC';
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const wrap = (s, n) =>
  s
    .split(' ')
    .reduce(
      (l, w) => (
        (l.at(-1) + ' ' + w).trim().length > n
          ? l.push(w)
          : (l[l.length - 1] = (l.at(-1) + ' ' + w).trim()),
        l
      ),
      [''],
    );
const word = (w) => w[0].toUpperCase() + w.slice(1);
const event = (on) => on.replace(/^@/, '');
const ROLE = (who) => (who === 'nobody' ? 'Finished' : word(who));

function layout(nodes, edges, dir = 'TB') {
  const q = (s) => JSON.stringify(s);
  const dot = [
    `digraph{rankdir=${dir};nodesep=0.45;ranksep=0.6;node[shape=box,fixedsize=true];edge[fontsize=11,fontname=Helvetica];`,
    ...nodes.map((n) => `${q(n.id)}[width=${n.w / 72},height=${n.h / 72},label=""];`),
    ...edges.map(
      (e, i) =>
        `${q(e.from)}->${q(e.to)}[id=${q('e' + i)},label=${q(wrap(e.label, 24).join('\n'))},weight=${e.back ? 1 : 3}];`,
    ),
    '}',
  ].join('\n');
  const out = JSON.parse(execFileSync('dot', ['-Tjson'], { input: dot, maxBuffer: 1e8 }));
  const [, , W, H] = out.bb.split(',').map(Number);
  const pt = (s) => s.split(',').map(Number);
  const at = new Map(out.objects.map((o) => [o.name, pt(o.pos)]));
  for (const n of nodes) [n.x, n.y] = [at.get(n.id)[0] - n.w / 2, H - at.get(n.id)[1] - n.h / 2];
  for (const o of out.edges ?? []) {
    const e = edges[Number(o.id.slice(1))];
    const p = o.pos
      .replace(/^e,\S+ /, '')
      .split(' ')
      .map(pt);
    e.points = [];
    for (let i = 0; i + 3 < p.length; i += 3)
      for (const t of [0, 0.25, 0.5, 0.75])
        e.points.push(
          [0, 1].map(
            (k) =>
              (1 - t) ** 3 * p[i][k] +
              3 * t * (1 - t) ** 2 * p[i + 1][k] +
              3 * t * t * (1 - t) * p[i + 2][k] +
              t ** 3 * p[i + 3][k],
          ),
        );
    e.points = e.points.slice(1).map(([x, y]) => [x, H - y]);
    const [lx, ly] = pt(o.lp);
    e.lp = [lx, H - ly];
  }
  return [W, H];
}

const TOP = 110;
function page(id, title, lines, nodes, edges, dir) {
  const [W, H] = layout(nodes, edges, dir);
  const cells = [];
  const box = (cid, x, y, w, h, value, style) =>
    cells.push(
      `<mxCell id="${cid}" value="${esc(value)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" as="geometry"/></mxCell>`,
    );
  const text = 'text;html=1;whiteSpace=wrap;align=left;verticalAlign=top;fontFamily=Helvetica;';
  box(`${id}-title`, 0, 0, Math.max(W, 700), 34, `<b>${esc(title)}</b>`, text + 'fontSize=22;');
  box(
    `${id}-sub`,
    0,
    36,
    Math.max(W, 700),
    64,
    lines.map(esc).join('<br>'),
    text + 'fontSize=12;fontColor=#555555;',
  );
  const ids = new Map(nodes.map((n, i) => [n.id, `${id}-n${i}`]));
  edges.forEach((e, i) => {
    const s = e.back ? 'dashed=1;strokeColor=#999999;' : 'strokeWidth=1.6;strokeColor=#444444;';
    cells.push(
      `<mxCell id="${id}-e${i}" style="html=1;rounded=1;endArrow=block;endFill=1;${s}" edge="1" parent="1" source="${ids.get(e.from)}" target="${ids.get(e.to)}"><mxGeometry relative="1" as="geometry"><Array as="points">${e.points.map(([x, y]) => `<mxPoint x="${x.toFixed(1)}" y="${(y + TOP).toFixed(1)}"/>`).join('')}</Array></mxGeometry></mxCell>`,
    );
  });
  for (const n of nodes)
    box(
      ids.get(n.id),
      n.x,
      n.y + TOP,
      n.w,
      n.h,
      n.html,
      `rounded=1;html=1;whiteSpace=wrap;arcSize=8;fontFamily=Helvetica;fontSize=11;verticalAlign=middle;spacing=4;strokeColor=#666666;fillColor=${n.fill};${n.link ? `link=data:page/id,${n.link};` : ''}`,
    );
  edges.forEach((e, i) => {
    const l = wrap(e.label, 24);
    const w = Math.max(...l.map((x) => x.length)) * 5.6 + 8;
    box(
      `${id}-l${i}`,
      e.lp[0] - w / 2,
      e.lp[1] + TOP - l.length * 7,
      w,
      l.length * 14,
      l.map(esc).join('<br>'),
      `text;html=1;align=center;verticalAlign=middle;fontFamily=Helvetica;fontSize=10;fontColor=${e.back ? '#777777' : '#222222'};labelBackgroundColor=#FFFFFF;`,
    );
  });
  return `<diagram id="${id}" name="${esc(title)}"><mxGraphModel grid="0" page="0" background="#FFFFFF"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}</root></mxGraphModel></diagram>`;
}

const pages = [];
const links = new Map();
for (const [id, m] of Object.entries(machines))
  for (const g of [...Object.values(m.states).flatMap((s) => s.out), ...(m.always ?? [])])
    for (const x of g.sends) {
      const [to, name] = x.split(':');
      const key = `${id}>${to}`;
      links.set(key, new Set([...(links.get(key) ?? []), name]));
    }
for (const [id, m] of Object.entries(machines)) {
  const asks = Object.values(m.states).filter((s) => s.ask === 'packet').length;
  if (asks && id !== 'request')
    links.set(
      `${id}>request`,
      new Set([`${asks} ${asks === 1 ? 'state asks' : 'states ask'} the owner`]),
    );
}
const total = count(machines);
pages.push(
  page(
    'overview',
    'How the pieces talk to each other',
    [
      `${total.machines} kinds of thing, ${total.states} states, ${total.moves} moves. Click a box to open its states.`,
      'An arrow is a message one sends to another. Every message has a sender and a listener, checked by code.',
      'Yes, partly and no count the states Docket has today (2027-01-01).',
    ],
    Object.entries(machines).map(([id, m]) => ({
      id,
      w: 170,
      h: 68,
      fill: '#DAE8FC',
      link: id,
      html: `<b>${esc(m.title)}</b><br>${Object.keys(m.states).length} states<br>${Object.entries(
        tally(id),
      )
        .filter(([, v]) => v)
        .map(([k, v]) => `<font color="${MARK[k]}">${v} ${k}</font>`)
        .join(' ')}`,
    })),
    [...links].map(([k, names]) => ({
      from: k.split('>')[0],
      to: k.split('>')[1],
      label: [...names].join(', '),
    })),
    'LR',
  ),
);

for (const [id, m] of Object.entries(machines)) {
  const names = Object.keys(m.states);
  const edges = names.flatMap((n) =>
    m.states[n].out
      .filter((g) => g.to !== n)
      .map((g) => ({
        from: n,
        to: g.to,
        back: names.indexOf(g.to) < names.indexOf(n),
        label: event(g.on) + (/^max/.test(g.bound ?? '') ? ` (${g.bound.split(',')[0]})` : ''),
      })),
  );
  const nodes = names.map((n) => {
    const s = m.states[n];
    const means = wrap(s.means, 36);
    const limit = s.limit
      ? wrap(`Limit: ${s.limit[0]}`, 40)
      : s.ask === 'packet'
        ? ['Packet in Needs You']
        : [];
    return {
      id: n,
      w: 210,
      h: 54 + means.length * 14 + limit.length * 14,
      fill: color(s.who),
      html: `<b>${esc(n)}</b><br><i>${esc(ROLE(s.who))}</i><br>${means.map(esc).join(' ')}${limit.length ? `<br><font color="#666666">${esc(limit.join(' '))}</font>` : ''}<br><font color="${MARK[today[id][n][0]]}"><b>Today: ${today[id][n][0]}</b></font>`,
    };
  });
  pages.push(
    page(
      id,
      m.title,
      [
        `Starts in: ${m.start.join(' or ')}. Solid arrows move forward; dashed arrows go back.`,
        m.always
          ? `From anywhere: ${m.always.map((g) => `${event(g.on)} → ${g.to}`).join('; ')}.`
          : 'The color shows who acts: red = owner, green = Docket, purple = verifier or QA, grey = finished.',
      ],
      nodes,
      edges,
    ),
  );
}
writeFileSync(
  new URL('workflow-v2.drawio', import.meta.url),
  `<mxfile host="docket">${pages.join('\n')}</mxfile>\n`,
);

const cell = (s) => s.replace(/\|/g, '\\|');
const md = [
  '# State contracts',
  '',
  'Generated from [model.mjs](model.mjs) by `render.mjs`. Change the model, not this file.',
  '',
  `${total.machines} kinds of thing, ${total.states} states and ${total.moves} moves. Docket works out ${total.computed} moves from facts alone, ${total.judged} need an agent's recorded judgment and ${total.owner} are the owner's choice. Docket's code makes every move.`,
  '',
  '**True here** is the contract: Docket refuses a move unless all of it is true on arrival. **Limit** is what happens when nothing moves.',
  '',
];
for (const m of Object.values(machines)) {
  md.push(`## ${m.title}`, '');
  if (m.always)
    md.push(
      `From any unfinished state: ${m.always.map((g) => `${event(g.on)} → **${g.to}**`).join('; ')}.`,
      '',
    );
  md.push('| State | Who acts | True here | Limit | Ways out |', '| --- | --- | --- | --- | --- |');
  for (const [n, s] of Object.entries(m.states)) {
    const limit = s.limit
      ? `${s.limit[0]}: ${s.limit[1]}`
      : s.ask === 'packet'
        ? 'Waits in Needs You; other work carries on'
        : s.ask
          ? 'Owner starts it when they like'
          : '';
    md.push(
      `| **${n}** | ${ROLE(s.who)} | ${s.holds.join(', ') || '-'} | ${cell(limit) || '-'} | ${
        s.out
          .map(
            (g) =>
              `${event(g.on)} → **${g.to === n ? 'stays' : g.to}**${g.bound ? ` (${g.bound})` : ''}`,
          )
          .map(cell)
          .join('<br>') || '-'
      } |`,
    );
  }
  md.push('');
  if (m.late)
    md.push(
      'Messages that arrive at another time:',
      '',
      ...Object.entries(m.late).map(([k, v]) => `- **${k}:** ${v}`),
      '',
    );
}
writeFileSync(new URL('contracts.md', import.meta.url), md.join('\n'));
const sum = Object.keys(machines).map((id) => [id, tally(id)]);
const all = (k) => sum.reduce((t, [, v]) => t + v[k], 0);
const cmp = [
  '# The ideal workflow compared with Docket today',
  '',
  'Generated from [today.mjs](today.mjs) by `render.mjs`. Today means main at a60b3743f on 2027-01-01, from reading the code; nothing was run.',
  '',
  `Of ${total.states} states, Docket has ${all('yes')}, has part of ${all('partly')} and lacks ${all('no')}.`,
  '',
  '| Kind of thing | Yes | Partly | No |',
  '| --- | --- | --- | --- |',
  ...sum.map(([id, t]) => `| ${machines[id].title} | ${t.yes} | ${t.partly} | ${t.no} |`),
  '',
];
for (const [id, m] of Object.entries(machines)) {
  cmp.push(
    `## ${m.title}`,
    '',
    '| State | Today | What exists | What is missing |',
    '| --- | --- | --- | --- |',
  );
  for (const n of Object.keys(m.states)) {
    const [k, now, missing] = today[id][n];
    cmp.push(`| **${n}** | ${k} | ${cell(now) || '-'} | ${cell(missing) || '-'} |`);
  }
  cmp.push('');
}
writeFileSync(new URL('comparison.md', import.meta.url), cmp.join('\n'));
console.log(total, { yes: all('yes'), partly: all('partly'), no: all('no') });
