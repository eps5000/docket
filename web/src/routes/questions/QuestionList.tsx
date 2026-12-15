import { useId, useRef } from 'react';
import type { WindowEntry } from './windowState';

/** What the list says about a question, and its mark. */
function progress({ question }: WindowEntry, skipped: boolean): { mark?: string; word?: string } {
  if (question.closed) return { mark: '–', word: 'Withdrawn' };
  if (question.answer) return { mark: '✓', word: 'Answered' };
  if (question.state === 'discussion') return { mark: '…', word: 'In discussion' };
  return skipped ? { word: 'Skipped' } : {};
}

interface Questions {
  entries: readonly WindowEntry[];
  /** Null on the last page. */
  current: string | null;
  skipped: ReadonlySet<string>;
}

/** Longer than this the menu is wider than the page; the question itself stands below it. */
const MENU_TEXT = 80;
const short = (text: string) =>
  text.length > MENU_TEXT ? `${text.slice(0, MENU_TEXT - 1).trimEnd()}…` : text;

/**
 * The list as a menu, for a page below 820 pixels (`questions.css` shows one of
 * the two). On a closed menu each arrow key is a choice, so `stay` then keeps
 * the focus here; any other choice goes to the question.
 */
export function QuestionMenu({
  entries,
  current,
  skipped,
  onGo,
}: Questions & { onGo: (to: string | null, stay: boolean) => void }) {
  const id = useId();
  const byKey = useRef(false);
  return (
    <div className="qw-menu">
      <label className="f" htmlFor={id}>
        Go to
      </label>
      <select
        id={id}
        value={current ?? ''}
        onKeyDown={() => {
          byKey.current = true;
        }}
        onPointerDown={() => {
          byKey.current = false;
        }}
        onBlur={() => {
          byKey.current = false;
        }}
        onChange={(event) => onGo(event.target.value || null, byKey.current)}
      >
        {entries.map((entry, index) => {
          const { word } = progress(entry, skipped.has(entry.question.id));
          return (
            <option key={entry.question.id} value={entry.question.id}>
              {`${index + 1}. ${short(entry.question.text)}${word ? ` (${word})` : ''}`}
            </option>
          );
        })}
        <option value="">Your answers</option>
      </select>
    </div>
  );
}

/** Every question of the window: where the owner is, what is answered and what is left. */
export function QuestionList({
  entries,
  current,
  skipped,
  onGo,
}: Questions & { onGo: (to: string | null) => void }) {
  const group = (title: string, wait: boolean) => {
    const shown = entries.flatMap((entry, index) =>
      entry.wait === wait ? [{ entry, index }] : [],
    );
    if (shown.length === 0) return null;
    return (
      <>
        <h3>{title}</h3>
        <ol>
          {shown.map(({ entry, index }) => {
            const { question } = entry;
            const { mark, word } = progress(entry, skipped.has(question.id));
            const line = [word, question.rule ? 'Sets a rule' : null].filter(Boolean).join(' · ');
            return (
              <li key={question.id}>
                <button
                  type="button"
                  aria-current={question.id === current ? 'step' : undefined}
                  onClick={() => onGo(question.id)}
                >
                  <span
                    className={question.answer && !question.closed ? 'qw-mark ok' : 'qw-mark'}
                    aria-hidden="true"
                  >
                    {mark ?? index + 1}
                  </span>
                  <span className="qw-item">
                    <span className="qw-item-text">{question.text}</span>
                    {line && <span className="qw-item-line">{line}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </>
    );
  };
  return (
    <nav className="qw-list" aria-label="Questions">
      {group('Needed now', false)}
      {group('Can wait', true)}
      <h3>Finish</h3>
      <ol>
        <li>
          <button
            type="button"
            aria-current={current === null ? 'step' : undefined}
            onClick={() => onGo(null)}
          >
            <span className="qw-mark" aria-hidden="true">
              ≡
            </span>
            <span className="qw-item">Your answers</span>
          </button>
        </li>
      </ol>
    </nav>
  );
}
