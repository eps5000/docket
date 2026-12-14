import { useEffect, useRef, useState } from 'react';
import { EPIC_CLEAR_PIN_LABEL, type ItemDetailResponse } from '@docket/shared';
import { IconButton } from '../../components/kit';
import { BackToPlanningConfirm } from './BackToPlanning';
import { CancelConfirm } from './CancelItem';

type Confirm = 'back' | 'cancel' | null;

/** The epic's existing owner actions, collected without changing their mutation paths. */
export function EpicMenu({
  data,
  busy,
  gapsToApprove,
  onMove,
  onArchive,
  onUnarchive,
  onClearPin,
}: {
  data: ItemDetailResponse;
  busy: boolean;
  gapsToApprove: boolean;
  onMove: (status: 'planning' | 'ready') => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onClearPin: () => void;
}) {
  const { item } = data;
  const readyToMove =
    data.epic_planning?.steps.length === 4 &&
    data.epic_planning?.steps.every((step) => step.state === 'done') === true &&
    !data.children.some(
      (child) => child.status === 'planning' && child.workflow_state?.flags.pinned,
    );
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (menu) first.current?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      const root = trigger.current?.closest('.overflow');
      if (root && !root.contains(event.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menu]);

  const closeMenu = () => {
    setMenu(false);
    trigger.current?.focus();
  };
  const openConfirm = (which: Exclude<Confirm, null>) => {
    setMenu(false);
    setConfirm(which);
  };
  const closeConfirm = () => {
    setConfirm(null);
    trigger.current?.focus();
  };
  const choose = (action: () => void) => {
    closeMenu();
    action();
  };

  return (
    <>
      <span className="overflow">
        <IconButton
          ref={trigger}
          icon="more"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={menu}
          disabled={busy}
          onClick={() => setMenu(!menu)}
        />
        {menu && !confirm && (
          <div
            className="menu"
            role="menu"
            aria-label="More actions"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeMenu();
                return;
              }
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const items = [
                ...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
              ];
              const at = items.indexOf(document.activeElement as HTMLElement);
              const step = event.key === 'ArrowDown' ? 1 : -1;
              items[(at + step + items.length) % items.length]?.focus();
            }}
          >
            {item.status === 'inbox' && (
              <button
                ref={first}
                type="button"
                role="menuitem"
                onClick={() => choose(() => onMove('planning'))}
              >
                Move to Planning
              </button>
            )}
            {item.status === 'planning' && readyToMove && (
              <button
                ref={first}
                type="button"
                role="menuitem"
                onClick={() => choose(() => onMove('ready'))}
              >
                {gapsToApprove ? 'Approve gaps and move to Ready' : 'Move to Ready'}
              </button>
            )}
            {['ready', 'progress', 'review'].includes(item.status) && (
              <button ref={first} type="button" role="menuitem" onClick={() => openConfirm('back')}>
                Back to Planning
              </button>
            )}
            {['done', 'canceled'].includes(item.status) && (
              <button
                ref={first}
                type="button"
                role="menuitem"
                title={
                  item.archived
                    ? undefined
                    : 'Hide it from your views. It stays in the tracker and in search.'
                }
                onClick={() => choose(item.archived ? onUnarchive : onArchive)}
              >
                {item.archived ? 'Unarchive' : 'Archive'}
              </button>
            )}
            {item.workflow_state?.flags.pinned && (
              <div role="group" aria-label="You set this status by hand">
                <span>You set this status by hand</span>
                <button type="button" role="menuitem" onClick={() => choose(onClearPin)}>
                  {EPIC_CLEAR_PIN_LABEL}
                </button>
              </div>
            )}
            {!['done', 'canceled'].includes(item.status) && (
              <button type="button" role="menuitem" onClick={() => openConfirm('cancel')}>
                Cancel item…
              </button>
            )}
          </div>
        )}
      </span>
      {confirm === 'back' && <BackToPlanningConfirm data={data} onDone={closeConfirm} />}
      {confirm === 'cancel' && <CancelConfirm data={data} onDone={closeConfirm} />}
    </>
  );
}
