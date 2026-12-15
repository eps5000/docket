import { useEffect, useRef, useState } from 'react';

export type SentFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'pdf' | 'text';
};

const sizeOf = (bytes: number) =>
  bytes < 1024
    ? `${bytes} bytes`
    : bytes < 1048576
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;

export function ChatSentFiles({ chatId, files }: { chatId: string; files: SentFile[] }) {
  const [view, setView] = useState<SentFile | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!view) return;
    closeRef.current?.focus();
    return () => openerRef.current?.focus();
  }, [view]);
  if (!files.length) return null;
  const url = (file: SentFile) =>
    `/api/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(file.id)}/content`;
  return (
    <div className="chat-sent-files">
      {files.map((file) =>
        file.kind === 'image' ? (
          <button
            type="button"
            key={file.id}
            onClick={(event) => {
              openerRef.current = event.currentTarget;
              setView(file);
            }}
            aria-label={`View ${file.name}`}
          >
            <img src={url(file)} alt={file.name} />
          </button>
        ) : (
          <a className="chat-attachment-chip" key={file.id} href={url(file)} download={file.name}>
            <span className="chat-attachment-file-icon" aria-hidden="true">
              ▤
            </span>
            <span className="chat-attachment-label">
              <span>{file.name}</span>
              <small>{sizeOf(file.size)}</small>
            </span>
          </a>
        ),
      )}
      {view && (
        <div className="chat-picture-backdrop" onClick={() => setView(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Picture"
            className="chat-picture-viewer"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setView(null);
              if (event.key === 'Tab') {
                event.preventDefault();
                closeRef.current?.focus();
              }
            }}
          >
            <img src={url(view)} alt={view.name} />
            <button ref={closeRef} type="button" className="btn" onClick={() => setView(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
