import { useId, type ReactNode } from 'react';
import type { QuestionEntryItem, QuestionReach } from '@docket/shared';
import { Callout } from '../../components/kit';
import { ruleWhere, useProjectName } from './ReachLine';
import './rule.css';

type Rule = NonNullable<QuestionEntryItem['rule']>;

const epics = (n: number) => (n === 1 ? '1 epic' : `${n} epics`);

function Replaces({ replaces }: { replaces: Rule['replaces'] }) {
  if (!replaces) return <>No earlier decision. The rule is new.</>;
  return replaces.kind === 'decision' ? (
    <>“{replaces.text}”</>
  ) : (
    <>“{replaces.text}”, a rule that is still being asked</>
  );
}

/**
 * A question that sets a rule (DKT-653; UI_SPEC §6.3, questions window). It wraps the question
 * and its choices, so the rule comes first: the rule in one sentence, the open
 * epics it affects (Docket works them out) and what it replaces. After the
 * choices the owner can limit the answer to this epic, where Docket offers it;
 * then it sets no rule. Nothing is picked for the owner: the step starts
 * without a choice (`stepDraft.ts`).
 */
export function RuleStep({
  rule,
  affected,
  replaces,
  picked,
  onPick,
  reach,
  offered = false,
  children,
}: {
  rule: Rule['text'];
  affected: Rule['affected'];
  replaces: Rule['replaces'];
  /** `epic`: the owner limited the answer to this epic. The step saves it as `reach`. */
  picked: 'epic' | null;
  onPick: (reach: 'epic' | null) => void;
  /** The question's reach: a project or every project. */
  reach?: QuestionReach | null;
  /** *Only this epic* can be saved (`can.answer` and `can.only_epic`); otherwise it isn't shown. */
  offered?: boolean;
  children: ReactNode;
}) {
  const group = useId();
  const wide: 'project' | 'all' = reach === 'all' ? 'all' : 'project';
  // A project's rule affects only that project's epics.
  const project = useProjectName(wide === 'project' ? (affected[0]?.project ?? null) : null);
  const where = ruleWhere(wide, project);
  // Also an answer saved for this epic, opened again.
  const narrowed = picked === 'epic';
  return (
    <div className={narrowed ? 'qw-rule-step narrowed' : 'qw-rule-step'}>
      {narrowed ? (
        <Callout className="qw-notice qw-limited">
          <b>You limited this to this epic</b>
          <p>It sets no rule. Other epics keep what they do today.</p>
        </Callout>
      ) : (
        <Callout className="qw-notice qw-rule">
          <b>This sets a rule for {where}</b>
          <p>
            <b>The rule:</b> {rule}
          </p>
          <p>
            <b>It affects:</b>
          </p>
          <ul>
            <li>
              {affected.length === 0
                ? 'No epic is being planned or built now.'
                : `${epics(affected.length)} being planned or built now: ${affected
                    .map((epic) => `${epic.item_id} ${epic.title}`)
                    .join(', ')}`}
            </li>
            <li>
              Every later ticket in {wide === 'all' ? 'every project' : (project ?? 'this project')}
            </li>
          </ul>
          <p>
            <b>It replaces:</b> <Replaces replaces={replaces} />
          </p>
        </Callout>
      )}
      {children}
      {offered && (
        <fieldset className="q-options qw-reach">
          <legend className="q-head">How far should your answer reach?</legend>
          <div className="qw-reach-choices">
            {(
              [
                [
                  null,
                  wide === 'all' ? 'Every project' : `Everything in ${project ?? 'this project'}`,
                ],
                ['epic', 'Only this epic'],
              ] as const
            ).map(([value, label]) => {
              const checked = (picked === 'epic') === (value === 'epic');
              return (
                <label key={label} className={checked ? 'q-option on' : 'q-option'}>
                  <input
                    type="radio"
                    name={group}
                    checked={checked}
                    onChange={() => onPick(value)}
                  />
                  <span className="q-option-body">{label}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}
