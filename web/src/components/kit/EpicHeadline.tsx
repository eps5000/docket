import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { EpicHeadline as HeadlineData, EpicListHeadline } from '@docket/shared';
import { Chip } from './Chip';
import { Icon, type IconName } from './icons';
import './epic-headline.css';

type OwnerRow = HeadlineData['owner_rows'][number];

/** DKT-490 supplies these optional item-page entries; older servers send only counts. */
export type EpicHeadlineWithEntries = HeadlineData & {
  entries?: {
    later: OwnerRow[];
    problems: OwnerRow[];
    waiting_epics: { target: string; title: string }[];
  };
};

export interface EpicHeadlineProps {
  size: 'page' | 'tile' | 'row';
  headline: EpicHeadlineWithEntries | EpicListHeadline;
  /** DKT-492's planning links, supplied by the epic page when present. */
  documents?: ReactNode;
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

function Verdict({ headline }: { headline: EpicListHeadline }) {
  const style = verdictStyle[headline.verdict];
  return (
    <Chip kind={style.tone} icon={style.icon} className="epic-headline-verdict">
      {headline.verdict_word}
    </Chip>
  );
}

function OwnerRows({ rows }: { rows: OwnerRow[] }) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  return (
    <div className="epic-headline-owner-list">
      <ul aria-label="Needs you">
        {(all ? rows : rows.slice(0, 3)).map((row) => (
          <li key={`${row.target}:${row.action.href}`} data-testid="epic-owner-row">
            <span className="epic-headline-owner-text">
              <span className="mono muted">{row.target}</span> {row.text}
            </span>
            <a className="btn sm" href={row.action.href}>
              {row.action.label}
            </a>
          </li>
        ))}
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

function Counts({ headline }: { headline: EpicHeadlineWithEntries }) {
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
          <div className="epic-headline-count" key={kind}>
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
                    ).map((entry) => (
                      <li key={entry.target}>
                        <a href={`/items/${encodeURIComponent(entry.target)}`}>
                          <span className="mono">{entry.target}</span> {entry.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul>
                    {(entries as OwnerRow[]).map((entry) => (
                      <li key={`${entry.target}:${entry.action.href}`}>
                        <a href={entry.action.href}>{entry.text}</a>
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

/** One server-owned headline, shown at the three sizes in the approved prototype. */
export function EpicHeadline({ size, headline, documents }: EpicHeadlineProps) {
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
      <div className={`epic-headline epic-headline-${size}`} data-epic-headline data-size={size}>
        <Verdict headline={headline} />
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
    <div className="epic-headline epic-headline-page" data-epic-headline data-size="page">
      <section className="epic-headline-strip" aria-label="Where this epic stands">
        <Verdict headline={headline} />
        <div className="epic-headline-copy">
          <div className="epic-headline-sentence" data-epic-sentence>
            {headline.text}
          </div>
          {full.detail && <div className="epic-headline-detail">{full.detail}</div>}
        </div>
        {(full.action || documents) && (
          <div className="epic-headline-actions">
            {full.action && (
              <a className={`btn${full.action.primary ? ' primary' : ''}`} href={full.action.href}>
                {full.action.label}
              </a>
            )}
            {documents}
          </div>
        )}
      </section>
      <OwnerRows rows={full.owner_rows ?? []} />
      {full.counts && <Counts headline={full} />}
      <span className="sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </div>
  );
}
