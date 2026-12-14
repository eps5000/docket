import type { RefObject } from 'react';

/** The page after the last question. DKT-652 shows every answer here, with *Change* and *Send*. */
export function LastPage({
  left,
  headingRef,
}: {
  /** Questions without an answer. */
  left: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <>
      <h3 className="qw-question" tabIndex={-1} ref={headingRef}>
        {left === 0 ? 'All answered' : 'Your answers so far'}
      </h3>
      {left > 0 && (
        <p className="qw-text">
          {left === 1 ? '1 question is' : `${left} questions are`} left. Open{' '}
          {left === 1 ? 'it' : 'them'} from the list.
        </p>
      )}
    </>
  );
}
