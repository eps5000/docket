/**
 * The MCP client helper (tasks.md T062): drive agent actions from browser
 * tests with the official SDK client over Streamable HTTP at `/mcp`, using
 * the agent bearer token. Each helper is one MCP session, so it has its own
 * `clientInfo` (and so its own identity, BUILD_SPEC owner decision 16).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readFileSync } from 'node:fs';
import { baseURL } from '../container';
import { agentToken } from './container';

const sample = JSON.parse(
  readFileSync(new URL('../../../design/sample-data.json', import.meta.url), 'utf8'),
) as { items: { id: string; type: string; status: string; epic?: string }[] };
const claimableSeedEpics = new Set(
  sample.items
    .filter((item) => item.type === 'Epic' && ['ready', 'progress'].includes(item.status))
    .map((item) => item.id),
);
const seedParentOf = new Map(
  sample.items
    .filter((item) => item.epic && claimableSeedEpics.has(item.epic))
    .map((item) => [item.id, item.epic!]),
);

/**
 * DKT-365: journeys give new Implementation and Bug tickets this estimate, so
 * the estimate Ready gate stays out of their contract (as in the server's
 * contract harness). Pass `estimate` yourself, even `null`, to opt out.
 */
const FIXTURE_ESTIMATE = { build: 1, review: 0.5, land: 0.25 };
const ESTIMATED = new Set(['Implementation', 'Bug', 'Story', 'Task']);
function fixtureEstimate(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const fill = (a: Record<string, unknown>) =>
    ESTIMATED.has(String(a.type)) && !('estimate' in a) ? { ...a, estimate: FIXTURE_ESTIMATE } : a;
  if (tool === 'create_item') return fill(args);
  if (tool !== 'apply_batch' || !Array.isArray(args.operations)) return args;
  return {
    ...args,
    operations: (args.operations as { op?: string; args?: Record<string, unknown> }[]).map((op) =>
      op?.op === 'create_item' && op.args ? { ...op, args: fill(op.args) } : op,
    ),
  };
}

/**
 * DKT-647: these journeys run with several questions on, where a question must
 * say how far its answer reaches. When a test names no reach, the question is
 * about the item it is on. The summary view gives no answer to the agent.
 */
async function fixtureReach(
  client: Client,
  tool: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (tool !== 'ask_owner' || 'reach' in args || typeof args.id !== 'string') return args;
  const read = (await client.callTool({
    name: 'get_item',
    arguments: { id: args.id, view: 'summary' },
  })) as { content?: { text?: string }[] };
  // The second line of an item starts with its type: "  epic · P1 · ready".
  const epic = /^\s*epic\b/.test((read.content?.[0]?.text ?? '').split('\n')[1] ?? '');
  return { ...args, reach: epic ? 'epic' : 'ticket' };
}

export interface ToolCallResult {
  isError: boolean;
  /** `structuredContent`: the tool's result, or the ToolError `{code, message}` when `isError`. */
  structured: Record<string, unknown>;
  /** The compact text rendering. */
  text: string;
}

export interface McpAgent {
  client: Client;
  /** The HTTP session registered with a claimed chat turn by the test host. */
  readonly sessionId: string | undefined;
  /** Call a tool; never throws for tool errors (they come back with `isError`). */
  call(name: string, args?: Record<string, unknown>): Promise<ToolCallResult>;
  listTools(): Promise<string[]>;
  close(): Promise<void>;
}

/** A valid `ask_owner` question (decision 47), synthetic, with the given sentence. */
export const askForm = (question: string) => ({
  question,
  context: 'The planner can remember the week you were looking at in two different places.',
  why_it_matters: 'It decides whether a shared link and a page reload keep your place.',
  options: [
    {
      label: 'In the URL',
      description: 'The week is part of the page address.',
      consequences: 'Reloads and shared links keep the week, but the address gets longer.',
      recommended: true,
    },
    {
      label: 'In this browser',
      description: 'The browser remembers the week.',
      consequences: 'The address stays short, but a shared link opens on the current week.',
    },
  ],
  recommendation_reason: 'People expect a link they share to open on what they were seeing.',
});

/** Connect as an agent named `name` (e.g. `codex`), optionally with a version. */
export async function connectAgent(name = 'e2e-agent', version = '0.0.0'): Promise<McpAgent> {
  const client = new Client({ name, version });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', baseURL), {
    requestInit: { headers: { Authorization: `Bearer ${agentToken()}` } },
  });
  await client.connect(transport);
  return {
    client,
    get sessionId() {
      return transport.sessionId;
    },
    async call(tool, args = {}) {
      // Legacy seeded journeys claim children directly. Establish the held
      // parent precondition through the real MCP claim, as the contract harness does.
      if (tool === 'claim_lead' && typeof args.id === 'string') {
        const parentId = seedParentOf.get(args.id);
        if (parentId) {
          const current = (await client.callTool({
            name: 'get_item',
            arguments: { id: parentId },
          })) as { structuredContent?: { item?: { status?: string; lead?: unknown } } };
          const parent = current.structuredContent?.item;
          if ((!parent || ['ready', 'progress'].includes(parent.status ?? '')) && !parent?.lead) {
            await client.callTool({ name: 'claim_lead', arguments: { id: parentId } });
          }
        }
      }
      args = await fixtureReach(client, tool, fixtureEstimate(tool, args));
      const res = (await client.callTool({ name: tool, arguments: args })) as {
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
        content?: { type: string; text?: string }[];
      };
      return {
        isError: res.isError === true,
        structured: res.structuredContent ?? {},
        text: (res.content ?? [])
          .filter((c) => c.type === 'text')
          .map((c) => c.text ?? '')
          .join('\n'),
      };
    },
    async listTools() {
      const { tools } = await client.listTools();
      return tools.map((t) => t.name);
    },
    async close() {
      await client.close();
    },
  };
}
