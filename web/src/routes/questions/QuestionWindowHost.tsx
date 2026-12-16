import { useEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { QuestionWindow } from './QuestionWindow';
import { closeQuestionWindow, useQuestionWindow } from './openQuestions';

/** The questions window for the whole shell, like its other dialogs. */
export function QuestionWindowHost() {
  const open = useQuestionWindow();
  const { key } = useLocation();
  const how = useNavigationType();
  // A link in the window, such as *All documents*, goes to a page behind it.
  useEffect(() => {
    if (how !== 'REPLACE') closeQuestionWindow();
  }, [key, how]);
  if (!open) return null;
  return (
    <QuestionWindow
      key={open.key}
      set={open.set}
      openOn={open.openOn}
      fresh={open.fresh}
      onClose={() => {
        closeQuestionWindow();
        // The focus goes back to the button that opened the window (`Dialog`). When its
        // question is answered that button is gone, so don't leave the focus nowhere.
        requestAnimationFrame(() => {
          if (document.activeElement && document.activeElement !== document.body) return;
          const main = document.getElementById('main');
          (main?.querySelector<HTMLElement>('[data-epic-headline]') ?? main)?.focus();
        });
      }}
    />
  );
}
