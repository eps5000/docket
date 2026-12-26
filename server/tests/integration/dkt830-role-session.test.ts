import { expect, it } from 'vitest';
import { startDomain } from '../us1-helpers.js';
import { scheduleBugs } from '../../src/domain/notices/bugs.js';
import { runNotices } from '../../src/domain/notices/service.js';
import { rule } from '../../src/domain/notices/rule.js';
import { sessionRequest, ingestSession } from '../../src/domain/usage-ingest/session.js';
import { rebuildChatSession, rebuildQuarter, slotWriter } from '../../src/domain/usage-slots.js';

it.each(['producer', 'reviewer', 'orchestrator', 'coordinator', 'outside'])(
  'checks only placed standouts without tickets: %s',
  async (role) => {
    const d = startDomain();
    try {
      const r = d.read();
      const iso = (i: number) => new Date(d.clock.now().getTime() - i * rule.quarter).toISOString();
      const now = iso(0),
        at = iso(2);
      const setting = (key: string, value: unknown) =>
        d.sql
          .prepare(
            'INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)',
          )
          .run(key, JSON.stringify(value), now, now);
      setting('usage_source', {
        enabled: true,
        coordinator_folders: [{ project: 'RCP', path: '/work/control' }],
      });
      setting('usage_helper_seen_at', now);
      setting('usage_helper_pass', {
        state: 'complete',
        at: now,
        coverage_start_at: iso(224),
        backlog_files: 0,
        provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
      });
      const base = d.sql.prepare(
        "INSERT INTO usage_slots(id,project_key,item_id,link,role,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP','RCP-17','ticket','coordinator',?,?,'codex',10,100,?,?)",
      );
      for (let i = 224; i > 0; i--) base.run('base' + i, 'base' + i, iso(i), now, now);
      if (role === 'coordinator' || role === 'outside') {
        d.sql
          .prepare(
            "INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,received_at,fresh_input) VALUES ('turn','RCP',?,'codex','sun',?,?,?,1000000)",
          )
          .run(
            role === 'outside' ? 'unlinked' : 'overhead',
            at,
            role === 'outside' ? '/work/unknown' : '/work/control',
            now,
          );
        rebuildQuarter(r.db, at, slotWriter(r.db, now), new Set(['sun']));
      } else {
        d.sql
          .prepare(
            "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('chat','RCP','advisor','advisor',?,?)",
          )
          .run(at, at);
        d.sql
          .prepare(
            "INSERT INTO chat_turns(id,chat_id,state,agent,agent_session_id,mcp_session_id,trigger_json,usage_json,cost_usd,ended_at) VALUES ('turn','chat','done','codex','sun','alias',?,?,0.01,?)",
          )
          .run(
            JSON.stringify([{ chat_role: role }]),
            JSON.stringify({ input_tokens: 1000000, output_tokens: 7 }),
            at,
          );
        rebuildChatSession(r.db, now, 'turn');
      }
      expect(d.rows("SELECT item_id,role FROM usage_slots WHERE session_id='sun'")).toEqual([
        { item_id: null, role },
      ]);
      runNotices(r);
      const reason = () => d.rows('SELECT reason_code FROM notices');
      expect(reason()).toEqual([{ reason_code: 'not_clear' }]);
      const filed = async () => {
        scheduleBugs(r, d.services);
        await new Promise<void>((resolve) => setImmediate(resolve));
        return d.rows('SELECT bug_item_id FROM notices');
      };
      if (role === 'outside') {
        expect(sessionRequest(r.db)).toBeNull();
        expect(d.rows('SELECT id FROM notice_sessions')).toEqual([]);
        expect(await filed()).toEqual([{ bug_item_id: null }]);
        return;
      }
      const request = { client: 'codex' as const, session_id: 'sun' };
      expect(sessionRequest(r.db)).toEqual(request);
      expect(d.services.usage.syncConfig(r).settings.session_check).toEqual(request);
      if (role === 'producer') {
        // A fallback MCP alias must never become a log identity.
        d.sql.exec("UPDATE chat_turns SET agent_session_id=NULL,mcp_session_id='sun'");
        expect(sessionRequest(r.db)).toBeNull();
        d.sql.exec("UPDATE chat_turns SET agent_session_id='sun',mcp_session_id='alias'");
      }
      // BUILD_SPEC §5.34.1 held-out peak, 13 December 07:30 UTC.
      const check = {
        ...request,
        checked_at: now,
        steps: 90,
        largest_context_tokens: role === 'coordinator' ? 964912 : 100,
        most_repeated_call_count: 42,
        largest_output_bytes: 123,
        errors: 1,
        helpers_started: 2,
        tools: [],
      };
      d.sql.exec("UPDATE usage_slots SET role='outside' WHERE session_id='sun'");
      expect(sessionRequest(r.db)).toBeNull();
      ingestSession(r.db, check);
      d.sql.prepare("UPDATE usage_slots SET role=? WHERE session_id='sun'").run(role);
      expect(sessionRequest(r.db)).toEqual(request);
      ingestSession(r.db, check);
      runNotices(r);
      expect(sessionRequest(r.db)).toBeNull();
      expect(reason()).toEqual([
        { reason_code: role === 'coordinator' ? 'very_long_conversation' : 'same_call_repeated' },
      ]);
      expect(await filed()).toEqual([{ bug_item_id: expect.any(String) }]);
    } finally {
      await d.cleanup();
    }
  },
);
