/** Turn execution state shared by the host adapter and owner chat routes. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ToolError,
  chatHostClaimResponse,
  safeAcpCommand,
  type ChatHostClaimResume,
} from '@docket/shared';
import type { ReadContext } from './contracts.js';
import {
  registerChatSession,
  unregisterChatSession,
  type InverseOp,
  type WriteContext,
} from './write.js';
import { newId } from './ids.js';
import { sanitizeAgentText, workingChatAgents, type ChatRow, type ChatTurn } from './chats.js';
import { epicChatPhase, syncEpicChatRole } from './chat-leads.js';
import { projectGit } from './project-git.js';
import type { ChatMention } from './chat-mentions.js';

const LEASE_MS = 10 * 60_000;
const MAX_OUTPUT_BYTES = 32 * 1024;
type TurnRow = ChatTurn & {
  output_sequence: number;
  output_hash: string | null;
  lease_token_hash: string | null;
  output_last_at: string | null;
  retry_count: number;
  retry_of: string | null;
  outcome: string | null;
  reset_at: string | null;
};
type SettingsInput = {
  agent: string | null;
  model: string | null;
  fallback: string[];
  custom_agents?: { name: string; command: string; args: string[] }[];
  on_usage_limit?: 'next' | 'wait';
  access: 'full' | 'read_docket';
  wakes_per_hour: number;
};
type RunnerAgent = {
  name: string;
  state: string;
  reason?: string;
  starts?: boolean;
  signed_in?: boolean | null;
  last_seen_at?: string;
  version?: string | null;
  start?: string | null;
  sign_in?: string | null;
  project_key?: string;
};

function turn(w: WriteContext, id: string): TurnRow {
  const row = w.db.sqlite.prepare('SELECT * FROM chat_turns WHERE id = ?').get(id) as
    TurnRow | undefined;
  if (!row) throw new ToolError('not_found', 'No chat turn has that ID.');
  return row;
}
function chat(w: WriteContext, id: string): ChatRow {
  const row = w.db.sqlite.prepare('SELECT * FROM chats WHERE id = ?').get(id) as
    ChatRow | undefined;
  if (!row) throw new ToolError('not_found', 'No stored chat has that ID.');
  return row;
}
function ensureChat(w: WriteContext, id: string): ChatRow {
  const stored = w.db.sqlite.prepare('SELECT * FROM chats WHERE id = ?').get(id) as
    ChatRow | undefined;
  if (stored) return stored;
  const advisor = /^ch_a_([A-Z]{2,5})$/.exec(id);
  const epic = /^ch_e_([A-Z]{2,5}-[1-9][0-9]*)$/.exec(id);
  if (!advisor && !epic) throw new ToolError('not_found', 'No chat has that ID.');
  let projectKey: string;
  let itemId: string | null = null;
  let role = 'advisor';
  if (advisor) {
    projectKey = advisor[1]!;
    settingsRow({ db: w.db, actor: w.actor, now: w.now }, projectKey);
  } else {
    const item = w.db.sqlite
      .prepare("SELECT id, project_key, status FROM items WHERE id = ? AND type = 'Epic'")
      .get(epic![1]) as { id: string; project_key: string; status: string } | undefined;
    if (!item) throw new ToolError('not_found', 'No epic has that chat.');
    projectKey = item.project_key;
    settingsRow({ db: w.db, actor: w.actor, now: w.now }, projectKey);
    itemId = item.id;
    role = epicChatPhase(w.db, item.id).role;
  }
  w.insert('chats', {
    id,
    project_key: projectKey,
    scope: advisor ? 'advisor' : 'epic',
    item_id: itemId,
    role,
    agent: null,
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'queued',
    totals_json: '{}',
    version: 1,
  });
  return chat(w, id);
}
function event(
  w: WriteContext,
  row: ChatRow,
  before: TurnRow | null,
  after: TurnRow,
  summary: string,
  message?: { old: { id: string; turn_id: string } | null; new: { id: string; turn_id: string } },
  inverse?: InverseOp[],
): void {
  const changed = w.require('chats', row.id) as unknown as ChatRow;
  w.event({
    type: 'chat.updated',
    summary,
    project_key: row.project_key,
    objects: [{ kind: 'chat', id: row.id }],
    data: {
      chat: {
        old: { id: row.id, status: row.status, version: row.version },
        new: { id: changed.id, status: changed.status, version: changed.version },
      },
      message: message ?? { old: null, new: null },
      turn: {
        old: before && { id: before.id, state: before.state, version: before.version },
        new: { id: after.id, state: after.state, version: after.version },
      },
    },
    ...(inverse ? { inverse } : {}),
  });
}
function currentStatus(w: WriteContext, id: string): string {
  const active = w.db.sqlite
    .prepare(
      "SELECT state FROM chat_turns WHERE chat_id = ? AND state IN ('running','queued','waiting') ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END LIMIT 1",
    )
    .get(id) as { state: string } | undefined;
  return active?.state ?? 'idle';
}
function running(w: WriteContext, row: TurnRow, leaseToken: string): TurnRow {
  if (row.state !== 'running' || !row.lease_until || row.lease_until <= w.now)
    throw new ToolError('conflict', 'This turn has no current lease; claim a queued turn.');
  const expected = row.lease_token_hash;
  const supplied = createHash('sha256').update(leaseToken).digest();
  if (!expected || !timingSafeEqual(Buffer.from(expected, 'hex'), supplied))
    throw new ToolError('forbidden', 'This runner does not hold the turn lease.');
  return row;
}
function lease(now: string): string {
  return new Date(Date.parse(now) + LEASE_MS).toISOString();
}
function agentMessage(w: WriteContext, row: TurnRow) {
  return w.db.sqlite
    .prepare(
      "SELECT id, body, kind FROM chat_messages WHERE turn_id = ? AND author = 'agent' ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .get(row.id) as { id: string; body: string; kind: string } | undefined;
}
function settingsRow(r: ReadContext, key: string) {
  const project = r.db.sqlite
    .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(key);
  if (!project) throw new ToolError('not_found', 'No project has that key.');
  const row = r.db.sqlite.prepare('SELECT * FROM chat_settings WHERE project_key = ?').get(key) as
    | {
        agent: string | null;
        model: string | null;
        fallback_json: string;
        custom_agents_json: string;
        on_usage_limit: 'next' | 'wait';
        access: 'full' | 'read_docket';
        wakes_per_hour: number;
        version: number;
      }
    | undefined;
  const arrayOrEmpty = (value: string | undefined): unknown[] => {
    try {
      const parsed: unknown = JSON.parse(value ?? '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const fallback = arrayOrEmpty(row?.fallback_json);
  const customAgents = arrayOrEmpty(row?.custom_agents_json);
  return {
    agent: row?.agent ?? null,
    model: row?.model ?? null,
    fallback: fallback.every((agent) => typeof agent === 'string') ? (fallback as string[]) : [],
    custom_agents: customAgents.filter((agent) => agent && typeof agent === 'object') as {
      name: string;
      command: string;
      args: string[];
    }[],
    on_usage_limit: row?.on_usage_limit ?? 'next',
    access: row?.access ?? 'full',
    wakes_per_hour: row?.wakes_per_hour ?? 6,
    version: row?.version ?? 0,
  };
}
export function queueTurn(
  w: WriteContext,
  chatId: string,
  trigger: unknown,
  options: { agent?: string | null; model?: string | null; undoable?: boolean } = {},
): TurnRow {
  const existed = !!w.db.sqlite.prepare('SELECT 1 FROM chats WHERE id = ?').get(chatId);
  // An owner planning request must remain undoable. If its existing chat's
  // role changed, the claim will add the role line when the turn actually runs.
  const raw = ensureChat(w, chatId);
  const row = options.undoable ? raw : syncEpicChatRole(w, raw);
  const inverse: InverseOp[] = existed ? [] : [{ op: 'delete', table: 'chats', id: chatId }];
  const queued = w.db.sqlite
    .prepare("SELECT * FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
    .get(chatId) as TurnRow | undefined;
  if (queued) {
    const triggers = JSON.parse(queued.trigger_json) as unknown[];
    const first = triggers[0];
    const turnRole =
      first &&
      typeof first === 'object' &&
      'chat_role' in first &&
      typeof first.chat_role === 'string'
        ? first.chat_role
        : row.item_id
          ? epicChatPhase(w.db, row.item_id).role
          : row.role;
    triggers.push({ ...(trigger as object), chat_role: turnRole });
    inverse.push(w.update('chat_turns', queued.id, { trigger_json: JSON.stringify(triggers) }));
    inverse.push(w.update('chats', chatId, { status: row.status }));
    const after = turn(w, queued.id);
    event(
      w,
      row,
      queued,
      after,
      'Chat turn trigger joined',
      undefined,
      options.undoable ? inverse : undefined,
    );
    return after;
  }
  const settings = settingsRow({ db: w.db, actor: w.actor, now: w.now }, row.project_key);
  const turnRole = row.item_id ? epicChatPhase(w.db, row.item_id).role : row.role;
  const value = {
    id: newId('ct'),
    chat_id: chatId,
    trigger_json: JSON.stringify([{ ...(trigger as object), chat_role: turnRole }]),
    agent: options.agent ?? row.agent ?? settings.agent,
    model: options.model ?? row.model ?? settings.model,
    state: 'queued',
    wait_reason: null,
    lease_until: null,
    mcp_session_id: null,
    usage_json: null,
    cost_usd: null,
    started_at: null,
    ended_at: null,
    output_sequence: 0,
    output_hash: null,
    output_last_at: null,
    retry_count: 0,
    retry_of: null,
    outcome: null,
    reset_at: null,
    version: 1,
  };
  inverse.push(w.insert('chat_turns', value));
  if (existed) inverse.push(w.update('chats', chatId, { status: 'queued' }));
  const after = turn(w, value.id);
  event(w, row, null, after, 'Chat turn queued', undefined, options.undoable ? inverse : undefined);
  return after;
}

export const chatTurnsService = {
  settings(r: ReadContext, key: string) {
    return { settings: settingsRow(r, key), runner: workingChatAgents(r, key).runner };
  },
  weeklyCost(r: ReadContext, key: string) {
    settingsRow(r, key);
    const weeks = r.db.sqlite
      .prepare(
        `
      SELECT date(t.ended_at, 'weekday 0', '-6 days') AS week_start,
        SUM(CASE WHEN c.scope = 'advisor' THEN t.cost_usd END) AS advisor_usd,
        SUM(CASE WHEN c.scope = 'epic' THEN t.cost_usd END) AS epic_usd,
        COUNT(*) AS turns, SUM(t.cost_usd) AS estimated_usd
      FROM chat_turns t JOIN chats c ON c.id = t.chat_id
      WHERE c.project_key = ? AND t.ended_at IS NOT NULL
      GROUP BY week_start ORDER BY week_start DESC LIMIT 12
    `,
      )
      .all(key) as {
      week_start: string;
      advisor_usd: number | null;
      epic_usd: number | null;
      turns: number;
      estimated_usd: number | null;
    }[];
    return { weeks };
  },
  saveSettings(w: WriteContext, key: string, input: SettingsInput, expectedVersion: number) {
    if (w.actor.kind !== 'owner')
      throw new ToolError('forbidden', 'Only the owner can change chat settings.');
    const before = settingsRow({ db: w.db, actor: w.actor, now: w.now }, key);
    if (before.version !== expectedVersion)
      throw new ToolError('conflict', 'Chat settings changed since you read them.');
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    const runner = workingChatAgents(r, key).runner;
    const customAgents = input.custom_agents ?? before.custom_agents;
    const presetNames = new Set([
      'claude',
      'codex',
      ...(runner?.agents.filter((a) => !a.project_key).map((a) => a.name.toLowerCase()) ?? []),
    ]);
    if (
      new Set(customAgents.map((a) => a.name.toLowerCase())).size !== customAgents.length ||
      customAgents.some((a) => presetNames.has(a.name.toLowerCase())) ||
      customAgents.some(
        (a) => !safeAcpCommand(a.command) || a.args.some((arg) => !safeAcpCommand(arg)),
      )
    )
      throw new ToolError(
        'validation',
        'Custom ACP agents must have distinct names and commands without shells or credentials.',
      );
    const working = workingChatAgents(r, key, customAgents).working;
    if (
      (input.agent && !working.has(input.agent)) ||
      input.fallback.some((name) => !working.has(name))
    )
      throw new ToolError('validation', 'Choose agents reported as working by the host runner.');
    if (
      new Set(input.fallback).size !== input.fallback.length ||
      (input.agent && input.fallback.includes(input.agent))
    )
      throw new ToolError('validation', 'List distinct fallback agents after the primary agent.');
    const row = w.db.sqlite.prepare('SELECT 1 FROM chat_settings WHERE project_key = ?').get(key);
    if (row)
      w.update('chat_settings', key, {
        agent: input.agent,
        model: input.model,
        fallback_json: JSON.stringify(input.fallback),
        custom_agents_json: JSON.stringify(customAgents),
        on_usage_limit: input.on_usage_limit ?? before.on_usage_limit,
        access: input.access,
        wakes_per_hour: input.wakes_per_hour,
      });
    else
      w.insert('chat_settings', {
        project_key: key,
        agent: input.agent,
        model: input.model,
        fallback_json: JSON.stringify(input.fallback),
        custom_agents_json: JSON.stringify(customAgents),
        on_usage_limit: input.on_usage_limit ?? before.on_usage_limit,
        access: input.access,
        wakes_per_hour: input.wakes_per_hour,
        version: 1,
      });
    const after = settingsRow({ db: w.db, actor: w.actor, now: w.now }, key);
    w.event({
      type: 'chat.updated',
      summary: 'Owner changed project chat settings',
      project_key: key,
      objects: [{ kind: 'project', id: key }],
      data: { old: { version: before.version }, new: { version: after.version } },
    });
    return { settings: after };
  },
  heartbeat(w: WriteContext, version: string, agents: RunnerAgent[]) {
    const row = w.db.sqlite.prepare("SELECT id FROM chat_runners WHERE id = 'primary'").get();
    if (row)
      w.update('chat_runners', 'primary', {
        runner_version: version,
        agents_json: JSON.stringify(agents),
        last_seen_at: w.now,
      });
    else
      w.insert('chat_runners', {
        id: 'primary',
        runner_version: version,
        agents_json: JSON.stringify(agents),
        last_seen_at: w.now,
      });
    w.event({
      type: 'chat.updated',
      summary: 'Chat runner reported configured agents',
      objects: [],
      data: { agents: agents.map((a) => a.name) },
    });
    const projectAgents = w.db.sqlite
      .prepare('SELECT project_key, custom_agents_json FROM chat_settings')
      .all() as {
      project_key: string;
      custom_agents_json: string;
    }[];
    return {
      ok: true,
      project_agents: projectAgents.map((entry) => ({
        project_key: entry.project_key,
        agents: JSON.parse(entry.custom_agents_json) as SettingsInput['custom_agents'],
      })),
    };
  },
  /** Lease expiry is decided by Docket time, not a runner's clock. */
  expire(w: WriteContext, turnId?: string) {
    const expired = w.db.sqlite
      .prepare(
        "SELECT * FROM chat_turns WHERE state = 'running' AND lease_until <= ? AND (? IS NULL OR id = ?)",
      )
      .all(w.now, turnId ?? null, turnId ?? null) as TurnRow[];
    for (const old of expired) {
      const parent = chat(w, old.chat_id);
      w.update('chat_turns', old.id, {
        state: 'interrupted',
        outcome: 'interrupted',
        wait_reason: 'Runner lease expired',
        lease_until: null,
        lease_token_hash: null,
        ended_at: w.now,
      });
      w.update('chats', old.chat_id, {
        status:
          currentStatus(w, old.chat_id) === 'idle' ? 'interrupted' : currentStatus(w, old.chat_id),
      });
      event(w, parent, old, turn(w, old.id), 'Chat turn lease expired');
      unregisterChatSession(w.db, old.mcp_session_id, w.now);
    }
    return expired.length;
  },
  wait(r: ReadContext, afterId?: string) {
    const row = r.db.sqlite
      .prepare(
        "SELECT t.*, c.project_key, c.scope, c.item_id, c.role, c.agent_session_id, c.session_agent, COALESCE(t.agent,s.agent) AS chosen_agent, COALESCE(t.model,s.model) AS chosen_model FROM chat_turns t JOIN chats c ON c.id = t.chat_id LEFT JOIN items epic ON epic.id = c.item_id LEFT JOIN chat_settings s ON s.project_key = c.project_key WHERE t.rowid > COALESCE((SELECT rowid FROM chat_turns WHERE id = ?), 0) AND (t.state = 'queued' OR (t.state = 'waiting' AND t.reset_at <= ?)) AND (c.scope <> 'epic' OR epic.status NOT IN ('done','canceled')) AND COALESCE(t.agent,s.agent) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chat_turns running WHERE running.chat_id = t.chat_id AND running.state = 'running') ORDER BY t.rowid LIMIT 1",
      )
      .get(afterId ?? null, r.now) as
      | (TurnRow & {
          project_key: string;
          scope: string;
          item_id: string | null;
          role: string;
          agent_session_id: string | null;
          session_agent: string | null;
          chosen_agent: string;
          chosen_model: string | null;
        })
      | undefined;
    return {
      turn: row
        ? {
            id: row.id,
            chat_id: row.chat_id,
            project_key: row.project_key,
            scope: row.scope,
            item_id: row.item_id,
            role: row.item_id ? epicChatPhase(r.db, row.item_id).role : row.role,
            trigger: JSON.parse(row.trigger_json),
            agent: row.chosen_agent,
            model: row.chosen_model,
            agent_session_id: row.agent_session_id,
            session_agent: row.session_agent,
          }
        : null,
    };
  },
  claim(w: WriteContext, id: string) {
    const old = turn(w, id);
    const storedChat = chat(w, old.chat_id);
    if (storedChat.item_id) {
      const phase = epicChatPhase(w.db, storedChat.item_id);
      if (phase.readOnly) throw new ToolError('conflict', phase.reason!);
    }
    const parent = syncEpicChatRole(w, storedChat);
    if (
      old.state !== 'queued' &&
      !(old.state === 'waiting' && old.reset_at && old.reset_at <= w.now)
    )
      throw new ToolError('conflict', 'This turn is not queued or ready after its usage reset.');
    const other = w.db.sqlite
      .prepare("SELECT 1 FROM chat_turns WHERE chat_id = ? AND state = 'running'")
      .get(old.chat_id);
    if (other) throw new ToolError('conflict', 'This chat already has a running turn.');
    const settings = settingsRow({ db: w.db, actor: w.actor, now: w.now }, parent.project_key);
    const agent = old.agent ?? settings.agent;
    if (!agent)
      throw new ToolError(
        'conflict',
        'Choose a working project chat agent before claiming this turn.',
      );
    const model = old.model ?? settings.model;
    const leaseToken = randomBytes(32).toString('hex');
    w.update('chat_turns', id, {
      state: 'running',
      agent,
      model,
      started_at: w.now,
      lease_until: lease(w.now),
      lease_token_hash: createHash('sha256').update(leaseToken).digest('hex'),
      wait_reason: null,
      reset_at: null,
      outcome: null,
      ended_at: null,
    });
    w.update('chats', old.chat_id, { status: 'running' });
    const after = turn(w, id);
    event(w, parent, old, after, 'Chat turn claimed by host');
    const ownerMessages = w.db.sqlite
      .prepare(
        "SELECT id, body, ref_json FROM chat_messages WHERE turn_id IN (?, ?) AND author = 'owner' ORDER BY rowid DESC LIMIT 30",
      )
      .all(old.retry_of ?? id, id) as { id: string; body: string; ref_json: string | null }[];
    const resume: ChatHostClaimResume = { output_sequence: after.output_sequence };
    const project = w.db.sqlite
      .prepare('SELECT name, main_branch FROM projects WHERE key = ?')
      .get(parent.project_key) as { name: string; main_branch: string } | undefined;
    return chatHostClaimResponse.parse({
      id,
      chat_id: old.chat_id,
      project_key: parent.project_key,
      project_name: project?.name ?? parent.project_key,
      repository: projectGit(w.db, parent.project_key).github_repo,
      main_branch: project?.main_branch ?? '',
      scope: parent.scope,
      item_id: parent.item_id,
      role: parent.role,
      trigger: JSON.parse(old.trigger_json),
      owner_messages: ownerMessages.reverse().map(({ id, body, ref_json }) => ({
        id,
        body,
        ...(ref_json ? { mentions: JSON.parse(ref_json) as ChatMention[] } : {}),
      })),
      agent,
      model,
      agent_session_id: parent.agent_session_id,
      session_agent: parent.session_agent,
      lease_until: after.lease_until,
      lease_token: leaseToken,
      ...resume,
      access: settings.access === 'full' ? 'full' : 'read',
    });
  },
  session(
    w: WriteContext,
    id: string,
    input: { mcp_session_id: string; agent_session_id: string; agent: string },
    leaseToken: string,
  ) {
    const old = running(w, turn(w, id), leaseToken);
    const parent = chat(w, old.chat_id);
    if (
      old.mcp_session_id === input.mcp_session_id &&
      parent.agent_session_id === input.agent_session_id &&
      parent.session_agent === input.agent
    ) {
      if (Date.parse(old.lease_until!) - Date.parse(w.now) <= LEASE_MS / 2) {
        w.update('chat_turns', id, { lease_until: lease(w.now) });
        event(w, parent, old, turn(w, id), 'Chat turn lease renewed');
      }
      registerChatSession(w.db, input.mcp_session_id);
      return { registered: true };
    }
    w.update('chat_turns', id, {
      mcp_session_id: input.mcp_session_id,
      agent_session_id: input.agent_session_id,
      reply_agent: input.agent,
      lease_until: lease(w.now),
    });
    w.update('chats', parent.id, {
      agent_session_id: input.agent_session_id,
      session_agent: input.agent,
    });
    event(w, parent, old, turn(w, id), 'Chat turn session registered');
    registerChatSession(w.db, input.mcp_session_id);
    if (old.mcp_session_id !== input.mcp_session_id)
      unregisterChatSession(w.db, old.mcp_session_id, w.now);
    return { registered: true };
  },
  renew(w: WriteContext, id: string, leaseToken: string) {
    const old = running(w, turn(w, id), leaseToken);
    if (Date.parse(old.lease_until!) - Date.parse(w.now) <= LEASE_MS / 2) {
      w.update('chat_turns', id, { lease_until: lease(w.now) });
      event(w, chat(w, old.chat_id), old, turn(w, id), 'Chat turn lease renewed');
    }
    return { renewed: true };
  },
  output(
    w: WriteContext,
    id: string,
    input: { sequence: number; text: string; kind: 'text' | 'line' },
    leaseToken: string,
  ) {
    const old = running(w, turn(w, id), leaseToken);
    const parent = chat(w, old.chat_id);
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    if (input.sequence === old.output_sequence) {
      if (hash !== old.output_hash)
        throw new ToolError('conflict', 'Output sequence was already used with different content.');
      return { ack: input.sequence };
    }
    if (input.sequence !== old.output_sequence + 1)
      throw new ToolError('conflict', 'Send the next output sequence.');
    if (old.output_last_at && Date.parse(w.now) - Date.parse(old.output_last_at) < 500)
      throw new ToolError('conflict', 'Wait at least 500 ms between output posts.');
    if (Buffer.byteLength(input.text, 'utf8') > MAX_OUTPUT_BYTES)
      throw new ToolError('validation', 'Output post is over 32 KB.');
    const latest = agentMessage(w, old);
    const existing = input.kind === 'text' && latest?.kind === 'text' ? latest : undefined;
    const messageId = existing?.id ?? newId('cm');
    if (existing)
      w.update('chat_messages', existing.id, {
        body: sanitizeAgentText(existing.body + input.text, (value) => w.maskAgentText(value)),
      });
    else
      w.insert('chat_messages', {
        id: messageId,
        chat_id: old.chat_id,
        author: 'agent',
        turn_id: id,
        kind: input.kind,
        body: sanitizeAgentText(input.text, (value) => w.maskAgentText(value)),
        ref_json: null,
      });
    w.update('chat_turns', id, {
      output_sequence: input.sequence,
      output_hash: hash,
      output_last_at: w.now,
      lease_until: lease(w.now),
    });
    w.update('chats', old.chat_id, { status: 'running' });
    event(w, parent, old, turn(w, id), 'Agent posted chat output', {
      old: existing ? { id: messageId, turn_id: id } : null,
      new: { id: messageId, turn_id: id },
    });
    return { ack: input.sequence };
  },
  finish(
    w: WriteContext,
    id: string,
    input: {
      outcome: 'ok' | 'usage_limit' | 'signed_out' | 'failed' | 'interrupted';
      agent?: string;
      reset_at?: string;
      reason?: string;
      usage?: unknown;
      cost_usd?: number | null;
    },
    leaseToken: string,
  ) {
    const old = running(w, turn(w, id), leaseToken);
    const parent = chat(w, old.chat_id);
    const state =
      input.outcome === 'ok'
        ? 'done'
        : input.outcome === 'usage_limit'
          ? 'waiting'
          : input.outcome === 'interrupted'
            ? 'interrupted'
            : 'failed';
    const reason =
      input.outcome === 'usage_limit'
        ? `${input.agent} usage limit${input.reset_at ? ` until ${input.reset_at}` : ''}`
        : input.reason
          ? w.maskAgentText(input.reason)
          : input.outcome === 'signed_out'
            ? 'Agent sign-in required'
            : null;
    w.update('chat_turns', id, {
      state,
      outcome: input.outcome,
      wait_reason: reason,
      reset_at: input.reset_at ?? null,
      usage_json: input.usage == null ? null : JSON.stringify(input.usage),
      cost_usd: input.cost_usd ?? null,
      ended_at: w.now,
      lease_until: null,
      lease_token_hash: null,
    });
    if (input.cost_usd != null) {
      w.db.sqlite
        .prepare('DELETE FROM usage_turns WHERE session_id IN (?, ?)')
        .run(old.mcp_session_id, old.agent_session_id);
    }
    const status = currentStatus(w, old.chat_id);
    w.update('chats', old.chat_id, { status: status === 'idle' ? state : status });
    event(w, parent, old, turn(w, id), 'Chat turn finished');
    unregisterChatSession(w.db, old.mcp_session_id, w.now);
    return { state };
  },
  retry(w: WriteContext, chatId: string, id: string, expectedVersion: number) {
    if (w.actor.kind !== 'owner')
      throw new ToolError('forbidden', 'Only the owner can retry a chat turn.');
    const parent = chat(w, chatId);
    if (parent.version !== expectedVersion)
      throw new ToolError('conflict', 'This chat changed since you read it.');
    if (parent.item_id) {
      const phase = epicChatPhase(w.db, parent.item_id);
      if (phase.readOnly) throw new ToolError('conflict', phase.reason!);
    }
    const old = turn(w, id);
    if (old.chat_id !== chatId)
      throw new ToolError('not_found', 'No turn with that ID in this chat.');
    const latest = w.db.sqlite
      .prepare('SELECT id FROM chat_turns WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(chatId) as { id: string } | undefined;
    if (
      latest?.id !== id ||
      (old.state !== 'interrupted' && !(old.state === 'failed' && old.outcome === 'signed_out')) ||
      old.retry_count >= 1
    )
      throw new ToolError(
        'conflict',
        'Only an interrupted or signed-out turn can be retried once.',
      );
    if (
      old.outcome === 'signed_out' &&
      (!parent.agent ||
        !workingChatAgents(
          { db: w.db, actor: w.actor, now: w.now },
          parent.project_key,
        ).working.has(parent.agent))
    )
      throw new ToolError('validation', 'Choose a working agent before retrying this turn.');
    const queued = w.db.sqlite
      .prepare("SELECT 1 FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
      .get(chatId);
    if (queued) throw new ToolError('conflict', 'This chat already has a queued turn.');
    w.update('chat_turns', id, { retry_count: 1 });
    const nextId = newId('ct');
    w.insert('chat_turns', {
      id: nextId,
      chat_id: chatId,
      trigger_json: old.trigger_json,
      agent: old.outcome === 'signed_out' ? parent.agent : old.agent,
      model: old.outcome === 'signed_out' ? parent.model : old.model,
      state: 'queued',
      wait_reason: null,
      lease_until: null,
      mcp_session_id: null,
      usage_json: null,
      cost_usd: null,
      started_at: null,
      ended_at: null,
      output_sequence: 0,
      output_hash: null,
      output_last_at: null,
      retry_count: 1,
      retry_of: id,
      outcome: null,
      reset_at: null,
      version: 1,
    });
    w.update('chats', chatId, { status: 'queued' });
    const after = turn(w, nextId);
    event(w, parent, old, after, 'Owner retried chat turn');
    return { turn: after };
  },
};
