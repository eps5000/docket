import { useId, type KeyboardEvent, type RefObject } from 'react';
import {
  GRANT_ROLE,
  QUESTION_FORM,
  TEXT_LIMITS,
  grantProposalFields,
  type GrantProposalFields,
  type PlanningDocumentLink,
  type QuestionEntryItem,
  type QuestionForm,
} from '@docket/shared';
import { Button } from '../../components/kit';
import { paths } from '../../lib/paths';
import { formatClock, isoTitle } from '../../lib/format';
import { HelpLink } from '../../help/HelpLink';
import { OutcomesToConfirm } from '../questions/OutcomeReach';
import {
  OUTCOMES_CHANGED,
  SUGGESTED,
  suggestedOption,
  unavailableOption,
} from '../questions/outcomesChanged';
import { ReachLine } from '../questions/ReachLine';
import { PlanningDocumentLinks } from './PlanningDocumentLinks';
import './question-answer.css';

/** "Something else" in the option group: never a real option's label, because it isn't text. */
export const OTHER = Symbol('something else');
export type Picked = string | typeof OTHER;

export interface Draft {
  /** Null: nothing is picked yet. Today's dialog has that only after the window kept it so. */
  picked: Picked | null;
  note: string;
  other: string;
}

export const recommendedOption = (form: QuestionForm) =>
  form.options.find((o) => o.recommended) ?? form.options[0]!;

/** The fields of an answer, as both answer routes take them; or what is still missing. */
export type AnswerFields =
  { text: string } | { option: string; note?: string; grant?: GrantProposalFields };
export function answerFields(
  form: QuestionForm | null,
  draft: Draft,
  grant: GrantProposalFields | undefined,
): { fields: AnswerFields } | { missing: 'choice' | 'answer' | 'grant' } {
  if (!form || draft.picked === OTHER) {
    const text = draft.other.trim();
    return text ? { fields: { text } } : { missing: 'answer' };
  }
  // DKT-648: outcomes that changed since they were asked can't be confirmed.
  if (draft.picked === null || draft.picked === unavailableOption(form))
    return { missing: 'choice' };
  const approving = !!form.proposed_grant && draft.picked === form.proposed_grant.approve_option;
  if (approving && !grantProposalFields.safeParse(grant).success) return { missing: 'grant' };
  const note = draft.note.trim();
  return {
    fields: {
      option: draft.picked,
      ...(note ? { note } : {}),
      ...(approving && grant ? { grant } : {}),
    },
  };
}

/** What the owner reads when `answerFields` says something is missing. */
export const MISSING_TEXT = {
  choice: 'Pick one of the choices first.',
  answer: 'Write your answer first.',
  grant: 'Review the grant fields and enter valid exact values before approving.',
} as const;

/**
 * What the owner reads and fills in for one question, in the answer dialog and,
 * for a question that keeps this form, in a step of the questions window
 * (DKT-651): a permission, outcomes, an approval, Docket's own questions and an
 * older question without choices.
 */
