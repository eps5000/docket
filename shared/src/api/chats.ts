/** DKT-424 owner chat routes and stored record envelopes. */
import { z } from 'zod';
import { itemId, projectKey } from '../mcp/common.js';
import { expectedVersion, input, jsonResponse, noInput, ownerMutationOutput } from './common.js';
import { chatCardQuestionSchema } from '../questions.js';
import { json, route } from './route.js';

export const chatId = z.string().regex(/^ch_(?:a_[A-Z]{2,5}|e_[A-Z]{2,5}-[1-9][0-9]*)$/);
const attachmentId = z.string().regex(/^ca_[A-Za-z0-9]+$/);
const messageId = z.string().regex(/^cm_[A-Za-z0-9]+$/);
const optionalText = z.string().nullable();
/** Host-only claim result; owner text is additive and bounded (DKT-486). */
export const chatHostClaimResponse = z.object({
  id: z.string().regex(/^ct_[A-Za-z0-9]+$/),
  chat_id: chatId,
  project_key: projectKey,
  project_name: z.string(),
  repository: z.string().nullable(),
  main_branch: z.string(),
  scope: z.enum(['advisor', 'epic']),
  item_id: itemId.nullable(),
  role: z.string(),
  trigger: z.array(z.unknown()),
  owner_messages: z
    .array(
      z.object({
        id: messageId,
        body: z.string().max(32768),
        attachments: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              mime: z.string(),
              size: z.number(),
              kind: z.enum(['image', 'pdf', 'text']),
              available: z.boolean(),
            }),
          )
          .optional(),
        mentions: z
          .array(z.object({ kind: z.enum(['file', 'ticket', 'document']), id: z.string() }))
          .optional(),
      }),
    )
    .max(30)
    .optional(),
  agent: z.string(),
  model: optionalText,
  agent_session_id: optionalText,
  session_agent: optionalText,
  lease_until: z.string(),
  lease_token: z.string().regex(/^[a-f0-9]{64}$/),
  output_sequence: z.number().int().nonnegative(),
  access: z.enum(['full', 'read']),
});
/** Lease-gated host read of the server's retained PDF text rendition. */
export const chatPdfTextResponse = z.object({
  text: z
    .string()
    .max(256 * 1024)
    .nullable(),
  reason: z.string().max(160).nullable(),
});
/** Host claim output sequence from DKT-427. */
export type ChatHostClaimResume = Pick<z.infer<typeof chatHostClaimResponse>, 'output_sequence'>;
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
  wait_reason: optionalText.optional(),
  retry_turn_id: optionalText.optional(),
  totals_json: z.string(),
  cost_usd: z.number().nonnegative().nullable().optional(),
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
  attachments: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        mime: z.string(),
        size: z.number(),
        kind: z.enum(['image', 'pdf', 'text']),
      }),
    )
    .optional(),
  created_at: z.string(),
  turn_usage_json: optionalText.optional(),
  turn_cost_usd: z.number().nonnegative().nullable().optional(),
  turn_agent: optionalText.optional(),
  turn_model: optionalText.optional(),
  /** Additive metadata on reads; older servers omit it. */
  turn_role: optionalText.optional(),
  turn_trigger_json: optionalText.optional(),
  turn_first_agent_message_id: optionalText.optional(),
  turn_started_at: optionalText.optional(),
  turn_ended_at: optionalText.optional(),
  /** Additive metadata on reads; older servers omit it. */
  turn_state: z
    .enum(['queued', 'running', 'done', 'failed', 'interrupted', 'waiting'])
    .nullable()
    .optional(),
});
export const chatCardSchema = z.object({
  kind: z.enum(['decision', 'question', 'planning_form', 'owner_step', 'document', 'item', 'link']),
  record_id: z.string(),
  title: z.string(),
  href: z.string().startsWith('/'),
  source_message_id: messageId.nullable(),
  turn_id: z.string().startsWith('ct_'),
  event_seq: z.number().int().positive(),
  /** Live record state, so historical cards remain legible after their action disappears. */
  state: z.enum(['open', 'answered', 'withdrawn', 'active', 'superseded']).optional(),
  answer: z.string().nullable().optional(),
  /** DKT-306: the questions asked in one turn, on one card (optional; filled by DKT-660). */
  questions: z.array(chatCardQuestionSchema).optional(),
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
const page = {
  messages: z.array(chatMessageSchema).max(50),
  cards: z.array(chatCardSchema),
  cards_next_after: z.number().int().positive().nullable(),
  next_before: messageId.nullable(),
};
export const chatReadResponse = jsonResponse({ chat: chatSchema, ...page });
export const chatMessagesResponse = jsonResponse(page);
const mention = z.object({
  kind: z.enum(['file', 'ticket', 'document']),
  id: z.string().min(1).max(1000),
  token: z.string().min(1).max(1000).optional(),
});
const mentionSuggestion = mention.extend({ label: z.string(), description: z.string() });
export const chatMentionsResponse = jsonResponse({
  code_folder: z.boolean(),
  files: z.array(mentionSuggestion).max(5),
  tickets: z.array(mentionSuggestion).max(3),
  documents: z.array(mentionSuggestion).max(3),
});
export const sendChatResponse = ownerMutationOutput({
  chat: chatSchema,
  message: chatMessageSchema,
  turn: chatTurnSchema,
});
export const uploadChatAttachmentResponse = ownerMutationOutput({
  attachment: z.object({
    id: z.string(),
    name: z.string(),
    mime: z.string(),
    size: z.number(),
    kind: z.enum(['image', 'pdf', 'text']),
  }),
});
export const deleteChatMessageResponse = ownerMutationOutput({
  deleted: z.literal(true),
  message_id: messageId,
  attachments: z
    .array(
      z.object({
        id: attachmentId,
        name: z.string(),
        mime: z.string(),
        size: z.number(),
        kind: z.enum(['image', 'pdf', 'text']),
      }),
    )
    .optional(),
});
export const stopChatResponse = ownerMutationOutput({ turn: chatTurnSchema });
export const retryChatResponse = ownerMutationOutput({ turn: chatTurnSchema });
export const updateChatResponse = ownerMutationOutput({ chat: chatSchema });
const runnerSchema = z.object({
  version: z.string(),
  agents: z.array(
    z.object({
      name: z.string(),
      state: z.string(),
      reason: z.string().max(160).optional(),
      sign_in: z.string().max(160).optional(),
      version: z.string().nullable().optional(),
      starts: z.boolean().optional(),
      signed_in: z.boolean().nullable().optional(),
      project_key: projectKey.optional(),
    }),
  ),
  last_seen_at: z.string(),
});
export const chatStatusResponse = jsonResponse({
  chat: chatSchema,
  unread_count: z.number().int().nonnegative(),
  latest_agent_message_id: messageId.nullable(),
  runner: runnerSchema.nullable(),
  default_agent: optionalText,
});
export const chatSettingsSchema = z.object({
  agent: optionalText,
  model: optionalText,
  fallback: z.array(z.string().min(1).max(100)).max(10),
  custom_agents: z.array(
    z.object({ name: z.string(), command: z.string(), args: z.array(z.string()) }),
  ),
  on_usage_limit: z.enum(['next', 'wait']),
  access: z.enum(['full', 'read_docket']),
  wakes_per_hour: z.number().int().min(0).max(168),
  version: z.number().int().min(0),
});
const credentialFlag =
  /^-{1,2}(?:[a-z0-9]+[-_])*(?:api[-_]?key|access[-_]?key|private[-_]?key|token|secret|password|credential)(?:$|[=:]|[-_](?:file|path|value)(?:$|[=:]))/i;
const shellInterpreter =
  /(?:^|[\\/\s])(?:pwsh|powershell(?:_ise)?|cmd|command|bash|sh|zsh|dash|ksh|fish|ash|busybox|wsl|cscript|wscript|mshta)(?:\.(?:exe|cmd|bat|com))?(?=$|\s)/i;
const shellCommandFlag = /^(?:-c|-lc|-ec|-command|-encodedcommand|--command|--exec|\/c|\/k)$/i;
export function safeAcpCommand(value: string): boolean {
  return (
    !/[\r\n\0]/.test(value) &&
    !credentialFlag.test(value) &&
    !/(?:--|\b)(?:api[-_]?key|token|secret|password|credential)\s*(?:=|:)/i.test(value) &&
    !shellInterpreter.test(value) &&
    !shellCommandFlag.test(value)
  );
}
export const customChatAgentSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  command: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
      safeAcpCommand,
      'Shell interpreters and credentials are not allowed in an ACP command.',
    ),
  args: z
    .array(
      z
        .string()
        .max(500)
        .refine(
          safeAcpCommand,
          'Shell interpreters and credentials are not allowed in ACP arguments.',
        ),
    )
    .max(20),
});
export const chatSettingsResponse = jsonResponse({
  settings: chatSettingsSchema,
  runner: runnerSchema.nullable(),
});
export const saveChatSettingsResponse = ownerMutationOutput({ settings: chatSettingsSchema });
export const chatWeeklyCostResponse = jsonResponse({
  weeks: z.array(
    z.object({
      week_start: z.string(),
      advisor_usd: z.number().nullable(),
      epic_usd: z.number().nullable(),
      turns: z.number().int().nonnegative(),
      estimated_usd: z.number().nullable(),
    }),
  ),
});
export const advisorMemoryResponse = jsonResponse({
  content_md: z.string(),
  version_no: z.number().int().nonnegative(),
  document_version_id: z.string().nullable(),
});
export const saveAdvisorMemoryResponse = ownerMutationOutput({
  content_md: z.string(),
  version_no: z.number().int().positive(),
  document_version_id: z.string(),
});

