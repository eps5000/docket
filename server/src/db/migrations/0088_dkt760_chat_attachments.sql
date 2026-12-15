CREATE TABLE chat_attachments (
  id text PRIMARY KEY NOT NULL,
  chat_id text NOT NULL,
  message_id text REFERENCES chat_messages(id) ON DELETE SET NULL,
  recipient_agent text,
  name text NOT NULL,
  mime text NOT NULL,
  kind text NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  path text NOT NULL,
  created_at text NOT NULL
);--> statement-breakpoint
CREATE INDEX chat_attachments_message ON chat_attachments(message_id);--> statement-breakpoint
CREATE INDEX chat_attachments_chat ON chat_attachments(chat_id, created_at);
