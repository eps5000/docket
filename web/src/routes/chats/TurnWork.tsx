import { useEffect, useRef } from 'react';
import { Markdown } from '../shared/Markdown';
import { formatTurnUsage } from './chatCost';

type Message = {
  id: string;
  author: string;
  kind: string;
  body: string;
  turn_id?: string | null;
  turn_role?: string | null;
  turn_agent?: string | null;
  turn_model?: string | null;
  turn_started_at?: string | null;
  turn_ended_at?: string | null;
  turn_trigger_json?: string | null;
  turn_first_agent_message_id?: string | null;
  turn_usage_json?: string | null;
  turn_cost_usd?: number | null;
  created_at: string;
};

type WorkLine = { id: string; text: string; kind: 'tool' | 'progress' };
export type WorkSummary = {
  source: Message;
  lines: WorkLine[];
  role: string;
  trigger: string | null;
};

function parts(message: Message): { tools: string[]; visible: string[] } {
  const tools: string[] = [];
  const visible: string[] = [];
  for (const line of message.body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)) {
    if (
      message.author === 'agent' &&
      message.kind === 'line' &&
      (line.startsWith('used tool ') || line === 'used a tool')
    )
      tools.push(line);
    else visible.push(line);
  }
  return { tools, visible };
}

export function visibleLineParts(message: Message): string[] {
  return parts(message).visible.map((line) => {
    const reset =
      /^Waiting for usage reset at (\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d))\.?$/.exec(line);
    if (!reset) return line;
    const date = new Date(reset[1]!);
    return Number.isFinite(date.valueOf())
      ? `Every agent is at its usage limit. Waiting until ${date.toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        })}.`
      : line;
  });
}

/** Only known runner tool lines are folded. Every unfamiliar stored line remains visible. */
export function isFoldableLine(message: Message): boolean {
  if (message.author !== 'agent' || message.kind !== 'line') return false;
  const { tools, visible } = parts(message);
  return tools.length > 0 && visible.length === 0;
}

export function turnTrigger(json: string | null | undefined): string {
  if (!json) return 'Started by Docket';
  let triggers: unknown;
  try {
    triggers = JSON.parse(json);
  } catch {
    return 'Started by Docket';
  }
  if (!Array.isArray(triggers)) return 'Started by Docket';
  if (triggers.length > 0 && triggers.every((trigger) => trigger?.type === 'owner_message'))
    return '';
  const descriptions = triggers.flatMap((trigger: unknown) => {
    if (!trigger || typeof trigger !== 'object' || !('type' in trigger))
      return ['Started by Docket'];
    if (trigger.type === 'owner_message') return [];
    if (trigger.type === 'planning_request') return ['Start planning'];
    if (trigger.type !== 'wake' || !('events' in trigger) || !Array.isArray(trigger.events))
      return ['Started by Docket'];
    const events = trigger.events.flatMap((event: unknown) => {
      if (!event || typeof event !== 'object') return [];
      const item = 'item_id' in event && typeof event.item_id === 'string' ? event.item_id : '';
      const reason =
        'reason' in event && typeof event.reason === 'string'
          ? event.reason.replace(/_/g, ' ')
          : 'type' in event && typeof event.type === 'string'
            ? event.type.replace(/[._]/g, ' ')
            : 'Event';
      return [`${item && !reason.includes(item) ? `${item} ` : ''}${reason}`];
    });
    return events.length ? [`Woke for: ${events.join('; ')}`] : ['Started by Docket'];
  });
  return descriptions.length ? descriptions.join('; ') : 'Started by Docket';
}