export const chatsRoutes = {
  'advisorMemory.get': route({
    method: 'GET',
    path: '/api/projects/:key/documents/advisor-memory.md',
    group: 'chats',
    params: input({ key: projectKey }),
    query: noInput,
    body: null,
    response: json(advisorMemoryResponse),
  }),
  'advisorMemory.save': route({
    method: 'PUT',
    path: '/api/projects/:key/documents/advisor-memory.md',
    group: 'chats',
    params: input({ key: projectKey }),
    query: noInput,
    body: input({
      content_md: z.string().max(262144),
      expected_version: expectedVersion,
      idempotency_key: z.string().min(1).max(100),
    }),
    response: json(saveAdvisorMemoryResponse),
  }),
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
    query: input({
      before: messageId.optional(),
      cards_after: z.coerce.number().int().positive().optional(),
    }),
    body: null,
    response: json(chatMessagesResponse),
  }),
  'chats.status': route({
    method: 'GET',
    path: '/api/chats/:id/status',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    body: null,
    response: json(chatStatusResponse),
  }),
  'chats.mentions': route({
    method: 'GET',
    path: '/api/chats/:id/mentions',
    group: 'chats',
    params: input({ id: chatId }),
    query: input({ q: z.string().max(100).optional() }),
    body: null,
    response: json(chatMentionsResponse),
  }),
  'chats.selectAgent': route({
    method: 'PUT',
    path: '/api/chats/:id/agent',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    body: input({
      agent: z.string().min(1).max(100),
      expected_version: expectedVersion,
      idempotency_key: z.string().min(1).max(100),
    }),
    response: json(updateChatResponse),
  }),
  'chats.markRead': route({
    method: 'POST',
    path: '/api/chats/:id/read',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    body: input({
      message_id: messageId,
      expected_version: expectedVersion,
      idempotency_key: z.string().min(1).max(100),
    }),
    response: json(updateChatResponse),
  }),
  'chats.uploadAttachment': route({
    method: 'POST',
    path: '/api/chats/:id/attachments',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    bodyKind: 'multipart',
    body: input({ file: z.any().optional() }),
    response: json(uploadChatAttachmentResponse),
  }),
  'chats.attachmentContent': route({
    method: 'GET',
    path: '/api/chats/:id/attachments/:attachmentId/content',
    group: 'chats',
    params: input({ id: chatId, attachmentId }),
    query: noInput,
    body: null,
    response: { kind: 'file' },
  }),
  'chats.send': route({
    method: 'POST',
    path: '/api/chats/:id/messages',
    group: 'chats',
    params: input({ id: chatId }),
    query: noInput,
    body: input({
      body: z.string().max(32768),
      attachment_ids: z.array(z.string().startsWith('ca_')).max(10).optional(),
      agent: z.string().min(1).max(100).optional(),
      model: z.string().min(1).max(100).optional(),
      mentions: z.array(mention).max(20).optional(),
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
  'chats.retry': route({
    method: 'POST',
    path: '/api/chats/:id/turns/:turn/retry',
    group: 'chats',
    params: input({ id: chatId, turn: z.string().startsWith('ct_') }),
    query: noInput,
    body: input({ expected_version: expectedVersion, idempotency_key: z.string().min(1).max(100) }),
    response: json(retryChatResponse),
  }),
  'chats.settings': route({
    method: 'GET',
    path: '/api/projects/:key/chat-settings',
    group: 'chats',
    params: input({ key: projectKey }),
    query: noInput,
    body: null,
    response: json(chatSettingsResponse),
  }),
  'chats.weeklyCost': route({
    method: 'GET',
    path: '/api/projects/:key/chats/cost',
    group: 'chats',
    params: input({ key: projectKey }),
    query: noInput,
    body: null,
    response: json(chatWeeklyCostResponse),
  }),
  'chats.saveSettings': route({
    method: 'PUT',
    path: '/api/projects/:key/chat-settings',
    group: 'chats',
    params: input({ key: projectKey }),
    query: noInput,
    body: input({
      agent: optionalText,
      model: optionalText,
      fallback: z.array(z.string().min(1).max(100)).max(10),
      custom_agents: z.array(customChatAgentSchema).max(10).optional(),
      on_usage_limit: z.enum(['next', 'wait']).optional(),
      access: z.enum(['full', 'read_docket']),
      wakes_per_hour: z.number().int().min(0).max(168),
      expected_version: expectedVersion,
      idempotency_key: z.string().min(1).max(100),
    }),
    response: json(saveChatSettingsResponse),
  }),
} as const;
