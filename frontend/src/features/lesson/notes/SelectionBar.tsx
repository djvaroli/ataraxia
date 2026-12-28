/** What can be done with the selected words. */
import { useEffect, useEffectEvent } from 'react';
import ui from '../../../components/ui.module.css';
import styles from './notes.module.css';
import type { Selected } from './useSelected';

/** Each also has its first letter as a key while words are selected. */
const ACTIONS = [
  { action: 'highlight', label: 'Highlight' },
  { action: 'note', label: 'Note' },
  { action: 'ask', label: 'Ask' },
  { action: 'explain', label: 'Explain' },
] as const;

export type SelectionAction = (typeof ACTIONS)[number]['action'];

interface SelectionBarProps {
  selected: Selected;
  onAction: (action: SelectionAction) => void;
}

export function SelectionBar({ selected, onAction }: SelectionBarProps) {
  const tooLong = selected.passage === null;
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (tooLong || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    const chosen = ACTIONS.find(({ action }) => action[0] === key);
    if (!chosen) return;
    event.preventDefault();
    onAction(chosen.action);
  });
  useEffect(() => {
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div
      className={styles.bar}
      style={{ '--x': `${selected.x}px`, '--y': `${selected.y}px` }}
      role="toolbar"
      aria-label="Selected text"
      // Keep the words selected while a button is pressed.
      onMouseDown={(event) => event.preventDefault()}
    >
      {tooLong ? (
        <p className={`${ui.meta} ${styles.barText}`} role="status">
          This is too long for one note. Select less of it.
        </p>
      ) : (
        ACTIONS.map(({ action, label }) => (
          <button
            key={action}
            type="button"
            className={styles.barButton}
            aria-keyshortcuts={action[0]}
            onClick={() => onAction(action)}
          >
            {label}
          </button>
        ))
      )}
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('input, textarea, select') !== null
  );
}
