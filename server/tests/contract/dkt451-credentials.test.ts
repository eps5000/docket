/**
 * DKT-451: what Docket tells a runner about sign-ins, and what a runner tells Docket about its
 * GitHub tokens. No secret is in either: methods are choices, tokens are project keys only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
let s: TestServer;
let requestNo = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();

async function post(path: string, body: object, headers: Record<string, string> = {}) {
  const response = await s.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': capability,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ idempotency_key: `dkt451-${++requestNo}`, ...body }),
  });
  const reply = (await response.json()) as Record<string, unknown>;
  expect(response.status, JSON.stringify(reply)).toBe(200);
  return reply;
}
/** A heartbeat; `tokens` is the header's value, or no header at all, as from an older runner. */
const beat = (tokens?: string, machines: object[] = []) =>
  post(
    '/agent/workers/heartbeat',
    { runner_id: 'runner', machines, workers: [] },
    tokens === undefined ? {} : { 'x-docket-runner-github-tokens': tokens },
  );
const facts = () =>
  JSON.parse(
    (
      sql().prepare("SELECT facts_json FROM worker_machines WHERE id='wm_pc'").get() as {
        facts_json: string;
      }
    ).facts_json,
  ) as Record<string, unknown>;

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
  insertProject(s.runtime.db, 'RCP');
  insertProject(s.runtime.db, 'GF');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress' });
  sql().prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    )
    .run(now(), now(), now());
  insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
  sql().prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state) VALUES ('wm_pc','This PC','local','{}',4,0,'ready')",
    )
    .run();
});
afterEach(async () => s.cleanup());

describe('DKT-451 the claim answer names the sign-in method', () => {
  async function claimed(agent?: string) {
    runDispatcherPass(s.runtime.write, s.runtime.config);
    const dispatch = sql().prepare("SELECT id FROM dispatches WHERE item_id='RCP-2'").get() as {
      id: string;
    };
    // A dispatch may run another agent than the role's (a switch after a limit).
    if (agent) sql().prepare('UPDATE dispatches SET agent=? WHERE id=?').run(agent, dispatch.id);
    const claim = await post(`/agent/dispatches/${dispatch.id}/claim`, { runner_id: 'runner' });
    return claim.workspace as Record<string, unknown>;
  }

  it("for the dispatch's agent, the role's, then the fallback order, and for no other agent", async () => {
    sql()
      .prepare(
        "UPDATE worker_settings SET started_by='docket', role_agents_json=?, remote_sign_in_json=? WHERE project_key='RCP'",
      )
      .run(
        JSON.stringify({ implementer: 'Codex' }),
        JSON.stringify({
          Codex: 'copy_from_this_pc',
          Other: 'copy_from_this_pc',
          Spare: 'copy_from_this_pc',
          Claude: 'yes',
        }),
      );
    sql()
      .prepare(
        "INSERT INTO chat_settings (project_key,fallback_json,created_at,updated_at) VALUES ('RCP',?,?,?)",
      )
      .run(JSON.stringify(['Claude']), now(), now());
    await beat();
    const workspace = await claimed('Spare');
    // The dispatch's agent first, then the role's, then the fallback order; Other is in none.
    // Claude's entry isn't a method Docket knows, so its machine signs it in.
    expect(workspace.remote_sign_in).toEqual({
      Spare: 'copy_from_this_pc',
      Codex: 'copy_from_this_pc',
      Claude: 'signed_in_on_machine',
    });
    expect(Object.keys(workspace.remote_sign_in as object)).toEqual(['Spare', 'Codex', 'Claude']);
  });

  it('as "signed in on that machine" when the owner chose nothing', async () => {
    sql()
      .prepare(
        "UPDATE worker_settings SET started_by='docket', role_agents_json=? WHERE project_key='RCP'",
      )
      .run(JSON.stringify({ implementer: 'Codex' }));
    await beat();
    expect((await claimed()).remote_sign_in).toEqual({ Codex: 'signed_in_on_machine' });
  });
});

describe('DKT-451 the runner says which projects have a GitHub token', () => {
  it('keeps the project keys of the header on This PC, and never a value', async () => {
    await beat('RCP, GF');
    expect(facts().github_token_projects).toEqual(['GF', 'RCP']);
    const shown = (await (await s.request('/api/workers')).json()) as {
      machines: { id: string; facts: Record<string, unknown> }[];
    };
    expect(shown.machines.find((m) => m.id === 'wm_pc')?.facts.github_token_projects).toEqual([
      'GF',
      'RCP',
    ]);
    // An empty header says that no project has one.
    await beat('');
    expect(facts().github_token_projects).toEqual([]);
  });

  it('ignores what is not a project key, and more than 50 of them, never with a 400', async () => {
    await beat('RCP,github_pat_madeup0000000000000000,lower,;DROP,TOOLONG,GF');
    expect(facts().github_token_projects).toEqual(['GF', 'RCP']);
    const many = Array.from(
      { length: 60 },
      (_, i) =>
        `A${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`,
    );
    await beat(many.join(','));
    expect((facts().github_token_projects as string[]).length).toBe(50);
  });

  it('an older runner sends no header: what was known stays, and nothing means unknown', async () => {
    await beat();
    expect(facts()).not.toHaveProperty('github_token_projects');
    await beat('RCP');
    await beat(undefined, [{ id: 'wm_pc', state: 'ready', facts: { version: 'DKT-444' } }]);
    expect(facts()).toMatchObject({ version: 'DKT-444', github_token_projects: ['RCP'] });
  });

  it('a runner that reports This PC with the header keeps both', async () => {
    await beat('GF', [{ id: 'wm_pc', state: 'ready', facts: { load: 1 } }]);
    expect(facts()).toMatchObject({ load: 1, github_token_projects: ['GF'] });
  });
});
