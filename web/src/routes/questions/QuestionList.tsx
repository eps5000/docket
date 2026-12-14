import type { WindowEntry } from './windowState';

/** What the list says about a question, and its mark. */
function progress({ question }: WindowEntry, skipped: boolean): { mark?: string; word?: string } {
  if (question.closed) return { mark: '–', word: 'Withdrawn' };
  if (question.answer) return { mark: '✓', word: 'Answered' };
  if (question.state === 'discussion') return { mark: '…', word: 'In discussion' };
  return skipped ? { word: 'Skipped' } : {};
}

/** Every question of the window: where the owner is, what is answered and what is left. */
export function QuestionList({
  entries,
  current,
  skipped,
  onGo,
}: {
  entries: readonly WindowEntry[];
  /** Null on the last page. */
  current: string | null;
  skipped: ReadonlySet<string>;
  onGo: (to: string | null) => void;
}) {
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
