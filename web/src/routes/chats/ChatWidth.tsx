import { useState } from 'react';
import { SegmentedControl } from '../../components/kit';
import { readString, STORAGE_KEYS, writeString } from '../../lib/persistence';

export type ChatWidthChoice = 'narrow' | 'full';

export function useChatWidth(): [ChatWidthChoice, (choice: ChatWidthChoice) => void] {
  const [width, setWidth] = useState<ChatWidthChoice>(() =>
    readString(STORAGE_KEYS.chatWidth) === 'full' ? 'full' : 'narrow',
  );
  const choose = (choice: ChatWidthChoice) => {
    writeString(STORAGE_KEYS.chatWidth, choice);
    setWidth(choice);
  };
  return [width, choose];
}

export function ChatWidth({
  value,
  onChange,
}: {
  value: ChatWidthChoice;
  onChange: (choice: ChatWidthChoice) => void;
}) {
  return (
    <SegmentedControl
      label="Chat width"
      options={[
        { key: 'narrow', label: 'Narrow' },
        { key: 'full', label: 'Full width' },
      ]}
      value={value}
      onChange={onChange}
    />
  );
}