export function buildTurnWork(
  messages: Message[],
  chatRole: string,
  chatStatus = 'idle',
): {
  summaries: Map<string, WorkSummary>;
  folded: Set<string>;
} {
  const summaries = new Map<string, WorkSummary>();
  const folded = new Set<string>();
  const turns = new Map<string, Message[]>();
  for (const message of messages) {
    if (message.author === 'agent' && message.turn_id)
      turns.set(message.turn_id, [...(turns.get(message.turn_id) ?? []), message]);
  }
  const latestFinished = [...messages]
    .reverse()
    .find((message) => message.author === 'agent' && message.turn_id && message.turn_ended_at);
  const abnormalTurns = new Set<string>();
  if (
    ['interrupted', 'failed', 'waiting'].includes(chatStatus) &&
    latestFinished?.turn_id &&
    !messages
      .slice(messages.indexOf(latestFinished) + 1)
      .some((message) => message.author === 'owner')
  )
    abnormalTurns.add(latestFinished.turn_id);
  let precedingTurnId: string | null = null;
  for (const message of messages) {
    if (message.author === 'agent' && message.turn_id) precedingTurnId = message.turn_id;
    if (
      message.author === 'docket' &&
      /^(?:Interrupted|Failed|Stopped)\b/i.test(message.body) &&
      (message.turn_id || precedingTurnId)
    )
      abnormalTurns.add((message.turn_id || precedingTurnId)!);
  }
  for (const turn of turns.values()) {
    const source = [...turn].reverse().find((message) => message.turn_ended_at);
    if (!source) continue;
    const abnormal = abnormalTurns.has(source.turn_id!);
    const target = abnormal
      ? [...turn]
          .reverse()
          .find((message) => message.kind === 'text' || parts(message).tools.length)
      : ([...turn].reverse().find((message) => message.kind === 'text') ??
        [...turn].reverse().find((message) => parts(message).tools.length));
    if (!target) continue;
    const lines = turn.flatMap((message): WorkLine[] => {
      if (!abnormal && message.kind === 'text' && message.id !== target.id)
        return [{ id: message.id, text: message.body, kind: 'progress' }];
      return parts(message).tools.map((text) => ({ id: message.id, text, kind: 'tool' }));
    });
    const role = source.turn_role ?? chatRole;
    const firstId = turn.find(
      (message) => message.turn_first_agent_message_id,
    )?.turn_first_agent_message_id;
    const first = firstId ? turn.find((message) => message.id === firstId) : turn[0];
    summaries.set(target.id, {
      source,
      lines,
      role: role[0]!.toUpperCase() + role.slice(1),
      trigger: first ? turnTrigger(first.turn_trigger_json ?? source.turn_trigger_json) : null,
    });
    for (const message of turn)
      if (
        message.id !== target.id &&
        (isFoldableLine(message) || (!abnormal && message.kind === 'text'))
      )
        folded.add(message.id);
  }
  return { summaries, folded };
}

/** Read live status only from output belonging to the unfinished current turn. */
export function liveTurnDetails(messages: Message[], running: boolean) {
  if (!running) return { startedAt: null, latestTool: null };
  const latest = [...messages]
    .reverse()
    .find(
      (message) =>
        message.author === 'agent' &&
        message.turn_id &&
        message.turn_started_at &&
        !message.turn_ended_at,
    );
  if (!latest) return { startedAt: null, latestTool: null };
  const tool = [...messages]
    .reverse()
    .find(
      (message) =>
        message.author === 'agent' && message.turn_id === latest.turn_id && isFoldableLine(message),
    );
  return {
    startedAt: latest.turn_started_at ?? null,
    latestTool:
      tool?.body
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .at(-1)
        ?.replace(/^used (?:tool )?/, '') ?? null,
  };
}

function duration(start: string | null | undefined, end: string | null | undefined): string | null {
  if (!start || !end) return null;
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1_000));
  if (!Number.isFinite(seconds)) return null;
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
}

export function TurnWork({
  summary,
  target,
  anchorId,
}: {
  summary: WorkSummary;
  target: string | null;
  anchorId: string;
}) {
  const { source, lines, role, trigger } = summary;
  const openedForLink = lines.some((line) => line.id === target);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (openedForLink && details.current) details.current.open = true;
  }, [openedForLink]);
  let usage: {
    used?: number;
    input_tokens?: number;
    output_tokens?: number;
    cost_usd?: number | null;
  } | null = null;
  try {
    if (source.turn_usage_json) usage = JSON.parse(source.turn_usage_json) as typeof usage;
  } catch {
    /* Older usage may be absent. */
  }
  const worked = duration(source.turn_started_at, source.turn_ended_at);
  const when = new Date(source.turn_ended_at ?? source.created_at);
  const validTime = Number.isFinite(when.valueOf());
  return (
    <details ref={details} className="chat-turn-work">
      <summary>
        <b>{role}</b>
        <span>worked{worked ? ` for ${worked}` : ''}</span>
        {validTime && (
          <time dateTime={when.toISOString()}>
            {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
          </time>
        )}
      </summary>
      <div className="chat-turn-steps">
        {trigger && <span>{trigger}</span>}
        {lines.map((line, index) => (
          <span
            key={`${line.id}-${index}`}
            id={
              line.id !== anchorId && index === lines.findIndex((entry) => entry.id === line.id)
                ? `chat-message-${line.id}`
                : undefined
            }
            data-message-id={line.id}
          >
            <span className={`chat-work-line chat-work-${line.kind}`}>
              {line.kind === 'progress' ? (
                <Markdown text={line.text} chat />
              ) : (
                line.text.replace(/^used (?:tool )?/, '')
              )}
            </span>
          </span>
        ))}
        <span className="chat-work-use">
          Ran on {[source.turn_agent, source.turn_model].filter(Boolean).join(' ') || 'an agent'},{' '}
          {formatTurnUsage(usage, source.turn_cost_usd)}.
        </span>
      </div>
    </details>
  );
}
