import { useState } from 'react';
import { IconButton } from './Button';

/** Copy the complete owner-facing error text without changing its display. */
export function ErrorCopyButton({ text }: { text: string }) {
  const [result, setResult] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };

  return (
    <span className="error-copy">
      <IconButton
        icon="copy"
        aria-label="Copy error"
        className="error-copy-button"
        onClick={() => void copy()}
      />
      <span className="error-copy-status" role="status">
        {result === 'copied' ? 'Copied' : result === 'failed' ? 'Couldn’t copy' : ''}
      </span>
    </span>
  );
}
