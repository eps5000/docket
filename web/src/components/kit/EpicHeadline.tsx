import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { EpicHeadline as HeadlineData, EpicListHeadline } from '@docket/shared';
import { Chip } from './Chip';
import { Icon, type IconName } from './icons';
import './epic-headline.css';

type OwnerRow = HeadlineData['owner_rows'][number];

/** DKT-490 supplies these optional item-page entries; older servers send only counts. */
export type EpicHeadlineWithEntries = Omit<HeadlineData, 'entries'> & {
  entries?: {
    later: OwnerRow[];
    problems: { target: string; title: string; text: string }[];
    waiting_epics: { target: string; title: string }[];
  };
};

export interface EpicHeadlineProps {
  size: 'page' | 'tile' | 'row';
  headline: EpicHeadlineWithEntries | EpicListHeadline;
  /** The current epic ID keeps its own count entries as plain text. */
  epicId?: string;
  /** Work List stacks the sentence; Roadmap places it beside the verdict. */
  layout?: 'inline';
  /** DKT-492's planning links, supplied by the epic page when present. */
  documents?: ReactNode;
  /** Execute an action on this page while retaining the server's label and style. */
  onAction?: () => void;
  actionBusy?: boolean;
  /** A page can keep selected owner-row actions on the current page. */
  rowAction?: (row: OwnerRow) => (() => void) | undefined;
}

const verdictStyle: Record<
  EpicListHeadline['verdict'],
  { icon: IconName; tone: 'warn' | 'bad' | 'neutral' | 'info' | 'ok' }
> = {
  needs_you: { icon: 'attention', tone: 'warn' },
  stuck: { icon: 'warning', tone: 'bad' },
  waiting: { icon: 'clock', tone: 'neutral' },
  agents_on_it: { icon: 'agents', tone: 'info' },
  not_started: { icon: 'stale', tone: 'neutral' },
  done: { icon: 'check', tone: 'ok' },
};

function Verdict({ headline, compact = false }: { headline: EpicListHeadline; compact?: boolean }) {
  const style =
    'state' in headline && headline.state === 'canceled'
      ? { icon: 'stale' as const, tone: 'neutral' as const }
      : verdictStyle[headline.verdict];
  if (compact)
    return (
      <span className={`epic-headline-verdict epic-headline-verdict-${style.tone}`}>
        <Icon name={style.icon} small />
        {headline.verdict_word}
      </span>
    );
  return (
    <Chip
      kind={style.tone}
      icon={style.icon}
      className={`epic-headline-verdict epic-headline-verdict-${style.tone}`}
    >
      {headline.verdict_word}
    </Chip>
  );
}

