/**
 * zod → JSON Schema for MCP `inputSchema` and `outputSchema` (MCP_SPEC §9),
 * using zod's own converter (zod 4; `zod-to-json-schema` targets zod 3).
 *
 * Draft-07 output, which the official SDK client's validator (Ajv) compiles
 * without extra setup. The result is trimmed for tokens: no `$schema`, no
 * ±2^53 bounds on integers, and no `format` the validators don't know.
 *
 * **What a client receives is compact (owner decision 40).** Tool definitions
 * are resent to the model on every call, so:
 * - `inputSchema` drops what the server's own validation already says better:
 *   `minLength: 1`, the item-ID pattern, an opaque ID's length limit
 *   (decision 61), the event-type list on `get_changes`,
 *   and the length limits of the two fields every tool repeats (`run_id`,
 *   `idempotency_key`). Every other limit, enum, default and required field
 *   stays.
 * - `outputSchema` (structured sessions only) names each result's top-level
 *   fields and their types, and that a ToolError has `code` and `message`. The full
 *   result shape is `resultJsonSchema`, reviewed as its own snapshot and
 *   documented in MCP_SPEC §4; results are still validated against it.
 *
 * `outputSchema` describes a successful result *or* a ToolError: §6 returns
 * errors as `structuredContent: ToolError`, and MCP clients (the official SDK
 * included) validate any `structuredContent` against `outputSchema`, error
 * or not. Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { toolErrorSchema } from '../errors.js';
import { ALIAS_MARK, ID_MARK } from './common.js';
import { DATE_RE, ITEM_ID_RE, SHA_RE } from './limits.js';
import type { AnyToolDef } from './tools.js';

export type JsonSchema = { [key: string]: unknown };

const SAFE_MAX = Number.MAX_SAFE_INTEGER;

/** `lean`: an opaque ID also loses its length limit (decision 61; `inputJsonSchema` only). */
function tidy(node: unknown, lean = false): unknown {
  if (Array.isArray(node)) return node.map((n) => tidy(n, lean));
  if (node === null || typeof node !== 'object') return node;
  const out: JsonSchema = {};
  const isId = (node as JsonSchema)[ID_MARK] === true;
  // Decision 67: accepted, not advertised (Story and Task, stored as Implementation).
  const aliases = (node as JsonSchema)[ALIAS_MARK];
  const hidden = new Set(Array.isArray(aliases) ? aliases : []);
  for (const [key, value] of Object.entries(node as JsonSchema)) {
    if (key === '$schema' || key === ID_MARK || key === ALIAS_MARK) continue;
    if (key === 'enum' && hidden.size > 0 && Array.isArray(value)) {
      out[key] = value.filter((v) => !hidden.has(v));
      continue;
    }
    if (lean && isId && key === 'maxLength') continue;
    if (key === 'minimum' && value === -SAFE_MAX) continue;
    if (key === 'maximum' && value === SAFE_MAX) continue;
    if (key === 'format' && value === 'base64') continue;
    out[key] = tidy(value, lean);
  }
  return out;
}

export function toJsonSchema(
  schema: z.ZodType,
  io: 'input' | 'output',
  opts: { lean?: boolean } = {},
): JsonSchema {
  return tidy(
    z.toJSONSchema(schema, { target: 'draft-07', io, unrepresentable: 'any' }),
    opts.lean,
  ) as JsonSchema;
}

/**
 * Longer than any list an agent chooses from: the event types on `get_changes`.
 * MCP_SPEC §4 and the skills name the ones to watch, and validation lists them.
 */
const LONG_ENUM = 60;

/**
 * zod's base64 pattern. A document's bytes come from an encoder, and
 * validation already refuses anything else (decision 61).
 */
const BASE64_PATTERN_START = '^$|^(?:[0-9a-zA-Z+/]{4})*';

/**
 * An input node without what validation already reports: `minLength: 1`, the
 * item-ID, timestamp, commit-SHA and base64 patterns, a very long enum. A
 * date's pattern becomes `format: date` (decision 61).
 */
function leanInput(node: unknown, isPropertyMap = false): unknown {
  if (Array.isArray(node)) return node.map((n) => leanInput(n));
  if (node === null || typeof node !== 'object') return node;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node as JsonSchema)) {
    // Inside `properties`, keys are field names (a field may be called `pattern`).
    if (!isPropertyMap) {
      if (key === 'minLength' && value === 1) continue;
      if (key === 'pattern' && value === ITEM_ID_RE.source) continue;
      // Decision 42: a timestamp's long regex repeats its `format`, and validation enforces it.
      if (key === 'pattern' && (node as JsonSchema).format === 'date-time') continue;
      // Decision 61: a SHA comes from git; a date's regex says no more than its format.
      if (key === 'pattern' && value === SHA_RE.source) continue;
      if (key === 'pattern' && String(value).startsWith(BASE64_PATTERN_START)) continue;
      if (key === 'pattern' && value === DATE_RE.source) {
        out.format = 'date';
        continue;
      }
      if (key === 'enum' && Array.isArray(value) && value.length > LONG_ENUM) continue;
    }
    out[key] = leanInput(value, !isPropertyMap && key === 'properties');
  }
  return out;
}