export function QuestionFields({
  itemId,
  agent,
  askedAt,
  documents,
  linkEvidence,
  form,
  entry,
  draft,
  locked = false,
  onDraft,
  grant,
  onGrant,
  openedAt,
  editingGrant,
  onEditingGrant,
  checkedRef,
  otherRef,
  onKeyDown: sendOnCtrlEnter,
}: {
  itemId: string;
  agent: string;
  askedAt?: string;
  documents?: readonly PlanningDocumentLink[];
  linkEvidence?: readonly string[];
  form: QuestionForm | null;
  /** The question as the questions window reads it; absent while that isn't available. */
  entry?: QuestionEntryItem | null;
  draft: Draft;
  /** The answer is being saved: the fields can be read and not changed. */
  locked?: boolean;
  onDraft: (d: Draft) => void;
  grant: GrantProposalFields | undefined;
  onGrant: (grant: GrantProposalFields) => void;
  /** When the owner opened it: an expiry is judged from then. */
  openedAt: number;
  editingGrant: boolean;
  onEditingGrant: (editing: boolean) => void;
  /** The picked choice and the text box, so the dialog can focus them. */
  checkedRef: RefObject<HTMLInputElement | null>;
  otherRef: RefObject<HTMLTextAreaElement | null>;
  /** Ctrl+Enter sends. */
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const groupName = useId();
  const noteId = useId();
  const otherId = useId();
  const grantDetailsId = useId();
  const isOther = draft.picked === OTHER;
  const approving = !!form?.proposed_grant && draft.picked === form.proposed_grant.approve_option;
  const unavailable = unavailableOption(form);
  const suggested = suggestedOption(form);
  const grantWarningLines = approving && grant ? grantWarnings(grant, itemId, openedAt) : [];
  return (
    <>
      <p className="q-text">
        {agent} asked
        {askedAt && (
          <>
            {' '}
            at{' '}
            <time dateTime={askedAt} title={isoTitle(askedAt)}>
              {formatClock(askedAt)}
            </time>
          </>
        )}
        .
      </p>
      {entry && <ReachLine reach={entry.reach} ticketId={entry.item_id} />}
      <PlanningDocumentLinks itemId={itemId} documents={documents} />
      {linkEvidence?.map((evidence) => (
        <p className="q-text" key={evidence}>
          Link check: {evidence}
        </p>
      ))}
      <HelpLink anchor="item.question" />
      {form && (
        <>
          <h3 className="q-head">Background</h3>
          <p className="q-text">{form.context}</p>
        </>
      )}
      {form?.form?.kind === 'confirm_outcomes' && (
        <OutcomesToConfirm outcomes={form.form.outcomes} itemId={itemId} />
      )}
      {form?.form?.kind === 'approve_planning_set' && (
        <>
          <h3 className="q-head">Planning set</h3>
          <ul className="q-text">
            {form.form.documents.map((doc) => (
              <li key={doc.name}>
                <a
                  href={paths.planningDocument(doc.document_version_id, doc.name)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {doc.name}
                </a>
              </li>
            ))}
          </ul>
          {form.form.diff && (
            <>
              <h3 className="q-head">Changed lines since your approval</h3>
              <pre className="q-text q-diff">{form.form.diff}</pre>
              <p className="q-text">
                {form.form.full_versions?.map((version) => {
                  const versionId = /^\/api\/documents\/(dv_[A-Za-z0-9_-]+)\/content$/.exec(
                    version.url,
                  )?.[1];
                  const name = version.name.replace(/ (approved|current)$/, '');
                  return (
                    <span key={version.url}>
                      {versionId ? (
                        <a
                          href={paths.planningDocument(versionId, name)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {version.name}
                        </a>
                      ) : (
                        version.name
                      )}{' '}
                    </span>
                  );
                })}
              </p>
            </>
          )}
        </>
      )}
      {/* Decision 58: the gaps Docket asks you to approve, one per line. */}
      {form?.ready_with_gaps && (
        <>
          <h3 className="q-head">Known gaps</h3>
          <ol className="q-text q-gaps" data-q-gaps="">
            {form.ready_with_gaps.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ol>
        </>
      )}
      {form && (
        <>
          <h3 className="q-head">Why this matters</h3>
          <p className="q-text">{form.why_it_matters}</p>
        </>
      )}
      {form?.gap?.kind === 'action' && (
        <p className="q-text" data-question-boundary="action">
          Uncovered field: {form.gap.uncovered_field}. Boundary: {form.gap.operation} on{' '}
          {form.gap.target} in {form.gap.environment} as {form.gap.role}.
        </p>
      )}
      {form?.gap?.kind === 'non_action' && (
        <p className="q-text" data-question-boundary="non-action">
          Uncovered choice: {form.gap.choice}. Boundary: {form.gap.boundary}.
        </p>
      )}

      {form && (
        <fieldset className="q-options">
          <legend className="q-head">Your choice</legend>
          {form.options.map((o) => {
            const off = o.label === unavailable;
            const checked = !off && draft.picked === o.label;
            return (
              <label
                key={o.label}
                className={checked ? 'q-option on' : off ? 'q-option q-option-off' : 'q-option'}
              >
                <input
                  ref={checked ? checkedRef : undefined}
                  type="radio"
                  name={groupName}
                  checked={checked}
                  disabled={off}
                  aria-disabled={locked || undefined}
                  onChange={() => onDraft({ ...draft, picked: o.label })}
                />
                <span className="q-option-body">
                  <span className="q-option-title">
                    <b>{o.label}</b>
                    {/* An unavailable choice can't be taken, so its recommendation isn't shown. */}
                    {o.recommended && !off && <span className="q-rec-tag">Recommended</span>}
                    {o.label === suggested && <span className="q-rec-tag">{SUGGESTED}</span>}
                  </span>
                  <span className="q-option-line">{o.description}</span>
                  <span className="q-option-line">
                    <b>If you choose this:</b> {o.consequences}
                  </span>
                  {o.recommended && !off && (
                    <span className="q-option-line">
                      <b>Why it’s recommended:</b> {form.recommendation_reason}
                    </span>
                  )}
                  {off && (
                    <span className="q-option-line">
                      <b>Not available:</b> {OUTCOMES_CHANGED}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
          <label className={isOther ? 'q-option on' : 'q-option'}>
            <input
              ref={isOther ? checkedRef : undefined}
              type="radio"
              name={groupName}
              checked={isOther}
              aria-disabled={locked || undefined}
              onChange={() => onDraft({ ...draft, picked: OTHER })}
            />
            <span className="q-option-body">
              <span className="q-option-title">
                <b>Something else</b>
              </span>
              <span className="q-option-line">Write your own answer instead.</span>
            </span>
          </label>
        </fieldset>
      )}

      {approving && grant && (
        <div className="q-grant-intro">
          <p className="q-grant-summary">{grantSummary(grant)}</p>
          {grantWarningLines.length > 0 && (
            <p className="q-grant-warning" role="alert">
              Wider authority: {grantWarningLines.join('; ')}. Confirm these edits are intentional
              before sending.
            </p>
          )}
          <p className="q-grant-help">
            You can approve this grant as shown, or edit its exact limits.
          </p>
          <Button
            type="button"
            variant="default"
            aria-expanded={editingGrant}
            aria-controls={grantDetailsId}
            onClick={() => onEditingGrant(!editingGrant)}
          >
            Edit details
          </Button>
          <div id={grantDetailsId}>
            {editingGrant && (
              <GrantAnswerEditor
                grant={grant}
                locked={locked}
                onChange={onGrant}
                onKeyDown={sendOnCtrlEnter}
              />
            )}
          </div>
        </div>
      )}

      {isOther ? (
        <>
          <label className="f" htmlFor={otherId}>
            Your answer
          </label>
          <textarea
            id={otherId}
            ref={otherRef}
            className="input"
            value={draft.other}
            readOnly={locked}
            maxLength={TEXT_LIMITS.question}
            onChange={(e) => onDraft({ ...draft, other: e.target.value })}
            onKeyDown={sendOnCtrlEnter}
          />
        </>
      ) : (
        <>
          <label className="f" htmlFor={noteId}>
            Add a note (optional)
          </label>
          <textarea
            id={noteId}
            className="input"
            value={draft.note}
            readOnly={locked}
            maxLength={QUESTION_FORM.note}
            onChange={(e) => onDraft({ ...draft, note: e.target.value })}
            onKeyDown={sendOnCtrlEnter}
          />
        </>
      )}

      {form?.details && (
        <details className="q-details">
          <summary>Technical details</summary>
          <div className="q-text mono">{form.details}</div>
        </details>
      )}
    </>
  );
}

const splitLines = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const grantWarnings = (grant: GrantProposalFields, itemId: string, openedAt: number) =>
  [
    grant.scope.kind !== 'item' || grant.scope.id !== itemId || grant.descendants.length > 0
      ? 'scope extends beyond this item'
      : null,
    grant.max_uses > 1 ? 'more than one use' : null,
    Date.parse(grant.expires_at) > openedAt + 30 * 86_400_000
      ? 'expiry is more than 30 days away'
      : null,
  ].filter(Boolean);

function grantSummary(grant: GrantProposalFields) {
  const display = (value: string) => value.trim() || '(missing)';
  const words = (value: string) => display(value.replaceAll('_', ' '));
  const role = words(grant.role);
  const article = /^[aeiou]/i.test(role) ? 'An' : 'A';
  const operation = words(grant.operation);
  const scope =
    grant.scope.kind === 'project'
      ? `across project ${display(grant.project)}`
      : `for ${grant.scope.kind} ${display(grant.scope.id ?? '')}`;
  const descendants = grant.descendants.length
    ? ` and ${grant.descendants.length} descendant ${grant.descendants.length === 1 ? 'item' : 'items'}`
    : '';
  const expires = new Date(grant.expires_at);
  const until = Number.isNaN(expires.getTime())
    ? display(grant.expires_at)
    : new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'UTC',
        timeZoneName: 'short',
      }).format(expires);
  const redLines = grant.red_lines.map(
    (line) =>
      `it may never ${words(line.operation)}${line.target !== undefined ? ` on ${display(line.target)}` : ''}${line.environment !== undefined ? ` in ${display(line.environment)}` : ''}`,
  );
  const ownerOnly = grant.owner_only_choices.length
    ? [`you decide: ${grant.owner_only_choices.map(words).join(', ')}`]
    : [];
  return `${article} ${role} may ${operation} on ${display(grant.target)} only in ${display(grant.environment)} ${scope}${descendants} ${grant.max_uses === 1 ? 'once' : `up to ${grant.max_uses} times`} until ${until}${[...redLines, ...ownerOnly].map((limit) => `; ${limit}`).join('')}.`;
}
/** The proposal is visible and editable before the same answer confirms it. */
function GrantAnswerEditor({
  grant,
  locked,
  onChange,
  onKeyDown,
}: {
  grant: GrantProposalFields;
  locked: boolean;
  onChange: (grant: GrantProposalFields) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const update = (patch: Partial<GrantProposalFields>) => onChange({ ...grant, ...patch });
  const updateRedLine = (index: number, patch: Partial<GrantProposalFields['red_lines'][number]>) =>
    update({
      red_lines: grant.red_lines.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    });
  return (
    <fieldset className="q-grant-fields" onKeyDown={onKeyDown}>
      <legend className="q-head">Typed grant to confirm with this answer</legend>
      <p className="q-text">These exact fields will be sent with your answer.</p>
      <div className="q-grant-grid">
        <label>
          Project
          <input
            className="input"
            readOnly={locked}
            value={grant.project}
            onChange={(e) => update({ project: e.target.value })}
            required
          />
        </label>
        <label>
          Scope
          <select
            className="input"
            aria-disabled={locked || undefined}
            value={grant.scope.kind}
            onChange={(e) =>
              update({
                scope: {
                  kind: e.target.value as GrantProposalFields['scope']['kind'],
                  id: e.target.value === 'project' ? null : grant.scope.id,
                },
              })
            }
          >
            <option value="item">Item</option>
            <option value="epic">Epic</option>
            <option value="project">Project</option>
          </select>
        </label>
        {grant.scope.kind !== 'project' && (
          <label>
            Scope ID
            <input
              className="input"
              readOnly={locked}
              value={grant.scope.id ?? ''}
              onChange={(e) => update({ scope: { ...grant.scope, id: e.target.value } })}
              required
            />
          </label>
        )}
        <label>
          Exact operation
          <input
            className="input"
            readOnly={locked}
            value={grant.operation}
            onChange={(e) => update({ operation: e.target.value })}
            required
          />
        </label>
        <label>
          Exact target
          <input
            className="input"
            readOnly={locked}
            value={grant.target}
            onChange={(e) => update({ target: e.target.value })}
            required
          />
        </label>
        <label>
          Environment
          <input
            className="input"
            readOnly={locked}
            value={grant.environment}
            onChange={(e) => update({ environment: e.target.value })}
            required
          />
        </label>
        <label>
          Role
          <select
            className="input"
            aria-disabled={locked || undefined}
            value={grant.role === GRANT_ROLE ? GRANT_ROLE : ''}
            onChange={() => update({ role: GRANT_ROLE })}
            required
          >
            <option value="" disabled>
              Select role
            </option>
            <option value={GRANT_ROLE}>Agent</option>
          </select>
        </label>
        <label>
          Use limit
          <input
            className="input"
            readOnly={locked}
            type="number"
            min={1}
            max={100}
            value={grant.max_uses}
            onChange={(e) => update({ max_uses: Number(e.target.value) })}
            required
          />
        </label>
        <label>
          Expires (ISO date and time)
          <input
            className="input"
            readOnly={locked}
            value={grant.expires_at}
            onChange={(e) => update({ expires_at: e.target.value })}
            required
          />
        </label>
        <label className="q-grant-wide">
          Required outcome
          <textarea
            className="input"
            readOnly={locked}
            value={grant.required_outcome}
            onChange={(e) => update({ required_outcome: e.target.value })}
            required
          />
        </label>
        <label className="q-grant-wide">
          Descendant item IDs (one per line)
          <textarea
            className="input"
            readOnly={locked}
            defaultValue={grant.descendants.join('\n')}
            onChange={(e) => update({ descendants: splitLines(e.target.value) })}
          />
        </label>
        <div className="q-grant-wide q-grant-redlines">
          <span>Red lines</span>
          {grant.red_lines.map((line, index) => (
            <div className="q-grant-redline" key={index}>
              <label>
                Red line {index + 1} operation
                <input
                  className="input"
                  readOnly={locked}
                  value={line.operation}
                  onChange={(e) => updateRedLine(index, { operation: e.target.value })}
                  required
                />
              </label>
              <label>
                Red line {index + 1} target (optional)
                <input
                  className="input"
                  readOnly={locked}
                  value={line.target ?? ''}
                  onChange={(e) => updateRedLine(index, { target: e.target.value || undefined })}
                />
              </label>
              <label>
                Red line {index + 1} environment (optional)
                <input
                  className="input"
                  readOnly={locked}
                  value={line.environment ?? ''}
                  onChange={(e) =>
                    updateRedLine(index, { environment: e.target.value || undefined })
                  }
                />
              </label>
              <Button
                type="button"
                variant="default"
                aria-disabled={locked || undefined}
                onClick={() => update({ red_lines: grant.red_lines.filter((_, i) => i !== index) })}
              >
                Remove red line {index + 1}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="default"
            aria-disabled={locked || undefined}
            onClick={() => update({ red_lines: [...grant.red_lines, { operation: '' }] })}
          >
            Add red line
          </Button>
        </div>
        <label className="q-grant-wide">
          Delegated routine choices (one per line)
          <textarea
            className="input"
            readOnly={locked}
            defaultValue={grant.delegated_choices.join('\n')}
            onChange={(e) => update({ delegated_choices: splitLines(e.target.value) })}
          />
        </label>
        <label className="q-grant-wide">
          Owner-only choices (one per line)
          <textarea
            className="input"
            readOnly={locked}
            defaultValue={grant.owner_only_choices.join('\n')}
            onChange={(e) => update({ owner_only_choices: splitLines(e.target.value) })}
          />
        </label>
        <label className="q-grant-wide">
          Supersedes grant ID (optional)
          <input
            className="input"
            readOnly={locked}
            value={grant.supersedes_id ?? ''}
            onChange={(e) => update({ supersedes_id: e.target.value || null })}
          />
        </label>
      </div>
    </fieldset>
  );
}
