/**
 * Needs you with 20 entries (DKT-659; FR-031). DKT-659 is judged by its own
 * cost: what it adds to the read with several questions on, the entries
 * (`questionEntries` for every project), is at most 10% of that read, and each
 * row stays within NEEDS_YOU_ROW_TEXT_LIMIT. It also prints the read with the
 * switch off ("today", one question per item as before): the rest of the
 * switch-on cost belongs to the earlier tickets' workflow states and is DKT-756.
 * Run on demand: `pnpm --filter @docket/server perf -t "20 entries"`. All
 * content is synthetic.
 */
import { performance } from 'node:perf_hooks';
import { afterEach, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import type { In } from '../../src/domain/contracts.js';
import { NEEDS_YOU_ROW_TEXT_LIMIT } from '../../src/domain/needs-you-routing.js';
import { questionEntries } from '../../src/domain/questions/entries.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import {
  addProject,
  declareNone,
  forceStatus,
  minutes,
  startDomain,
  type Domain,
} from '../us1-helpers.js';

let d: Domain | undefined;
afterEach(() => d?.cleanup());

const ENTRIES = 20;
const READS = 41;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

it('reads Needs you with 20 entries: its entries cost at most 10% of the read, each row within its limit', () => {
  d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const dom = d;
  addProject(dom, 'TST');
  const producer = dom.agent('codex', { label: 'fixture-producer' });
  const create = (title: string, type: 'Epic' | 'Task', epic?: string) => {
    const id = dom.write(producer, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type,
        title,
        priority: 2,
        status: 'planning',
        ...(epic ? { epic } : {}),
        acceptance: ['The fixture is complete'],
      }),
    ).id;
    declareNone(dom, id);
    forceStatus(dom, id, 'ready');
    return id;
  };
  const claim = (client: string, id: string) => {
    const actor = dom.agent(client, { label: `fixture-${id}` });
    const { run_id } = dom.write(actor, (w, s) => s.runs.claim(w, { id } as In<'claim_lead'>));
    return { ...actor, run_id };
  };
  const ask = (by: ReturnType<typeof claim>, id: string, text: string, reach: string) => {
    dom.clock.advance(minutes(1));
    return (
      dom.write(by, (w, s) =>
        s.messages.askOwner(w, { id, ...askForm(text), reach, run_id: by.run_id } as never),
      ) as { question_id: string }
    ).question_id;
  };

  const now = () => dom.clock.now().toISOString();
  for (let n = 0; n < ENTRIES; n++) {
    const epic = create(`Epic ${n}`, 'Epic');
    const built = create(`Ticket ${n} being built`, 'Task', epic);
    const before = create(`Ticket ${n} that comes first`, 'Task', epic);
    const later = create(`Ticket ${n} that comes later`, 'Task', epic);
    // `later` waits for `before`, which hasn't started, so a question for it can wait.
    dom.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
         VALUES (?,?,?,'blocks','fixture',?,?)`,
      )
      .run(`lnk_659_${n}`, before, later, now(), now());
    const lead = claim('codex', epic);
    const worker = claim('claude', built);
    ask(lead, epic, `Which owner rule applies to epic ${n}?`, 'epic');
    ask(worker, built, `Where does ticket ${n} keep its state?`, 'ticket');
    const waits = ask(lead, epic, `Which paper sizes must epic ${n} print?`, 'epic');
    const talk = ask(worker, built, `Should ticket ${n} keep the week after a sign-out?`, 'ticket');
    dom.sql.prepare('UPDATE questions SET waits_for = ? WHERE id = ?').run(later, waits);
    dom.sql
      .prepare('UPDATE questions SET discussion_at = ?, discussion_text = ? WHERE id = ?')
      .run(now(), 'Sign-outs first.', talk);
  }

  const config = dom.server.runtime.config as { severalQuestions: boolean };
  const read = () =>
    dom.services.views.needsYou(dom.read(OWNER_ACTOR), {
      scope: 'all',
    } as never) as NeedsYouResponse;
  const time = (several: boolean) => {
    config.severalQuestions = several;
    read(); // Warm the statement cache.
    const ms: number[] = [];
    let view = read();
    for (let i = 0; i < READS; i++) {
      const start = performance.now();
      view = read();
      ms.push(performance.now() - start);
    }
    return { ms: median(ms), bytes: Buffer.byteLength(JSON.stringify(view)), view };
  };
  // Alternate, so neither side has the machine to itself.
  const today = [time(false), time(false)];
  const entries = [time(true), time(true)];
  const off = Math.min(...today.map((t) => t.ms));
  const on = Math.min(...entries.map((t) => t.ms));
  const view = entries[0]!.view;
  // What DKT-659 adds to the read: the entries of every project, read once.
  config.severalQuestions = true;
  const deps = { config: dom.server.runtime.config };
  questionEntries(dom.read(OWNER_ACTOR), deps, null);
  const own: number[] = [];
  for (let i = 0; i < READS; i++) {
    const start = performance.now();
    questionEntries(dom.read(OWNER_ACTOR), deps, null);
    own.push(performance.now() - start);
  }
  const entriesMs = median(own);
  console.log(
    `DKT-659 Needs you, ${ENTRIES} entries: today ${off.toFixed(2)} ms ${today[0]!.bytes} B; ` +
      `switch on ${on.toFixed(2)} ms ${entries[0]!.bytes} B; ratio ${(on / off).toFixed(3)}; ` +
      `entries ${entriesMs.toFixed(2)} ms (${((100 * entriesMs) / on).toFixed(1)}% of the read)`,
  );

  // 20 entries of two needed questions each; what waits and what is discussed apart.
  expect(view.question_groups).toHaveLength(ENTRIES);
  for (const group of view.question_groups ?? []) {
    expect(group.needed).toHaveLength(2);
    expect(group.waiting).toHaveLength(1);
    expect(group.discussion).toHaveLength(1);
  }
  const counted = (view.owner_actions ?? []).filter((a) => a.id.startsWith('questions:'));
  expect(counted).toHaveLength(ENTRIES);
  expect(counted.every((a) => a.count === 2)).toBe(true);
  for (const action of view.owner_actions ?? [])
    expect(action.action_text.length + action.reason.length).toBeLessThanOrEqual(
      NEEDS_YOU_ROW_TEXT_LIMIT,
    );
  expect(entriesMs).toBeLessThanOrEqual(on * 0.1);
  // The response is no larger than today's.
  expect(entries[0]!.bytes).toBeLessThanOrEqual(today[0]!.bytes);
});
