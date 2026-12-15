/**
 * The 20-entry Needs you data set (DKT-659) and a timed read of
 * GET /api/needs-you?scope=all, the request the Needs you page makes. Kept
 * apart from the test so the same data and timing can be run against main
 * for a comparison. All content is synthetic.
 */
import { performance } from 'node:perf_hooks';
import type { In } from '../../src/domain/contracts.js';
import { askForm } from '../helpers.js';
import { addProject, declareNone, forceStatus, minutes, type Domain } from '../us1-helpers.js';

/**
 * Each entry is an epic with three tickets: two questions needed now (one on
 * the epic, one on a ticket being built), one that can wait for a ticket that
 * comes later, and one in discussion.
 */
export function addQuestionEntries(dom: Domain, entries: number): void {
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
  for (let n = 0; n < entries; n++) {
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
}

/** Turn several questions on or off for the next reads. */
export function setSeveral(dom: Domain, on: boolean): void {
  (dom.server.runtime.config as { severalQuestions: boolean }).severalQuestions = on;
}

/** The whole Needs you request, body included. */
export async function readNeedsYou(dom: Domain): Promise<string> {
  const res = await dom.server.request('/api/needs-you?scope=all');
  if (!res.ok) throw new Error(`GET /api/needs-you answered ${res.status}`);
  return res.text();
}

/** The middle time of `reads` requests, after one to warm the statement cache. */
export async function timeNeedsYou(dom: Domain, reads: number): Promise<number> {
  await readNeedsYou(dom);
  const ms: number[] = [];
  for (let i = 0; i < reads; i++) {
    const start = performance.now();
    await readNeedsYou(dom);
    ms.push(performance.now() - start);
  }
  return [...ms].sort((a, b) => a - b)[ms.length >> 1]!;
}
