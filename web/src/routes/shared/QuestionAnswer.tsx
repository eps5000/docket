import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  GRANT_ROLE,
  grantProposalFields,
  QUESTION_FORM,
  TEXT_LIMITS,
  type GrantProposalFields,
  type PlanningDocumentLink,
  type QuestionForm,
} from '@docket/shared';
import { Button, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { showToast } from '../../lib/undo';
import { paths } from '../../lib/paths';
import { formatClock, isoTitle } from '../../lib/format';
import { HelpLink } from '../../help/HelpLink';
import { PlanningDocumentLinks } from './PlanningDocumentLinks';
import { useSteer } from './steer';
import './question-answer.css';

/** "Something else" in the option group: never a real option's label, because it isn't text. */
const OTHER = Symbol('something else');
type Picked = string | typeof OTHER;

interface Draft {
  picked: Picked;
  note: string;
  other: string;
}

const draftKey = (questionId: string) => `docket.question-answer.${questionId}`;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

function isGrantDraft(value: unknown): value is GrantProposalFields {
  if (!isRecord(value) || !isRecord(value.scope)) return false;
  const strings = [
    'project',
    'operation',
    'target',
    'environment',
    'role',
    'required_outcome',
    'expires_at',
  ];
  const lists = ['descendants', 'delegated_choices', 'owner_only_choices'];
  return (
    strings.every((key) => typeof value[key] === 'string') &&
    lists.every((key) => isStringList(value[key])) &&
    typeof value.max_uses === 'number' &&
    grantProposalFields.shape.scope.shape.kind.safeParse(value.scope.kind).success &&
    (value.scope.id === null || typeof value.scope.id === 'string') &&
    Array.isArray(value.red_lines) &&
    value.red_lines.every(
      (line: unknown) =>
        isRecord(line) &&
        typeof line.operation === 'string' &&
        (line.target === undefined || typeof line.target === 'string') &&
        (line.environment === undefined || typeof line.environment === 'string'),
    )
  );
}

function restoreDraft(
  questionId: string,
  form: QuestionForm | null,
): { draft: Draft; grant: GrantProposalFields | undefined } {
  const fallback: { draft: Draft; grant: GrantProposalFields | undefined } = {
    draft: { picked: form ? recommendedOption(form).label : OTHER, note: '', other: '' },
    grant: form?.proposed_grant?.grant,
  };
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(draftKey(questionId)) ?? 'null');
    if (!isRecord(saved) || !isRecord(saved.draft)) return fallback;
    const { picked, note, other } = saved.draft;
    if (typeof note !== 'string' || typeof other !== 'string') return fallback;
    if (
      picked !== null &&
      (typeof picked !== 'string' || !form?.options.some((option) => option.label === picked))
    )
      return fallback;
    return {
      draft: { picked: picked === null ? OTHER : (picked as string), note, other },
      grant: form?.proposed_grant && isGrantDraft(saved.grant) ? saved.grant : fallback.grant,
    };
  } catch {
    return fallback;
  }
}

export const recommendedOption = (form: QuestionForm) =>
  form.options.find((o) => o.recommended) ?? form.options[0]!;

/**
 * The plain question's action (decision 47; UI_SPEC §6.1, §6.3): the
 * recommended option and *Answer*, which opens the dialog. The draft lives
 * here, so closing the dialog by accident doesn't lose what the owner typed.
 */