function OwnerRows({
  rows,
  rowAction,
  actionBusy = false,
}: {
  rows: OwnerRow[];
  rowAction?: (row: OwnerRow) => (() => void) | undefined;
  actionBusy?: boolean;
}) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  return (
    <div className="epic-headline-owner-list">
      <ul aria-label="Needs you">
        {(all ? rows : rows.slice(0, 3)).map((row, index) => {
          const onAction = rowAction?.(row);
          return (
            <li key={`${row.target}:${row.action.href}:${index}`} data-testid="epic-owner-row">
              <span className="epic-headline-owner-text">
                <span className="mono muted">{row.target}</span> {row.text}
              </span>
              {onAction ? (
                <button
                  type="button"
                  className={`btn sm${index === 0 ? ' primary' : ''}`}
                  aria-disabled={actionBusy}
                  onClick={() => {
                    if (!actionBusy) onAction();
                  }}
                >
                  {row.action.label}
                </button>
              ) : (
                <a className={`btn sm${index === 0 ? ' primary' : ''}`} href={row.action.href}>
                  {row.action.label}
                </a>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > 3 && !all && (
        <button
          className="btn sm ghost"
          type="button"
          onClick={() => setAll(true)}
          aria-expanded="false"
        >
          Show all
        </button>
      )}
    </div>
  );
}

type CountKind = keyof HeadlineData['counts'];
const countOrder: CountKind[] = ['later', 'problems', 'waiting_epics'];

function countLabel(kind: CountKind, count: number) {
  switch (kind) {
    case 'later':
      return `${count} ${count === 1 ? 'thing' : 'things'} for you later`;
    case 'problems':
      return `${count} ${count === 1 ? 'problem' : 'problems'} agents are handling`;
    case 'waiting_epics':
      return `${count} ${count === 1 ? 'epic waits' : 'epics wait'} for this`;
  }
}

function Counts({ headline, epicId }: { headline: EpicHeadlineWithEntries; epicId?: string }) {
  const [open, setOpen] = useState<CountKind | null>(null);
  const id = useId();
  return (
    <div className="epic-headline-counts">
      {countOrder.map((kind) => {
        const count = headline.counts[kind];
        if (count === 0) return null;
        const entries = headline.entries?.[kind];
        const label = countLabel(kind, count);
        if (!entries)
          return (
            <span className="epic-headline-count-plain" key={kind}>
              {label}
            </span>
          );
        const expanded = open === kind;
        const panelId = `${id}-${kind}`;
        return (
          <div className="epic-headline-count" key={kind} data-open={expanded}>
            <button
              className="epic-headline-count-button"
              type="button"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setOpen(expanded ? null : kind)}
            >
              {label} <Icon name="chev" small />
            </button>
            {expanded && (
              <div className="epic-headline-count-panel" id={panelId}>
                {kind === 'waiting_epics' ? (
                  <ul>
                    {(
                      entries as NonNullable<EpicHeadlineWithEntries['entries']>['waiting_epics']
                    ).map((entry, index) => (
                      <li key={`${entry.target}:${index}`}>
                        <CountTarget target={entry.target} epicId={epicId} />
                        {entry.title}
                      </li>
                    ))}
                  </ul>
                ) : kind === 'problems' ? (
                  <ul>
                    {(entries as NonNullable<EpicHeadlineWithEntries['entries']>['problems']).map(
                      (entry, index) => (
                        <li key={`${entry.target}:${index}`}>
                          <CountTarget target={entry.target} epicId={epicId} />
                          <strong>{entry.title}</strong> {entry.text}
                        </li>
                      ),
                    )}
                  </ul>
                ) : (
                  <ul>
                    {(entries as OwnerRow[]).map((entry, index) => (
                      <li key={`${entry.target}:${entry.action.href}:${index}`}>
                        <CountTarget target={entry.target} epicId={epicId} />
                        {entry.text}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function CountTarget({ target, epicId }: { target: string; epicId?: string }) {
  if (target === epicId) return null;
  return (
    <>
      <a className="mono epic-headline-count-target" href={`/items/${encodeURIComponent(target)}`}>
        {target}
      </a>{' '}
    </>
  );
}

/** One server-owned headline, shown at the three sizes in the approved prototype. */
export function EpicHeadline({
  size,
  headline,
  documents,
  epicId,
  layout,
  onAction,
  actionBusy = false,
  rowAction,
}: EpicHeadlineProps) {
  const previousSentence = useRef(headline.text);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (previousSentence.current !== headline.text) {
      previousSentence.current = headline.text;
      setAnnouncement(headline.text);
    }
  }, [headline.text]);

  if (size !== 'page') {
    return (
      <div
        className={`epic-headline epic-headline-${size}${size === 'row' && layout === 'inline' ? ' epic-headline-row-inline' : ''}`}
        data-epic-headline
        data-size={size}
      >
        <Verdict headline={headline} compact />
        <span
          className="epic-headline-sentence"
          data-epic-sentence
          title={headline.text}
          tabIndex={size === 'tile' ? 0 : undefined}
        >
          {headline.text}
        </span>
      </div>
    );
  }

  const full = headline as EpicHeadlineWithEntries;
  return (
    <div
      className="epic-headline epic-headline-page"
      data-epic-headline
      data-size="page"
      tabIndex={-1}
    >
      <section
        className="epic-headline-strip"
        data-verdict={
          'state' in headline && headline.state === 'canceled' ? 'canceled' : headline.verdict
        }
        aria-label="Where this epic stands"
      >
        <Verdict headline={headline} />
        <div className="epic-headline-copy">
          <div className="epic-headline-sentence" data-epic-sentence>
            {headline.text}
          </div>
          {full.detail && <div className="epic-headline-detail">{full.detail}</div>}
          {documents && <div className="epic-headline-documents">{documents}</div>}
        </div>
        {full.action && (
          <div className="epic-headline-actions">
            {onAction ? (
              <button
                type="button"
                className={`btn${full.action.primary ? ' primary' : ''}`}
                aria-disabled={actionBusy}
                onClick={() => {
                  if (!actionBusy) onAction();
                }}
              >
                {full.action.label}
              </button>
            ) : (
              <a className={`btn${full.action.primary ? ' primary' : ''}`} href={full.action.href}>
                {full.action.label}
              </a>
            )}
          </div>
        )}
      </section>
      <OwnerRows rows={full.owner_rows ?? []} rowAction={rowAction} actionBusy={actionBusy} />
      {full.counts && <Counts headline={full} epicId={epicId} />}
      <span className="sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </div>
  );
}
