import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';
import { decide, declare, newTicket, packetArgs } from '../us3-helpers.js';

let d: Domain;

beforeEach(() => {
  d = startDomain({
    env: { DOCKET_ENGINE_WRITES: '' },
    seed: false,
    now: new Date('2026-11-30T12:00:00.000Z'),
  });
  addProject(d, 'RCP');
});
afterEach(() => d.cleanup());

describe('DKT-122 lifecycle warnings and close gate', () => {
  it.each(['open', 'parked'] as const)(
    'shows a Planning epic and its %s child run without a separate start gate',
    (runState) => {
      const epic = newTicket(d, { type: 'Epic' });
      d.write(d.agent('codex'), (w, s) =>
        s.items.create(w, {
          project: 'RCP',
          type: 'Task',
          title: 'Unready sibling',
          status: 'planning',
          priority: 2,
          epic: epic.id,
        }),
      );
      const child = newTicket(d, { epic: epic.id });
      d.sql
        .prepare("UPDATE runs SET state = ?, last_signal_kind = 'session' WHERE id = ?")
        .run(runState, child.run_id);

      const detail = d.services.views.itemDetail(d.read(), { id: epic.id });
      expect(detail.children.find((item) => item.id === child.id)).toBeDefined();
      expect(detail).not.toHaveProperty('unstarted_active_epic');
      expect(detail.item.status).toBe('progress');
    },
  );

  it('accepts a packet but holds code open until a merged PR is recorded', () => {
    const ticket = newTicket(d);
    declare(d, ticket, ['Check the synthetic change']);
    d.write(ticket.agent, (w, s) => s.packets.submit(w, packetArgs(ticket.id)));
    d.write(ticket.agent, (w, s) =>
      s.evidence.linkArtifact(w, { id: ticket.id, kind: 'pr', label: 'PR #1', state: 'open' }),
    );
    const verdicts = (
      d.sql
        .prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'")
        .all(ticket.id) as {
        id: string;
      }[]
    ).map((h) => ({ hr_item_id: h.id, kind: 'approve' as const }));

    expect(decide(d, ticket.id, 1, verdicts).outcome).toBe('progress');
    expect(d.services.items.get(d.read(), { id: ticket.id, view: 'summary' }).item.status).toBe(
      'progress',
    );
    d.fails(
      ticket.agent,
      (w, s) => s.items.setStatus(w, { id: ticket.id, status: 'done' }),
      'conflict',
    );
    d.write(ticket.agent, (w, s) =>
      s.evidence.linkArtifact(w, { id: ticket.id, kind: 'pr', label: 'PR #1', state: 'merged' }),
    );
    d.write(ticket.agent, (w, s) => s.items.setStatus(w, { id: ticket.id, status: 'done' }));
    expect(d.services.items.get(d.read(), { id: ticket.id, view: 'summary' }).item.status).toBe(
      'done',
    );
  });

  it('holds an approved code packet for a primary synced PR until GitHub records its merge', () => {
    const ticket = newTicket(d);
    declare(d, ticket, ['Check the synthetic change']);
    d.write(ticket.agent, (w, s) => s.packets.submit(w, packetArgs(ticket.id)));
    const at = '2026-11-30T12:00:00.000Z';
    d.sql
      .prepare(
        `INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, ci, opened_at, remote_updated_at, created_at, updated_at)
         VALUES (?, 'synthetic/repo', 1, 'Synthetic PR', 'feature', 'open', 0, 'passed', ?, ?, ?, ?)`,
      )
      .run('synthetic#1', at, at, at, at);
    d.sql
      .prepare(
        `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
         VALUES (?, ?, ?, 'primary', ?, ?)`,
      )
      .run('link#1', 'synthetic#1', ticket.id, at, at);
    const hr = d.row<{ id: string }>(
      "SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'",
      ticket.id,
    );

    expect(decide(d, ticket.id, 1, [{ hr_item_id: hr.id, kind: 'approve' }]).outcome).toBe(
      'progress',
    );
    d.sql.prepare("UPDATE github_prs SET state = 'merged' WHERE id = 'synthetic#1'").run();
    d.write(ticket.agent, (w, s) => s.items.setStatus(w, { id: ticket.id, status: 'done' }));
    expect(d.services.items.get(d.read(), { id: ticket.id, view: 'summary' }).item.status).toBe(
      'done',
    );
  });
});
