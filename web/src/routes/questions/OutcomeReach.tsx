import { isAgreedRule, outcomeList, type OutcomeEntry, type QuestionReach } from '@docket/shared';
import { Chip } from '../../components/kit';
import { formatClock, isoTitle } from '../../lib/format';
import { ruleWhere, useProjectName } from './ReachLine';
import './outcomes.css';
import './rule.css';

/** The project an item belongs to: its ID without the number. */
const projectOf = (itemId: string) => itemId.slice(0, itemId.lastIndexOf('-'));

/**
 * Where one outcome applies (DKT-648; UI_SPEC §6.3): the epic, or one ticket. A rule
 * the owner agreed to in its own question says how far it reaches. It stands at each
 * outcome to confirm, in the answer dialog, the window and the chat card, and on
 * DKT-439's document page.
 */
export function OutcomeReach({
  entry,
  itemId,
}: {
  /** Null reach: the old form, one text, which applies to the epic (FR-034). */
  entry: { text: string; reach: QuestionReach | null; ticket_id?: string | null };
  /** The epic that asks, for the project's name of a rule. */
  itemId?: string;
}) {
  const project = useProjectName(entry.reach === 'project' && itemId ? projectOf(itemId) : null);
  if (entry.reach === 'project' || entry.reach === 'all')
    return <Chip className="qw-rule-chip">Rule for {ruleWhere(entry.reach, project)}</Chip>;
  if (entry.reach === 'ticket' && entry.ticket_id)
    return <Chip>Applies to {entry.ticket_id} only</Chip>;
  return <Chip>Applies to this epic only</Chip>;
}

/** What changed at an outcome since it was asked: it can't be confirmed as it is. */
function Changed({ entry }: { entry: OutcomeEntry }) {
  if (!entry.changed) return null;
  return (
    <span className="q-outcome-note q-outcome-changed">
      <strong>Changed since you were asked:</strong> {entry.changed}
    </span>
  );
}

const reachOf = (entry: OutcomeEntry) => ({
  text: entry.text,
  reach: entry.reach,
  ticket_id: entry.ticket ?? null,
});

/**
 * The outcomes the owner confirms, each with where it applies, and below them, apart,
 * the rules already agreed to on the way (FR-004). The old form is one text for the
 * epic, shown as it was written. An outcome whose reach changed since it was asked
 * says what changed, with its reach now.
 */
export function OutcomesToConfirm({
  outcomes,
  itemId,
  Heading = 'h3',
}: {
  outcomes: string | readonly OutcomeEntry[];
  itemId: string;
  /** The chat card has no headings of its own. */
  Heading?: 'h3' | 'p';
}) {
  const head = Heading === 'h3' ? 'q-head' : 'q-head q-head-plain';
  if (typeof outcomes === 'string')
    return (
      <>
        <Heading className={head}>Outcomes to confirm</Heading>
        <p className="q-text q-outcome-text">{outcomes}</p>
        <p className="q-outcome-reach">
          <OutcomeReach entry={{ text: outcomes, reach: null }} />
        </p>
      </>
    );
  const list = outcomeList(outcomes);
  const rules = list.filter(isAgreedRule);
  return (
    <>
      <Heading className={head}>Outcomes to confirm</Heading>
      <ol className="q-text q-outcomes">
        {list
          .filter((entry) => !isAgreedRule(entry))
          .map((entry, i) => (
            <li key={i}>
              {entry.text} <OutcomeReach entry={reachOf(entry)} itemId={itemId} />
              <Changed entry={entry} />
            </li>
          ))}
      </ol>
      {rules.length > 0 && (
        <>
          <Heading className={head}>Rules you already agreed to on the way</Heading>
          <ul className="q-text q-outcomes q-agreed-rules">
            {rules.map((entry, i) => (
              <li key={i}>
                {entry.text} <OutcomeReach entry={reachOf(entry)} itemId={itemId} />
                <span className="q-outcome-note">
                  You decided this in its own question
                  {entry.decided_at && (
                    <>
                      {' '}
                      at{' '}
                      <time dateTime={entry.decided_at} title={isoTitle(entry.decided_at)}>
                        {formatClock(entry.decided_at)}
                      </time>
                    </>
                  )}
                  . Confirming the outcomes doesn’t change it.
                </span>
                <Changed entry={entry} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
