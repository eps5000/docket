import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

describe('DKT-386 document-only ticket delivery', () => {
  let h: ContractHarness;
  let epic: string;

  beforeEach(async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
    epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'GF-302-shaped release',
          status: 'planning',
          outcome_md: 'Release the documented work.',
          acceptance: ['The exploration and code work close.'],
        }),
      ).structured.item as { id: string }
    ).id;
    h.server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'progress' WHERE id = ?")
      .run(epic);
    const now = h.server.runtime.clock().toISOString();
    h.server.runtime.db.sqlite
      .prepare(
        "INSERT INTO project_workflows (id, project_key, version_no, content_md, author, created_at, updated_at) VALUES ('wf_dkt386', 'RCP', 1, '## Switches\\n- Review environment: gameflow-dev', 'owner', ?, ?)",
      )
      .run(now, now);
  });
  afterEach(() => h.close());

  async function ticket(type: 'Exploration' | 'Implementation', shared?: 'none') {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic,
          type,
          title: `${type} findings without code`,
          status: 'planning',
          outcome_md: 'Publish findings for the follow-up ticket.',
          acceptance: ['Findings and checks are evidenced.'],
          ...(shared ? { shared } : {}),
        }),
      ).structured.item as { id: string }
    ).id;
    for (const name of ['findings.md', 'harness-source.md'])
      expectOk(
        await h.call('put_document', {
          item_id: id,
          name,
          kind: 'planning',
          content_text: `# ${name}\nEvidence and recommendation for the follow-up.`,
        }),
      );
    const db = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    db.prepare(
      "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, added_by, created_at, updated_at) VALUES (?, ?, 0, 'Findings and checks are evidenced', 'pass', 'findings.md and harness-source.md v1 reviewed', 'agent', ?, ?)",
    ).run(`chk_${id}`, id, now, now);
    return id;
  }

  function facts(id: string) {
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    return {
      single: computeFacts(db, id, now),
      page: pageTicketFacts(db, [id]).get(id)!.facts,
    };
  }

  it('closes a GF-377-shaped Exploration with planning documents, evidenced checks and no PR', async () => {
    const id = await ticket('Exploration');
    expectOk(
      await h.call('link_items', {
        from: id,
        to: 'RCP-17',
        type: 'relates',
        reason: 'The findings inform the follow-up ticket.',
      }),
    );
    const { single, page } = facts(id);
    expect(single.reached_review_env).toBe(true);
    expect(page.reached_review_env).toBe(true);
    expectOk(
      await h.call('set_status', {
        id,
        status: 'done',
        reason: 'findings.md recommends the follow-up; harness-source.md records the test host.',
      }),
    );
    expect(
      h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(id),
    ).toEqual({
      status: 'done',
    });
  });

  it('keeps an Implementation with shared none and no code evidence behind the merged-PR gate', async () => {
    const id = await ticket('Implementation', 'none');
    expect(facts(id).single.reached_review_env).toBe(false);
    expect(facts(id).page.reached_review_env).toBe(false);
    expectToolError(await h.call('set_status', { id, status: 'done' }), 'engine_owned');
  });

  it('keeps an Exploration with a reported commit or linked PR behind the code gate', async () => {
    const code = await ticket('Exploration');
    const now = h.server.runtime.clock().toISOString();
    h.server.runtime.db.sqlite
      .prepare(
        "INSERT INTO commits (id, item_id, sha, pushed, reported_by, reported_at, created_at, updated_at) VALUES (?, ?, ?, 1, 'agent', ?, ?, ?)",
      )
      .run(`cmt_${code}`, code, 'a'.repeat(40), now, now, now);
    expect(facts(code).single.reached_review_env).toBe(false);
    expect(facts(code).page.reached_review_env).toBe(false);
    expectToolError(await h.call('set_status', { id: code, status: 'done' }), 'engine_owned');

    const linked = await ticket('Exploration');
    h.server.runtime.db.sqlite
      .prepare(
        "INSERT INTO artifacts (id, item_id, kind, label, state, provenance, created_at, updated_at) VALUES (?, ?, 'pr', 'PR #1', 'open', 'agent', ?, ?)",
      )
      .run(`pr_${linked}`, linked, now, now);
    expect(facts(linked).single.reached_review_env).toBe(false);
    expect(facts(linked).page.reached_review_env).toBe(false);
    expectToolError(await h.call('set_status', { id: linked, status: 'done' }), 'engine_owned');
  });
});
