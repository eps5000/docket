import { NoticeDetail } from './NoticeDetail';
import { useInfiniteQuery, useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useEffect, useRef } from 'react';
import {
  NOTICE_ACTION_WORDS as actions,
  NOTICE_PAGE as w,
  NOTICE_KIND_WORDS,
  overviewNoticeWords,
  type NoticeRecord,
} from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { Button, Card, Chip, EmptyState, ErrorState } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { answer, canAcknowledge } from '../overview/NoticeLines';
import './notices.css';

function time(value: string) {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : w.unknown;
}
function duration(n: NoticeRecord) {
  if (n.ended_at === null) return w.running;
  const minutes = (Date.parse(n.ended_at) - Date.parse(n.started_at)) / 60000;
  if (!Number.isFinite(minutes) || minutes < 0) return w.unknown;
  const hours = Math.floor(minutes / 60);
  return (
    w.lasted +
    [
      hours ? hours + (hours === 1 ? w.hour : w.hours) : '',
      minutes % 60 || !hours ? (minutes % 60).toLocaleString() + w.minutes : '',
    ]
      .filter(Boolean)
      .join(' ')
  );
}

export function Notices() {
  const [params, setParams] = useSearchParams();
  const id = params.get('notice') ?? '';
  const list = useInfiniteQuery({
    queryKey: [...queryKeys.family('notices'), 'history', 'all'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiClient['notices.list']({ query: { scope: 'all', cursor: pageParam, limit: 50 } }),
    getNextPageParam: (p) => p.next_cursor,
  });
  const read = useQuery({
    queryKey: [...queryKeys.notice(id), 'history'],
    enabled: !!id,
    queryFn: () => apiClient['notices.read']({ params: { id }, query: { detail: 'history' } }),
  });
  const off = list.data?.pages[0]?.health?.state === 'off';
  const rows = new Map<string, NoticeRecord>();
  for (const page of list.data?.pages ?? [])
    for (const n of page.notices) if (!rows.has(n.id)) rows.set(n.id, n);
  const selected = read.data?.notice;
  if (!off && selected?.id === id && selected.version >= (rows.get(id)?.version ?? 0))
    rows.set(id, selected);
  const ordered = [...rows.values()].sort(
    (a, b) => b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id),
  );
  return (
    <div className="notice-history">
      <Link to={paths.overview()}>{w.back}</Link>
      <h1>{w.title}</h1>
      {list.isPending && <p role="status">{w.loading}</p>}
      {list.isError && <ErrorState error={list.error} />}
      {read.isError && <ErrorState error={read.error} />}
      {list.isSuccess && !rows.size && <EmptyState text={off ? w.off : w.empty} />}
      {ordered.map((n) => (
        <HistoryRow
          key={n.id}
          n={n}
          expanded={id === n.id}
          loading={read.isFetching && !selected}
          toggle={() => setParams(id === n.id ? {} : { notice: n.id })}
        />
      ))}
      {list.hasNextPage && (
        <Button disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
          {w.more}
        </Button>
      )}
    </div>
  );
}
function HistoryRow({
  n,
  expanded,
  loading,
  toggle,
}: {
  n: NoticeRecord;
  expanded: boolean;
  loading: boolean;
  toggle: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (expanded) button.current?.focus();
  }, [expanded]);
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: answer,
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.family('notices') }),
  });
  const title = n.kind === 'missing' ? w.missing : overviewNoticeWords(n, 'all').title;
  const cleared = n.kind === 'missing' && n.ended_at !== null;
  const acknowledged =
    !!n.acknowledged_by?.trim() && !!n.acknowledged_at && time(n.acknowledged_at) !== w.unknown;
  const untouched = n.acknowledged_by === null && n.acknowledged_at === null;
  return (
    <Card padded data-notice={n.id}>
      <div className="notice-summary">
        <Button ref={button} variant="ghost" aria-expanded={expanded} onClick={toggle}>
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <Chip kind={n.kind === 'expected' ? 'info' : n.kind === 'missing' ? 'neutral' : 'warn'}>
            {NOTICE_KIND_WORDS[n.kind]}
          </Chip>
          {title}
        </Button>
        <span>{time(n.started_at)}</span>
        <span>{duration(n)}</span>
        {n.bug_id === null ? (
          actions.noBug
        ) : n.bug_id.trim() ? (
          <Link to={paths.item(n.bug_id)}>{n.bug_id}</Link>
        ) : (
          w.unknown
        )}
        <span>
          {acknowledged
            ? w.ack +
              (n.acknowledged_by === 'owner' ? w.you : n.acknowledged_by) +
              ', ' +
              time(n.acknowledged_at!)
            : !untouched
              ? w.unknown
              : cleared
                ? actions.cleared
                : n.kind === 'missing'
                  ? w.running
                  : !canAcknowledge(n)
                    ? actions.notYet
                    : null}
          {(acknowledged || untouched) && canAcknowledge(n) && (
            <Button
              size="sm"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate({ notice: n, action: acknowledged ? 'undo' : 'acknowledge' })
              }
            >
              {acknowledged ? actions.undo : actions.acknowledge}
            </Button>
          )}
        </span>
      </div>
      {mutation.isError && <ErrorState error={mutation.error} />}
      {expanded && (loading ? <p role="status">{w.loading}</p> : <NoticeDetail n={n} />)}
      {expanded && !loading && n.kind !== 'missing' && (
        <div className="row" role="group" aria-label={actions.usefulPrompt}>
          {actions.usefulPrompt}
          {[true, false].map((useful) => (
            <Button
              key={String(useful)}
              size="sm"
              variant={n.useful === useful ? 'primary' : 'default'}
              aria-pressed={n.useful === useful}
              aria-disabled={mutation.isPending}
              onClick={() => {
                if (!mutation.isPending && n.useful !== useful)
                  mutation.mutate({ notice: n, action: useful });
              }}
            >
              {useful ? actions.useful : actions.notUseful}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}
