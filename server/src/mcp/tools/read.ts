/**
 * Orientation and finding work (MCP_SPEC §5.1–5.2): tool handlers.
 *
 * Wired to the domain services (tasks.md T048): each handler calls its
 * service in domain/contracts.ts through `ctx.services`, and mutations go
 * through `ctx.mutate`. While a service is a stub, the tool answers
 * `unavailable` ("Not implemented yet: <tool>"). The slice that owns a tool
 * implements the service; registration, schemas and copy stay as they are.
 */
import { closeSync, openSync, readSync } from 'node:fs';
import { ToolError } from '@docket/shared';
import type { ToolContext, ToolHandlers } from '../register.js';

const DOCUMENT_CHUNK_BYTES = 8192;

/** Read a UTF-8 chunk without splitting a character at the byte boundary. */
function planningDocumentText(ctx: ToolContext, itemId: string, name: string, offset: number) {
  const row = ctx.read.db.sqlite
    .prepare(
      `SELECT d.kind, v.id, v.version_no FROM documents d
       JOIN document_versions v ON v.document_id = d.id
       WHERE d.item_id = ? AND d.name = ?
         AND v.version_no = (SELECT max(version_no) FROM document_versions WHERE document_id = d.id)`,
    )
    .get(itemId, name) as { kind: string; id: string; version_no: number } | undefined;
  if (!row)
    throw new ToolError('not_found', `No document ${name} on ${itemId}. Check get_item documents.`);
  if (row.kind !== 'planning' && row.kind !== 'brief') {
    throw new ToolError(
      'validation',
      `${name} is not a planning or run brief document. Choose one of those documents.`,
    );
  }
  const stored = ctx.services.documents.content(ctx.read, { version_id: row.id });
  if (!/^(text\/|application\/(json|yaml))/.test(stored.mime)) {
    throw new ToolError(
      'validation',
      `${name} is not text. Choose a textual planning or run brief document.`,
    );
  }
  if (offset > stored.size) {
    throw new ToolError(
      'validation',
      `document_offset exceeds ${name}'s size. Use 0 or the last next_offset.`,
    );
  }
  const buffer = Buffer.alloc(Math.min(DOCUMENT_CHUNK_BYTES, stored.size - offset));
  const fd = openSync(stored.path, 'r');
  let bytes: number;
  try {
    bytes = readSync(fd, buffer, 0, buffer.length, offset);
  } finally {
    closeSync(fd);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let content: string | undefined;
  for (let trim = 0; trim <= Math.min(3, bytes); trim++) {
    try {
      content = decoder.decode(buffer.subarray(0, bytes - trim));
      bytes -= trim;
      break;
    } catch {
      // A UTF-8 character can cross the chunk boundary by at most three bytes.
    }
  }
  if (content === undefined) {
    throw new ToolError(
      'validation',
      'document_offset splits a UTF-8 character. Use the last next_offset.',
    );
  }
  const end = offset + bytes;
  return {
    name,
    document_version_id: row.id,
    version_no: row.version_no,
    offset,
    content,
    next_offset: end < stored.size ? end : null,
  };
}

export const readHandlers: Pick<
  ToolHandlers,
  | 'whoami'
  | 'list_projects'
  | 'search_items'
  | 'get_item'
  | 'get_context'
  | 'dependency_subgraph'
  | 'deferred_reviews'
  | 'get_changes'
  | 'get_digest'
> = {
  whoami: (_args, ctx) =>
    ctx.services.search.whoami(ctx.read, {
      client: ctx.session?.client ?? 'unknown',
      session_id: ctx.session?.session_id ?? '',
    }),
  list_projects: (_args, ctx) => ctx.services.search.listProjects(ctx.read),
  search_items: (args, ctx) => ctx.services.search.searchItems(ctx.read, args),
  get_item: (args, ctx) => {
    const known = ctx.services.known;
    const inspected = known.inspectItem(ctx.read, args.id, args.known);
    const summary = args.view === 'summary';
    // DKT-571: a ready answer, or a note in a view that shows it, is a change even without
    // an event since the token: it comes in the changes-only reply, never hidden behind it.
    const pending =
      args.known === undefined
        ? []
        : [
            ...(ctx.services.questions.ready(ctx.read, {
              item_id: args.id,
              coordinator_dispatch_id: args.coordinator_dispatch_id,
            }) > 0
              ? (['answers'] as const)
              : []),
            ...(!summary &&
            ctx.read.db.sqlite
              .prepare(
                'SELECT 1 FROM owner_notes WHERE item_id = ? AND read_by_agent_at IS NULL LIMIT 1',
              )
              .get(args.id) !== undefined
              ? (['notes'] as const)
              : []),
          ];
    let state = known.withParts(inspected, pending);
    // A document, or a summary of more than a status change, is read in full.
    if (
      state.kind !== 'full' &&
      (args.document_name ||
        (summary && state.kind === 'delta' && state.parts.some((part) => part !== 'status')))
    )
      state = { kind: 'full', token: state.token };
    if (state.kind === 'unchanged') return { unchanged: true as const, token: state.token };
    if (state.kind === 'delta') {
      const changes = known.delta(ctx.read, args.id, state);
      const fields = known.itemPartFields(state.parts, args.fields);
      if (!fields) return changes;
      const { item, delivery } = ctx.services.items.get(ctx.read, {
        ...args,
        view: args.view === 'full' ? 'full' : 'standard',
        fields: fields as NonNullable<typeof args.fields>,
      });
      // Given once (BUILD_SPEC §5.7): the answers and notes this reply shows.
      if (delivery) ctx.services.messages.markDelivered(ctx.read, delivery);
      return { ...changes, item };
    }
    const { item, delivery } = ctx.services.items.get(ctx.read, args);
    const document_text = args.document_name
      ? planningDocumentText(ctx, item.id, args.document_name, args.document_offset ?? 0)
      : undefined;
    // Owner notes and answers are returned once, then marked read (BUILD_SPEC §5.7).
    if (delivery) ctx.services.messages.markDelivered(ctx.read, delivery);
    return {
      item,
      ...(document_text ? { document_text } : {}),
      token: state.token,
      ...(state.rejected ? { known_rejected: state.rejected } : {}),
    };
  },
  get_context: (args, ctx) => {
    const known = ctx.services.known;
    const inspected = known.inspectItem(ctx.read, args.id, args.known);
    // DKT-571: a ready answer is a change even without an event since the token.
    const state = known.withParts(
      inspected,
      args.known !== undefined && ctx.services.questions.ready(ctx.read, { item_id: args.id }) > 0
        ? ['answers']
        : [],
    );
    if (state.kind === 'unchanged') return { unchanged: true as const, token: state.token };
    if (state.kind === 'delta') {
      const changes = known.delta(ctx.read, args.id, state);
      if (state.parts.every((part) => part === 'status')) return changes;
      // The full context, cut by the same budget and given the same answers, shown in part.
      const context = ctx.services.context.getContext(ctx.read, args);
      return { ...changes, context: known.contextParts(context, state.parts) };
    }
    return {
      context: ctx.services.context.getContext(ctx.read, args),
      token: state.token,
      ...(state.rejected ? { known_rejected: state.rejected } : {}),
    };
  },
  dependency_subgraph: (args, ctx) => ctx.services.subgraph.dependencySubgraph(ctx.read, args),
  deferred_reviews: (args, ctx) => ctx.services.packets.deferredReviews(ctx.read, args),
  get_changes: async ({ wait_s, until, ...args }, ctx) => {
    if (until !== undefined) {
      if (args.cursor || args.project || args.item_id || args.types)
        throw new ToolError('validation', 'A conditional wait cannot filter change events.');
      let condition: Parameters<typeof ctx.services.search.waitForCondition>[1];
      const production = /^production:([a-f0-9]{40})(?::([a-f0-9]{40}))?$/.exec(until);
      const decision = /^decision:([A-Z]{2,5}-\d+)(?::([a-zA-Z0-9_-]{1,80}))?$/.exec(until);
      if (production) condition = { until_production: production[1]!, since_commit: production[2] };
      else if (decision) condition = { until_decision: decision[1]!, decision_ref: decision[2] };
      else
        throw new ToolError(
          'validation',
          'Use until production:sha[:seen] or decision:item[:ref].',
        );
      const result = await ctx.services.search.waitForCondition(
        ctx.runtime,
        condition,
        (wait_s ?? 0) * 1000,
        ctx.abort,
      );
      if (result.condition_status === 'closed')
        throw new ToolError('unavailable', 'Docket is restarting. Try again.');
      const status = result.condition_status === 'aborted' ? 'timeout' : result.condition_status;
      const detail = result.server_commit
        ? `server_commit=${result.server_commit} linear_main=${result.linear_main}`
        : `decision_ref=${result.decision_ref}`;
      const cursor = ctx.services.search.getChanges(ctx.read, args).next_cursor;
      return { events: [], next_cursor: cursor, wait_result: `${status} ${detail}` };
    }
    const first = ctx.services.search.getChanges(ctx.read, args);
    // Decision 40: hold the call for a matching event. Without a cursor it answers at once.
    if (wait_s === undefined || args.cursor === undefined || first.events.length > 0) return first;
    const waited = await ctx.runtime.changes.wait({
      cursor: Number(first.next_cursor),
      project: args.project,
      item_id: args.item_id,
      types: args.types,
      timeoutMs: wait_s * 1000,
      signal: ctx.abort,
    });
    // The original cursor may have been compacted while the call was asleep.
    ctx.services.search.getChanges(ctx.read, { ...args, limit: 1 });
    return ctx.services.search.getChanges(ctx.read, { ...args, cursor: String(waited.cursor) });
  },
  get_digest: (args, ctx) => {
    const known = ctx.services.known.inspectDigest(ctx.read, args.project, args.known);
    if (known.kind === 'unchanged') return { unchanged: true as const, token: known.token };
    const digest = ctx.services.digest.get(
      ctx.read,
      known.kind === 'delta' ? { ...args, cursor: String(known.since) } : args,
    );
    return {
      ...digest,
      token: known.token,
      ...(known.kind === 'full' && known.rejected ? { known_rejected: known.rejected } : {}),
    };
  },
};
