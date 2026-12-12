/** DKT-424 owner chat routes and stored record envelopes. */
import { z } from 'zod';
import { itemId, projectKey } from '../mcp/common.js';
import { expectedVersion, input, jsonResponse, noInput, ownerMutationOutput } from './common.js';
import { json, route } from './route.js';

export const chatId = z.string().regex(/^ch_(?:a_[A-Z]{2,5}|e_[A-Z]{2,5}-[1-9][0-9]*)$/);
const messageId = z.string().regex(/^cm_[A-Za-z0-9]+$/);
const optionalText = z.string().nullable();
export const chatSchema = z.object({
  id: chatId,
  project_key: projectKey,
  scope: z.enum(['advisor', 'epic']),
  item_id: itemId.nullable(),
  role: z.string(),
  agent: optionalText,
  model: optionalText,
  agent_session_id: optionalText,
  session_agent: optionalText,
  status: z.string(),
  totals_json: z.string(),
  version: z.number().int().min(0),
  created_at: z.string(),
  updated_at: z.string(),
});
export const chatMessageSchema = z.object({
  id: messageId,
  chat_id: chatId,
  author: z.enum(['owner', 'agent', 'docket']),
  turn_id: z.string().nullable(),
  kind: z.enum(['text', 'card', 'line']),
  body: z.string(),
  ref_json: optionalText,
  created_at: z.string(),
});
export const chatTurnSchema = z.object({
  id: z.string(),
  chat_id: chatId,
  trigger_json: z.string(),
  agent: optionalText,
  model: optionalText,
  state: z.enum(['queued', 'running', 'done', 'failed', 'interrupted', 'waiting']),
  wait_reason: optionalText,
  lease_until: optionalText,
  mcp_session_id: optionalText,
  usage_json: optionalText,
  cost_usd: z.number().nullable(),
  started_at: optionalText,
  ended_at: optionalText,
  version: z.number().int().min(1),
});
const page = { messages: z.array(chatMessageSchema).max(50), next_before: messageId.nullable() };
export const chatReadResponse = jsonResponse({ chat: chatSchema, ...page });
export const chatMessagesResponse = jsonResponse(page);
export const sendChatResponse = ownerMutationOutput({
  chat: chatSchema,
  message: chatMessageSchema,
  turn: chatTurnSchema,
});
export const deleteChatMessageResponse = ownerMutationOutput({
  deleted: z.literal(true),
  message_id: messageId,
});
export const stopChatResponse = ownerMutationOutput({ turn: chatTurnSchema });

export const chatsRoutes = {
  'chats.advisor': route({
    method: 'GET',
    path: '/api/projects/:key/chats/advisor',
    group: 'chats',
    params: input({ key: projectKey }),
    query: noInput,
    body: null,
    response: json(chatReadResponse),
  }),
  'chats.epic': route({
    method: 'GET',
    path: '/api/items/:id/chat',
    group: 'chats',
    params: input({ id: itemId }),
    query: noInput,
    body: null,
    response: json(chatReadResponse),
  }),
  'chats.messages': route({
    method: 'GET',
    path: '/api/chats/:id/messages',
    group: 'chats',
    params: input({ id: chatId }),
    query: input({ before: messageId.optional() }),
    body: null,
    response: json(chatMessagesResponse),
  }),
  'chats.send': route({
    method: 'POST',
    path: '/api/chats/:id/messages',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    body: input({
      body: z.string().min(1).max(32768),
      agent: z.string().min(1).max(100).optional(),
      model: z.string().min(1).max(100).optional(),
      expected_version: expectedVersion,
      idempotency_key: z.string().min(1).max(100),
    }),
    response: json(sendChatResponse),
  }),
  'chats.deleteMessage': route({
    method: 'DELETE',
    path: '/api/chats/:id/messages/:messageId',
    group: 'chats',
    params: input({ id: chatId, messageId }),
    query: noInput,
    body: input({ expected_version: expectedVersion, idempotency_key: z.string().min(1).max(100) }),
    response: json(deleteChatMessageResponse),
  }),
  'chats.stop': route({
    method: 'POST',
    path: '/api/chats/:id/stop',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    body: input({ expected_version: expectedVersion, idempotency_key: z.string().min(1).max(100) }),
    response: json(stopChatResponse),
  }),
} as const;