/** The tool's `inputSchema`, as clients receive it (decision 40). */
export function inputJsonSchema(tool: Pick<AnyToolDef, 'input'>): JsonSchema {
  const schema = leanInput(toJsonSchema(tool.input, 'input', { lean: true })) as JsonSchema & {
    properties?: Record<string, JsonSchema>;
  };
  const props = schema.properties;
  // Repeated on every tool: their limits are in MCP_SPEC §3, and validation enforces them.
  if (props?.run_id) props.run_id = { type: 'string' };
  if (props?.idempotency_key) props.idempotency_key = { type: 'string' };
  // The optional planning form is fully validated by Zod on receipt. Its nested
  // union would exceed ask_owner's definition budget on every tool-list read.
  if (props?.form) props.form = { type: 'object' };
  // DKT-769: advertise adapter fields, leaving repeated command bounds and
  // the nested account schema to HTTP-equivalent validation on receipt.
  const machine = props?.machine?.properties as Record<string, JsonSchema> | undefined;
  const adapters = machine?.config?.anyOf as JsonSchema[] | undefined;
  for (const adapter of adapters ?? []) {
    const fields = adapter.properties as Record<string, JsonSchema> | undefined;
    if (!fields?.box_settings) continue;
    fields.box_settings = { type: 'object' };
    for (const [key, field] of Object.entries(fields)) {
      if (field.type === 'array') fields[key] = { type: 'array', items: { type: 'string' } };
    }
  }
  if (props?.gap) props.gap = permissionGap(props.gap);
  if (props?.agreed) props.agreed = { type: 'array', items: { type: 'string' } };
  // DKT-657: submit_packet's lines are checked on receipt (LIMITS.packet_line, document_name),
  // so their lengths aren't advertised; that pays for its agreed (SC-006 of DKT-306).
  if (props?.how && props.checked)
    for (const field of PACKET_LINES) if (props[field]) props[field] = withoutLengths(props[field]);
  return schema;
}

const PACKET_LINES = ['how', 'checked', 'gaps', 'attachments', 'built_from_documents'] as const;

/** A node without its `maxLength`s, which validation still enforces. */
function withoutLengths(node: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'maxLength') continue;
    out[key] =
      key === 'properties'
        ? Object.fromEntries(
            Object.entries(value as Record<string, JsonSchema>).map(([name, field]) => [
              name,
              withoutLengths(field),
            ]),
          )
        : value !== null && typeof value === 'object' && !Array.isArray(value)
          ? withoutLengths(value as JsonSchema)
          : value;
  }
  return out;
}

/**
 * DKT-647: `ask_owner.gap` is only for a permission question. Its other half is
 * accepted from older agents and ignored, so it isn't advertised; and the
 * lengths of the fields that are left are checked on receipt.
 */
function permissionGap(gap: JsonSchema): JsonSchema {
  const [action] = (gap.oneOf ?? gap.anyOf) as [JsonSchema];
  return {
    ...action,
    properties: Object.fromEntries(
      Object.entries(action.properties as Record<string, JsonSchema>).map(
        ([name, { maxLength: _checked, ...field }]) => [name, field],
      ),
    ),
  };
}

/** The successful result's full schema (MCP_SPEC §4), which results are validated against. */
export function resultJsonSchema(tool: Pick<AnyToolDef, 'output'>): JsonSchema {
  return toJsonSchema(tool.output, 'output');
}

export const TOOL_ERROR_JSON_SCHEMA: JsonSchema = toJsonSchema(toolErrorSchema, 'output');

/** The ToolError branch of every `outputSchema`: its two required fields (§6). */
export const COMPACT_ERROR_SCHEMA: JsonSchema = { type: 'object', required: ['code', 'message'] };

/** A field's JSON type, without its nested shape; a union (nullable) accepts anything. */
function fieldType(node: JsonSchema): JsonSchema {
  return typeof node.type === 'string' ? { type: node.type } : {};
}

/** A result's top-level fields and their types. Looser than the result, so it always validates. */
function compactResult(schema: JsonSchema): JsonSchema {
  const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, fieldType(v)])),
    ...(schema.required ? { required: schema.required } : {}),
  };
}

/** The tool's `outputSchema` for structured sessions: its result, or a ToolError (§6). */
export function outputJsonSchema(tool: Pick<AnyToolDef, 'output'>): JsonSchema {
  return { type: 'object', anyOf: [compactResult(resultJsonSchema(tool)), COMPACT_ERROR_SCHEMA] };
}
