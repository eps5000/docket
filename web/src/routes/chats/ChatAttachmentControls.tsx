import { useEffect, useState } from 'react';
import {
  AttachmentPrimitive,
  ComposerPrimitive,
  useAui,
  type Attachment,
} from '@assistant-ui/react';
import { Icon } from '../../components/kit/icons';

function AttachmentPreview({
  attachment,
  sizeOf,
}: {
  attachment: Attachment;
  sizeOf: (id: string) => number | undefined;
}) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (attachment.type !== 'image' || !attachment.file) return;
    const reader = new FileReader();
    reader.onload = () => setUrl(typeof reader.result === 'string' ? reader.result : undefined);
    reader.readAsDataURL(attachment.file);
    return () => reader.abort();
  }, [attachment.file, attachment.type]);
  const bytes = attachment.file?.size ?? sizeOf(attachment.id);
  const size =
    bytes === undefined
      ? ''
      : bytes < 1024
        ? `${bytes} bytes`
        : bytes < 1048576
          ? `${Math.round(bytes / 1024)} KB`
          : `${(bytes / 1048576).toFixed(1)} MB`;
  return (
    <>
      {url ? (
        <img className="chat-attachment-preview" src={url} alt="" />
      ) : (
        <span className="chat-attachment-file-icon" aria-hidden="true">
          ▤
        </span>
      )}
      <span className="chat-attachment-label">
        <AttachmentPrimitive.Name />
        {size && <small>{size}</small>}
      </span>
    </>
  );
}

export function ChatAttachmentControls({
  errors,
  dismiss,
  sizeOf,
}: {
  errors: string[];
  dismiss: (index: number) => void;
  sizeOf: (id: string) => number | undefined;
}) {
  return (
    <>
      {errors.length > 0 && (
        <div role="alert">
          <ul className="chat-attachment-errors">
            {errors.map((error, index) => (
              <li key={`${index}:${error}`}>
                <span>{error}</span>
                <button
                  type="button"
                  aria-label={`Dismiss ${error}`}
                  onClick={() => dismiss(index)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="chat-attachment-list">
        <ComposerPrimitive.Attachments>
          {({ attachment }) => (
            <AttachmentPrimitive.Root className="chat-attachment-chip" key={attachment.id}>
              <AttachmentPreview attachment={attachment} sizeOf={sizeOf} />
              <AttachmentPrimitive.Remove aria-label={`Remove ${attachment.name}`}>
                ×
              </AttachmentPrimitive.Remove>
            </AttachmentPrimitive.Root>
          )}
        </ComposerPrimitive.Attachments>
      </div>
    </>
  );
}

export function ChatAttachmentAction({ count, agent }: { count: number; agent: string }) {
  return (
    <div className="chat-attachment-action">
      <ComposerPrimitive.AddAttachment type="button" className="btn" aria-label="Attach">
        <Icon name="clip" small />
        Attach
      </ComposerPrimitive.AddAttachment>
      {count > 0 && (
        <span>
          {count === 1 ? 'This file goes' : 'These files go'} to {agent || 'the selected agent'}{' '}
          and, if a usage limit switches agents, to the next agent.
        </span>
      )}
    </div>
  );
}

export function useAttachmentDrop() {
  const aui = useAui();
  return {
    onDragOver: (event: React.DragEvent) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    },
    onDrop: (event: React.DragEvent) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      for (const file of Array.from(event.dataTransfer.files))
        void aui.composer.addAttachment(file).catch(() => undefined);
    },
  };
}
