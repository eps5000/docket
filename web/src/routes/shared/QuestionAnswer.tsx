import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  grantProposalFields,
  type GrantProposalFields,
  type PlanningDocumentLink,
  type QuestionEntryItem,
  type QuestionForm,
} from '@docket/shared';
import { Button, Dialog, DialogCancel } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { showToast } from '../../lib/undo';
import { Discuss } from '../questions/Discuss';
import {
  openQuestionWindow,
  readQuestionSet,
  showsWindow,
  startOpening,
} from '../questions/openQuestions';
import {
  MISSING_TEXT,
  OTHER,
  QuestionFields,
  answerFields,
  recommendedOption,
  type Draft,
} from './QuestionFields';
import { useSteer } from './steer';
import './question-answer.css';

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

/** How long *Answer* shows no sign of work while the questions are read. */
const OPENING_DELAY_MS = 200;

/**
 * The plain question's action (decision 47; UI_SPEC §6.1, §6.3): the
 * recommended option and *Answer*. It first reads what is open on the epic
 * (DKT-306): several questions open the questions window, one opens the answer
 * dialog. The draft lives here, so closing the dialog by accident doesn't lose
 * what the owner typed.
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
  onRead,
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
  /**
   * `handedOver`: nothing opened here, because the questions window did or
   * another *Answer* button was pressed. The focus belongs there now.
   */
  onOpenChange?: (open: boolean, handedOver?: boolean) => void;
  /** The questions are read: the trigger no longer has to show that it is working. */
  onRead?: () => void;
  openedAt?: number;
}) {
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  const [restored] = useState(() => restoreDraft(questionId, form));
  const [draft, setDraft] = useState<Draft>(restored.draft);
  const [grant, setGrant] = useState<GrantProposalFields | undefined>(restored.grant);
  const showing = controlledOpen ?? open;
  const close = (handedOver = false) => {
    if (controlledOpen === undefined) setOpen(false);
    else if (handedOver) onOpenChange?.(false, true);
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
        <AnswerButton
          label={buttonLabel}
          reading={reading}
          onClick={() => {
            if (open) return;
            setOpenedAt(Date.now());
            setReading(true);
            setOpen(true);
          }}
        />
      )}
      {showing && (
        <ReadFirst
          itemId={itemId}
          questionId={questionId}
          onRead={() => {
            setReading(false);
            onRead?.();
          }}
          onElsewhere={() => close(true)}
        >
          {(entry) => (
            <QuestionDialog
              itemId={itemId}
              questionId={questionId}
              question={question}
              form={form}
              entry={entry}
              agent={agent}
              askedAt={askedAt}
              documents={documents}
              linkEvidence={linkEvidence}
              draft={draft}
              onDraft={setDraft}
              grant={grant}
              onGrant={setGrant}
              openedAt={controlledOpenedAt ?? openedAt}
              onClose={() => close()}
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
        </ReadFirst>
      )}
    </>
  );
}

/** It keeps the focus and its name while it works; a second press does nothing. */
function AnswerButton({
  label,
  reading,
  onClick,
}: {
  label: string;
  reading: boolean;
  onClick: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => setSlow(true), OPENING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [reading]);
  return (
    <Button
      size="sm"
      variant="primary"
      aria-label={slow ? `Opening… ${label}` : label}
      aria-busy={reading || undefined}
      aria-disabled={reading || undefined}
      onClick={onClick}
    >
      {slow ? 'Opening…' : 'Answer'}
    </Button>
  );
}

/**
 * Reads the questions once and decides what opens. The server refuses the read
 * while several questions are switched off, so the page needs no field for the
 * switch; then, and when Docket can't be reached, today's dialog opens. When
 * another *Answer* button is pressed first, that one opens and this one doesn't.
 */
function ReadFirst({
  itemId,
  questionId,
  onRead,
  onElsewhere,
  children,
}: {
  itemId: string;
  questionId: string;
  onRead: () => void;
  /** Nothing opens here: the questions window did, or another button was pressed. */
  onElsewhere: () => void;
  children: (entry: QuestionEntryItem | null) => ReactNode;
}) {
  const [dialog, setDialog] = useState<{ entry: QuestionEntryItem | null } | null>(null);
  const latest = useRef({ onRead, onElsewhere });
  useEffect(() => {
    latest.current = { onRead, onElsewhere };
  });
  useEffect(() => {
    const giveWay = () => {
      latest.current.onRead();
      latest.current.onElsewhere();
    };
    const opening = startOpening(giveWay);
    if (!opening) {
      giveWay();
      return;
    }
    void readQuestionSet(itemId, questionId).then((set) => {
      if (!opening.isCurrent()) return;
      if (set && showsWindow(set)) {
        openQuestionWindow(set, questionId);
        giveWay();
        return;
      }
      opening.showed();
      latest.current.onRead();
      setDialog({ entry: set?.questions.find((q) => q.id === questionId) ?? null });
    });
    return opening.end;
  }, [itemId, questionId]);
  return dialog && children(dialog.entry);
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
  entry,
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
  entry: QuestionEntryItem | null;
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
  const otherRef = useRef<HTMLTextAreaElement>(null);
  const checkedRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [editingGrant, setEditingGrant] = useState(false);
  const steer = useSteer(itemId);

  const send = async () => {
    if (busy) return;
    const answer = answerFields(form, draft, grant);
    if ('missing' in answer) {
      showToast(MISSING_TEXT[answer.missing]);
      if (answer.missing === 'answer') otherRef.current?.focus();
      else setEditingGrant(true);
      return;
    }
    setBusy(true);
    const res = await steer(
      () =>
        apiClient['items.answer']({
          params: { id: itemId },
          body: { question_id: questionId, ...answer.fields },
        }),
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
          {entry?.can.discuss && (
            <Discuss
              request={{ kind: 'question', id: entry.id, version: entry.version }}
              onDone={onClose}
            />
          )}
          <DialogCancel onClick={onClose}>Cancel</DialogCancel>
          <Button type="submit" form={formId} variant="primary" disabled={busy}>
            Send answer
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={onSubmit}>
        <QuestionFields
          itemId={itemId}
          agent={agent}
          askedAt={askedAt}
          documents={documents}
          linkEvidence={linkEvidence}
          form={form}
          entry={entry}
          draft={draft}
          onDraft={onDraft}
          grant={grant}
          onGrant={onGrant}
          openedAt={openedAt}
          editingGrant={editingGrant}
          onEditingGrant={setEditingGrant}
          checkedRef={checkedRef}
          otherRef={otherRef}
          onKeyDown={sendOnCtrlEnter}
        />
      </form>
    </Dialog>
  );
}
