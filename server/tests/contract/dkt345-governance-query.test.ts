import { type NeedsYouResponse } from '@docket/shared';
import { afterEach, expect, it } from 'vitest';
import { decisionById } from '../../src/domain/decisions.js';
import {
  GOVERNANCE_PROPOSALS_PAGE_LIMIT,
  GOVERNANCE_PROPOSALS_PAGE_SQL,
} from '../../src/domain/needs-you-routing.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('excludes acknowledged, confirmed, relayed, grouped and retired project rule records', async () => {
  h = await startHarness();
  const sql = h.server.runtime.db.sqlite;
  const publish = async (title: string, decision: string) =>
    (
      expectOk(
        await h!.call('publish_decision', {
          project: 'RCP',
          scope: { kind: 'project' },
          title,
          decision,
          rationale: 'Governance routing regression.',
        }),
      ).structured.decision as { id: string }
    ).id;
  const rule = (name: string) => `Rule change: ${name}\nEffect: ${name} takes effect`;

  const active = await publish('Current rule', rule('current'));
  const acknowledged = await publish('Acknowledged rule', rule('acknowledged'));
  const confirmed = await publish('Confirmed rule', rule('confirmed'));
  const relayed = await publish('Relayed rule', rule('relayed'));
  const grouped = await publish('Grouped rule', rule('grouped'));
  const retired = await publish('Retired rule', rule('retired'));
  const ordinary = await publish('Ordinary record', 'Use the existing process.');

  sql
    .prepare('UPDATE decision_records SET acknowledged_at = ? WHERE id = ?')
    .run('2026-11-06T11:01:00Z', acknowledged);
  sql
    .prepare('UPDATE decision_records SET confirmed_at = ? WHERE id = ?')
    .run('2026-11-06T11:01:00Z', confirmed);
  sql
    .prepare("UPDATE decision_records SET provenance = 'relayed', relayed_from = ? WHERE id = ?")
    .run('owner', relayed);
  sql.prepare('UPDATE decision_records SET review_grouped = 1 WHERE id = ?').run(grouped);

  const ticket = expectOk(
    await h.call('create_item', { project: 'RCP', type: 'Bug', title: 'Build retired rule' }),
  ).structured.item as { id: string };
  sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket.id);
  sql
    .prepare(
      "UPDATE decision_records SET building_ticket_id = ?, build_kind = 'agent_file' WHERE id = ?",
    )
    .run(ticket.id, retired);
  sql
    .prepare(
      `INSERT INTO runs (id,item_id,client,state,is_lead,last_signal_at,last_signal_kind,created_at,updated_at)
     VALUES ('run_dkt345', ?, 'claude', 'finished', 1, '2026-11-06', 'report', '2026-11-06', '2026-11-06')`,
    )
    .run(ticket.id);
  sql
    .prepare(
      `INSERT INTO agent_file_proposals
     (id,project_key,file_key,content,reason,based_on_version_id,run_id,proposed_by,state,decided_at,created_at,updated_at)
     VALUES ('afp_dkt345','RCP','skill:docket-worker','x','x',NULL,'run_dkt345','claude','approved','2026-11-06','2026-11-06','2026-11-06')`,
    )
    .run();
  expect(decisionById(h.server.runtime.db, retired)?.status).toBe('retired');

  sql.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 128)
    INSERT INTO decision_records
    (id,project_key,scope_kind,title,decision_md,authority,author,created_at,updated_at)
    SELECT 'dec_dkt345_fill_' || x,'RCP','project','Unrelated record ' || x,
      'Follow the existing practice.','agent','claude','2026-11-06','2026-11-06' FROM n`);
  const afterPage = await publish('Later rule', rule('later'));

  const plan = sql
    .prepare(`EXPLAIN QUERY PLAN ${GOVERNANCE_PROPOSALS_PAGE_SQL}`)
    .all('RCP', 0, GOVERNANCE_PROPOSALS_PAGE_LIMIT) as { detail: string }[];
  expect(GOVERNANCE_PROPOSALS_PAGE_SQL).toContain('LIMIT ?');
  expect(plan.some((step) => step.detail.includes('USING INDEX decision_records_scope'))).toBe(
    true,
  );
  expect(plan.some((step) => step.detail.includes('SCAN d'))).toBe(false);

  const needs = (await (
    await h.server.request('/api/needs-you?scope=RCP')
  ).json()) as NeedsYouResponse;
  const routed = (needs.owner_actions ?? [])
    .filter((row) => row.kind === 'governance')
    .flatMap((row) => row.sources);
  expect(routed).toContain(active);
  expect(routed).toContain(afterPage);
  expect(routed).not.toContain(acknowledged);
  expect(routed).not.toContain(confirmed);
  expect(routed).not.toContain(relayed);
  expect(routed).not.toContain(grouped);
  expect(routed).not.toContain(retired);
  expect(routed).not.toContain(ordinary);
});
