/**
 * Tickets added to an epic after it started (owner decision 62; UI_SPEC
 * §6.2.5, §6.3): "Added since it started: 3 tickets · 2 untriaged" on the
 * epic card, and on the epic page with each ticket linked, its status, and
 * "untriaged" while it is still in Inbox. Always words.
 *
 * DKT-60 (FR-306, FR-401, FR-405; UI_SPEC §6.3): on the epic page each ticket
 * also shows its mid-flight reason, or "no reason yet" in warning text, with
 * the note as its title; a self-readied ticket not yet acknowledged adds
 * "readied by its creator" and *Acknowledge*; the line ends "· N without a
 * reason, holding the Release" while any has none.
 */
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  STATUS_LABELS,
  midflightReasonWords,
  midflightText,
  type EpicMidflight,
  type MidflightTicket,
  type Status,
} from '@docket/shared';
import { paths } from '../../lib/paths';

const statusWord = (s: string) => STATUS_LABELS[s as Status] ?? s;

/** On an epic card, which is one link: the tickets are its tooltip, never links. */
export function EpicMidflightNote({ midflight }: { midflight: EpicMidflight }) {
  return (
    <span
      className={`src epicmid${midflight.untriaged > 0 ? ' untriaged' : ''}`}
      data-epic-midflight={midflight.untriaged}
      title={midflight.added
        .map((t) => `${t.id} ${t.title}${t.untriaged ? ' (untriaged)' : ''}`)
        .join('\n')}
    >
      <span aria-hidden="true">+</span> {midflightText(midflight)}
    </span>
  );
}

/** "planning miss" (its note as the title), or "no reason yet" in warning text. */
function Reason({ t }: { t: MidflightTicket }) {
  if (!t.reason)
    return (
      <span className="midreason none" data-midflight-reason="">
        no reason yet
      </span>
    );
  return (
    <span
      className="midreason"
      data-midflight-reason={t.reason}
      title={`${t.reason_default ? 'Default until the producer confirms it. ' : ''}${t.note ?? ''}`}
    >
      {midflightReasonWords(t.reason)}
    </span>
  );
}

/**
 * On the epic page: each added ticket is a link, with its status or
 * "untriaged" and its reason. `acknowledge` renders the owner's button for a
 * self-readied ticket (the item page passes it; the kit stays free of API calls).
 */
export function EpicMidflightLine({
  midflight,
  acknowledge,
}: {
  midflight: EpicMidflight;
  acknowledge?: (t: MidflightTicket) => ReactNode;
}) {
  const unclassified = midflight.unclassified ?? 0;
  return (
    <div
      className={`src epicmid-line${midflight.untriaged > 0 ? ' untriaged' : ''}`}
      data-epic-midflight={midflight.untriaged}
    >
      <span aria-hidden="true">+</span> {midflightText(midflight)}:{' '}
      {midflight.added.map((t, i) => (
        <Fragment key={t.id}>
          {i > 0 && ', '}
          <Link className="mono" to={paths.item(t.id)} title={t.title}>
            {t.id}
          </Link>{' '}
          ({t.untriaged ? <b>untriaged</b> : statusWord(t.status)} · <Reason t={t} />)
          {t.self_readied && (
            <span data-self-readied={t.id}> · readied by its creator {acknowledge?.(t)}</span>
          )}
        </Fragment>
      ))}
      {unclassified > 0 && (
        <span className="midreason none" data-midflight-unclassified={unclassified}>
          {' '}
          · {unclassified} without a reason, holding the Release
        </span>
      )}
    </div>
  );
}