export function QuestionAnswer({
  itemId,
  questionId,
  question,
  form,
  agent,
  askedAt,
  documents,
  linkEvidence,
  buttonLabel,
  open: controlledOpen,
  onOpenChange,
  openedAt: controlledOpenedAt,
}: {
  itemId: string;
  questionId: string;
  question: string;
  form: QuestionForm | null;
  agent: string;
  askedAt?: string;
  documents?: readonly PlanningDocumentLink[];
  linkEvidence?: readonly string[];
  /** The button's accessible name; it must contain "Answer". */
  buttonLabel: string;
  /** A page header may supply the trigger and control the same dialog. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  openedAt?: number;
}) {
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  const [restored] = useState(() => restoreDraft(questionId, form));
  const [draft, setDraft] = useState<Draft>(restored.draft);
  const [grant, setGrant] = useState<GrantProposalFields | undefined>(restored.grant);
  const showing = controlledOpen ?? open;
  const close = () => {
    if (controlledOpen === undefined) setOpen(false);
    else onOpenChange?.(false);
  };
  useEffect(() => {
    try {
      sessionStorage.setItem(
        draftKey(questionId),
        JSON.stringify({
          draft: { ...draft, picked: draft.picked === OTHER ? null : draft.picked },
          grant,
        }),
      );
    } catch {
      // Storage can be unavailable or full; the in-memory draft still works.
    }
  }, [questionId, draft, grant]);
  return (
    <>
      {controlledOpen === undefined && (
        <Button
          size="sm"
          variant="primary"
          aria-label={buttonLabel}
          onClick={() => {
            setOpenedAt(Date.now());
            setOpen(true);
          }}
        >
          Answer
        </Button>
      )}
      {showing && (
        <QuestionDialog
          itemId={itemId}
          questionId={questionId}
          question={question}
          form={form}
          agent={agent}
          askedAt={askedAt}
          documents={documents}
          linkEvidence={linkEvidence}
          draft={draft}
          onDraft={setDraft}
          grant={grant}
          onGrant={setGrant}
          openedAt={controlledOpenedAt ?? openedAt}
          onClose={close}
          onSent={() => {
            try {
              sessionStorage.removeItem(draftKey(questionId));
            } catch {
              // The answer was sent; storage cleanup is best effort.
            }
            close();
          }}
        />
      )}
    </>
  );
}

/** "Recommended: Per serving", under the question on the row and the banner. */
export function RecommendedLine({ form }: { form: QuestionForm }) {
  return (
    <div className="q-rec">
      {form.gap?.kind === 'action' && (
        <div data-question-boundary="action">
          Uncovered field: {form.gap.uncovered_field}. Boundary: {form.gap.operation} on{' '}
          {form.gap.target} in {form.gap.environment} as {form.gap.role}.
        </div>
      )}
      {form.gap?.kind === 'non_action' && (
        <div data-question-boundary="non-action">
          Uncovered choice: {form.gap.choice}. Boundary: {form.gap.boundary}.
        </div>
      )}
      <span className="q-rec-tag">Recommended</span> {recommendedOption(form).label}
      {form.gap && (
        <ul aria-label="Option effects and downsides">
          {form.options.map((option) => (
            <li key={option.label}>
              {option.label}: {option.consequences}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QuestionDialog({
  itemId,
  questionId,
  question,
  form,
  agent,
  askedAt,
  documents,
  linkEvidence,
  draft,
  onDraft,
  grant,
  onGrant,
  openedAt,
  onClose,
  onSent,
}: {
  itemId: string;
  questionId: string;
  question: string;
  form: QuestionForm | null;
  agent: string;
  askedAt?: string;
  documents?: readonly PlanningDocumentLink[];
  linkEvidence?: readonly string[];
  draft: Draft;
  onDraft: (d: Draft) => void;
  grant: GrantProposalFields | undefined;
  onGrant: (grant: GrantProposalFields) => void;
  openedAt: number;
  onClose: () => void;
  onSent: () => void;
}) {
  const formId = useId();
  const groupName = useId();
  const noteId = useId();
  const otherId = useId();
  const otherRef = useRef<HTMLTextAreaElement>(null);
  const checkedRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [editingGrant, setEditingGrant] = useState(false);
  const grantDetailsId = useId();
  const steer = useSteer(itemId);
  const isOther = draft.picked === OTHER;
  const approving = !!form?.proposed_grant && draft.picked === form.proposed_grant.approve_option;
  const grantWarningLines = approving && grant ? grantWarnings(grant, itemId, openedAt) : [];

  const send = async () => {
    if (busy) return;
    const other = draft.other.trim();
    if (isOther && !other) {
      showToast('Write your answer first.');
      otherRef.current?.focus();
      return;
    }
    const note = draft.note.trim();
    if (approving && !grantProposalFields.safeParse(grant).success) {
      setEditingGrant(true);
      showToast('Review the grant fields and enter valid exact values before approving.');
      return;
    }
    const body =
      !form || isOther
        ? { question_id: questionId, text: other }
        : {
            question_id: questionId,
            option: draft.picked as string,
            ...(note ? { note } : {}),
            ...(approving && grant ? { grant } : {}),
          };
    setBusy(true);
    const res = await steer(
      () => apiClient['items.answer']({ params: { id: itemId }, body }),
      `Answer posted to ${itemId}. Delivery is pending.`,
    );
    setBusy(false);
    if (res) onSent();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };
  const sendOnCtrlEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <Dialog
      title={question}
      className="q-dialog"
      onClose={onClose}
      initialFocus={() => checkedRef.current ?? otherRef.current}
      footer={
        <>
          <span className="src q-foot">
            After sending, check this item for delivery. The coordinator handles the relay.
          </span>
          <DialogCancel onClick={onClose}>Cancel</DialogCancel>
          <Button type="submit" form={formId} variant="primary" disabled={busy}>
            Send answer
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={onSubmit}>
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
          <>
            <h3 className="q-head">Outcomes to confirm</h3>
            <p className="q-text">{form.form.outcomes}</p>
          </>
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
              const checked = draft.picked === o.label;
              return (
                <label key={o.label} className={checked ? 'q-option on' : 'q-option'}>
                  <input
                    ref={checked ? checkedRef : undefined}
                    type="radio"
                    name={groupName}
                    checked={checked}
                    onChange={() => onDraft({ ...draft, picked: o.label })}
                  />
                  <span className="q-option-body">
                    <span className="q-option-title">
                      <b>{o.label}</b>
                      {o.recommended && <span className="q-rec-tag">Recommended</span>}
                    </span>
                    <span className="q-option-line">{o.description}</span>
                    <span className="q-option-line">
                      <b>If you choose this:</b> {o.consequences}
                    </span>
                    {o.recommended && (
                      <span className="q-option-line">
                        <b>Why it’s recommended:</b> {form.recommendation_reason}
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
              onClick={() => setEditingGrant((open) => !open)}
            >
              Edit details
            </Button>
            <div id={grantDetailsId}>
              {editingGrant && (
                <GrantAnswerEditor grant={grant} onChange={onGrant} onKeyDown={sendOnCtrlEnter} />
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
      </form>
    </Dialog>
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
  onChange,
  onKeyDown,
}: {
  grant: GrantProposalFields;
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
            value={grant.project}
            onChange={(e) => update({ project: e.target.value })}
            required
          />
        </label>
        <label>
          Scope
          <select
            className="input"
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
            value={grant.operation}
            onChange={(e) => update({ operation: e.target.value })}
            required
          />
        </label>
        <label>
          Exact target
          <input
            className="input"
            value={grant.target}
            onChange={(e) => update({ target: e.target.value })}
            required
          />
        </label>
        <label>
          Environment
          <input
            className="input"
            value={grant.environment}
            onChange={(e) => update({ environment: e.target.value })}
            required
          />
        </label>
        <label>
          Role
          <select
            className="input"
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
            value={grant.expires_at}
            onChange={(e) => update({ expires_at: e.target.value })}
            required
          />
        </label>
        <label className="q-grant-wide">
          Required outcome
          <textarea
            className="input"
            value={grant.required_outcome}
            onChange={(e) => update({ required_outcome: e.target.value })}
            required
          />
        </label>
        <label className="q-grant-wide">
          Descendant item IDs (one per line)
          <textarea
            className="input"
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
                  value={line.operation}
                  onChange={(e) => updateRedLine(index, { operation: e.target.value })}
                  required
                />
              </label>
              <label>
                Red line {index + 1} target (optional)
                <input
                  className="input"
                  value={line.target ?? ''}
                  onChange={(e) => updateRedLine(index, { target: e.target.value || undefined })}
                />
              </label>
              <label>
                Red line {index + 1} environment (optional)
                <input
                  className="input"
                  value={line.environment ?? ''}
                  onChange={(e) =>
                    updateRedLine(index, { environment: e.target.value || undefined })
                  }
                />
              </label>
              <Button
                type="button"
                variant="default"
                onClick={() => update({ red_lines: grant.red_lines.filter((_, i) => i !== index) })}
              >
                Remove red line {index + 1}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="default"
            onClick={() => update({ red_lines: [...grant.red_lines, { operation: '' }] })}
          >
            Add red line
          </Button>
        </div>
        <label className="q-grant-wide">
          Delegated routine choices (one per line)
          <textarea
            className="input"
            defaultValue={grant.delegated_choices.join('\n')}
            onChange={(e) => update({ delegated_choices: splitLines(e.target.value) })}
          />
        </label>
        <label className="q-grant-wide">
          Owner-only choices (one per line)
          <textarea
            className="input"
            defaultValue={grant.owner_only_choices.join('\n')}
            onChange={(e) => update({ owner_only_choices: splitLines(e.target.value) })}
          />
        </label>
        <label className="q-grant-wide">
          Supersedes grant ID (optional)
          <input
            className="input"
            value={grant.supersedes_id ?? ''}
            onChange={(e) => update({ supersedes_id: e.target.value || null })}
          />
        </label>
      </div>
    </fieldset>
  );
}
