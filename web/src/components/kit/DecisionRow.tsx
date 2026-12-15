import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { OwnerDecisionRead } from '@docket/shared';
import { formatDay, isoTitle } from '../../lib/format';
import { Button } from './Button';
import { Chip } from './Chip';
import { DecisionAuthorityBadge } from './Badges';
import { paths } from '../../lib/paths';

/**
 * One decision record (UI_SPEC §6.3.5). A shell: title, text (2 lines, then
 * *Show all* when it's longer), *Show reasoning* (the optional "why",
 * collapsed), scope chip, authority badge (never solid, so it
 * can't look like review approval), author and date, and the actions.
 * The decisions slice (US5) wires the actions to the API. A decision that
 * came from an answer the owner can still change has *Change* (DKT-668).
 */
export function DecisionRow({
  record,
  canAct,
  scopeLabel,
  onConfirm,
  onWithdraw,
  onSupersede,
  onGrant,
  onSetBuild,
  onChangeAnswer,
}: {
  record: OwnerDecisionRead;
  /** False for read-only places (an inherited record shown on a ticket may still act; the caller decides). */
  canAct: boolean;
  /** "Project", "◆ Epic name", "#label", "This item" (ticket Details, where records are inherited). */
  scopeLabel?: string;
  onConfirm?: () => void;
  onWithdraw?: (reason: string) => void;
  onSupersede?: () => void;
  onGrant?: () => void;
  onSetBuild?: (ticketId: string | null, kind: 'code' | 'agent_file') => void;
  /** Opens the questions window on the answer it came from. */
  onChangeAnswer?: (question: { id: string; item_id: string }) => void;
}) {
  const [more, setMore] = useState(false);
  const [why, setWhy] = useState(false);
  // *Show all* only when the 2-line clamp actually hides text.
  const textRef = useRef<HTMLDivElement>(null);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el && !more) setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [record.decision_md, more]);
  const whyId = useId();
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState('');
  const [editingBuild, setEditingBuild] = useState(false);
  const [buildingTicket, setBuildingTicket] = useState(record.building_ticket_id ?? '');
  const [buildKind, setBuildKind] = useState<'code' | 'agent_file'>(record.build_kind ?? 'code');
  const buildId = useId();
  const reasonId = useId();
  const inactive = record.status !== 'active';
  return (
    <div className={`decrow${inactive ? ' inactive' : ''}`} data-decision={record.id}>
      <div className="row wrap">
        <span className="dt">{record.title}</span>
        {scopeLabel && <Chip kind="neutral">{scopeLabel}</Chip>}
        <DecisionAuthorityBadge
          authority={record.authority}
          agent={record.authority === 'agent' ? record.author : undefined}
        />
        {record.chat_provenance && (
          <a className="src" href={paths.chatMessage(record.chat_provenance)}>
            From your chat message
          </a>
        )}
        {record.authority === 'owner' && (
          <span className="src">
            {record.source_event_seq == null
              ? 'Source unavailable'
              : `Source event ${record.source_event_seq} · v${record.version}`}
          </span>
        )}
        {inactive && (
          <Chip kind="neutral">
            {record.status === 'superseded'
              ? 'Superseded'
              : record.status === 'retired'
                ? 'Retired'
                : 'Withdrawn'}
          </Chip>
        )}
        <span className="src" style={{ marginLeft: 'auto' }} title={isoTitle(record.created_at)}>
          {record.author} · {formatDay(record.created_at)}
        </span>
      </div>
      <div ref={textRef} className={`dtext${more ? ' open' : ''}`}>
        {record.decision_md}
      </div>
      {record.building_ticket_id && (
        <p className="src">
          Built by {record.building_ticket_id} ·{' '}
          {record.build_state === 'retired'
            ? `Retired: ${record.retired_by ?? 'delivery observed'}`
            : (record.build_state?.replaceAll('_', ' ') ?? 'waiting')}
        </p>
      )}
      <div className="row wrap" style={{ gap: 4 }}>
        {(clamped || more) && (
          <Button variant="ghost" size="sm" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? 'Show less' : 'Show all'}
          </Button>
        )}
        {record.rationale_md && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={why}
            aria-controls={why ? whyId : undefined}
            onClick={() => setWhy(!why)}
          >
            {why ? 'Hide reasoning' : 'Show reasoning'}
          </Button>
        )}
        {canAct && (!inactive || record.status === 'retired') && !withdrawing && (
          <span className="row" style={{ marginLeft: 'auto', gap: 4 }}>
            {!inactive && record.question?.can_change && onChangeAnswer && (
              <Button
                size="sm"
                aria-label={`Change: ${record.title}`}
                onClick={() => onChangeAnswer(record.question!)}
              >
                Change
              </Button>
            )}
            {!inactive && record.authority === 'agent' && onConfirm && (
              <Button size="sm" onClick={onConfirm}>
                Confirm
              </Button>
            )}
            {!inactive &&
              record.authority === 'owner' &&
              record.source_event_seq != null &&
              onGrant && (
                <Button size="sm" onClick={onGrant}>
                  Prepare grant
                </Button>
              )}
            {!inactive && onSupersede && (
              <Button size="sm" onClick={onSupersede}>
                Supersede
              </Button>
            )}
            {onSetBuild && (
              <Button size="sm" variant="ghost" onClick={() => setEditingBuild(true)}>
                Building ticket
              </Button>
            )}
            {!inactive && onWithdraw && (
              <Button size="sm" variant="danger-text" onClick={() => setWithdrawing(true)}>
                Withdraw…
              </Button>
            )}
          </span>
        )}
      </div>
      {why && record.rationale_md && (
        <div className="src" id={whyId}>
          <b>Why:</b> {record.rationale_md}
        </div>
      )}
      {editingBuild && (
        <div className="row wrap">
          <label htmlFor={buildId}>Building ticket</label>
          <input
            id={buildId}
            className="input"
            value={buildingTicket}
            placeholder="DKT-123"
            onChange={(e) => setBuildingTicket(e.target.value)}
            autoFocus
          />
          <select
            className="input"
            aria-label="Build kind"
            value={buildKind}
            onChange={(e) => setBuildKind(e.target.value as 'code' | 'agent_file')}
          >
            <option value="code">Code</option>
            <option value="agent_file">Agent file</option>
          </select>
          <Button size="sm" onClick={() => setEditingBuild(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onSetBuild?.(buildingTicket.trim() || null, buildKind);
              setEditingBuild(false);
            }}
          >
            Save
          </Button>
        </div>
      )}
      {withdrawing && (
        <div className="row wrap">
          <label className="sr" htmlFor={reasonId}>
            Reason for withdrawing (optional)
          </label>
          <input
            id={reasonId}
            className="input grow"
            placeholder="Optional reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            autoFocus
          />
          <Button size="sm" onClick={() => setWithdrawing(false)}>
            Keep it
          </Button>
          <Button
            size="sm"
            variant="danger-text"
            onClick={() => {
              setWithdrawing(false);
              onWithdraw?.(reason.trim());
            }}
          >
            Withdraw
          </Button>
        </div>
      )}
    </div>
  );
}
