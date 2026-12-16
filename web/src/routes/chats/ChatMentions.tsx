import { useQuery } from '@tanstack/react-query';
import {
  ComposerPrimitive,
  unstable_useMentionAdapter,
  type DirectiveFormatter,
  type TriggerItem,
} from '@assistant-ui/react';
import { useCallback, useMemo } from 'react';
import { isSensitiveChatFileName } from '@docket/shared';
import { apiClient } from '../../app/queryClient';

export type MentionRef = { kind: 'file' | 'ticket' | 'document'; id: string; token: string };
const groups = [
  { key: 'files', title: 'Files', kind: 'file' },
  { key: 'tickets', title: 'Tickets', kind: 'ticket' },
  { key: 'documents', title: 'Documents', kind: 'document' },
] as const;

const mentionFormatter: DirectiveFormatter = {
  serialize: (item) => `@${item.type === 'file' ? item.id : item.label}`,
  parse: (text) => [{ kind: 'text', text }],
};

export function ChatMentions({
  chatId,
  query,
  forcedCursor,
  onInserted,
}: {
  chatId: string;
  query: string | null;
  forcedCursor: number | null;
  onInserted: (mention: MentionRef) => void;
}) {
  const suggestions = useQuery({
    queryKey: ['chat-mentions', chatId, query],
    queryFn: () =>
      apiClient['chats.mentions']({ params: { id: chatId }, query: { q: query ?? '' } }),
    enabled: query !== null,
    staleTime: 10_000,
    refetchInterval: query !== null ? 10_000 : false,
  });
  const data = suggestions.data;
  const items = useMemo(
    () =>
      groups.flatMap((group) =>
        (data?.[group.key] ?? [])
          .filter(
            (item) => group.kind !== 'file' || !item.id.split('/').some(isSensitiveChatFileName),
          )
          .map((item) => ({
            id: item.id,
            type: group.kind,
            label: item.label,
            description: item.description,
          })),
      ),
    [data],
  );
  const inserted = useCallback(
    (item: TriggerItem) => {
      if (item.type === 'file' || item.type === 'ticket' || item.type === 'document')
        onInserted({ kind: item.type, id: item.id, token: mentionFormatter.serialize(item) });
    },
    [onInserted],
  );
  const mention = unstable_useMentionAdapter({
    items,
    formatter: mentionFormatter,
    onInserted: inserted,
    includeModelContextTools: false,
  });
  const adapter = useMemo(
    () => ({
      ...mention.adapter,
      search: (needle: string) => {
        const matches = mention.adapter.search?.(needle) ?? [];
        return groups.flatMap((group) =>
          matches
            .filter((item) => item.type === group.kind)
            .slice(0, group.kind === 'file' ? 5 : 3),
        );
      },
    }),
    [mention.adapter],
  );
  return (
    <ComposerPrimitive.TriggerPopover
      char="@"
      matcher={(value, _char, cursor) => {
        const position = forcedCursor ?? cursor;
        const before = value.slice(0, position);
        const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
        return match
          ? { query: match[1]!, offset: position - match[1]!.length - 1, endOffset: position }
          : null;
      }}
      adapter={adapter}
      isLoading={suggestions.isFetching}
      aria-label="Files, tickets and documents"
      className="chat-mention-popover"
    >
      <ComposerPrimitive.TriggerPopover.Directive {...mention.directive} />
      <ComposerPrimitive.TriggerPopoverItems>
        {(visible) => (
          <>
            {visible.length
              ? groups.map((group) => {
                  const options = visible.filter((item) => item.type === group.kind);
                  if (!options.length) return null;
                  return (
                    <div role="group" aria-label={group.title} key={group.key}>
                      <h3 role="presentation">{group.title}</h3>
                      {options.map((item) => (
                        <ComposerPrimitive.TriggerPopoverItem
                          key={`${item.type}:${item.id}`}
                          item={item}
                          index={visible.indexOf(item)}
                          className="chat-mention-option"
                        >
                          <b>{item.label}</b>
                          <span>{item.description}</span>
                        </ComposerPrimitive.TriggerPopoverItem>
                      ))}
                    </div>
                  );
                })
              : !suggestions.isFetching && (
                  <p role="option" aria-disabled="true">
                    Nothing matches “{query ?? ''}”. Files that can hold passwords or keys are never
                    listed.
                  </p>
                )}
            {data && !data.code_folder && (
              <p className="chat-mention-no-folder">
                Files will appear when this chat’s code folder is ready.
              </p>
            )}
          </>
        )}
      </ComposerPrimitive.TriggerPopoverItems>
    </ComposerPrimitive.TriggerPopover>
  );
}
