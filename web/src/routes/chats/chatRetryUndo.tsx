import { Button } from '../../components/kit';

export function QueuedMessageUndo({ disabled, onUndo }: { disabled: boolean; onUndo: () => void }) {
  return (
    <Button className="chat-message-undo" size="sm" disabled={disabled} onClick={onUndo}>
      Undo
    </Button>
  );
}

export function restoredDraftText(undone: string, existing: string): string {
  return existing ? `${undone}\n${existing}` : undone;
}
