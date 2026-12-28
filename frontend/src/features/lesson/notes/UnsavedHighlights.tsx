/** Says that highlights are not stored yet, and tries again. */
import ui from '../../../components/ui.module.css';
import type { Passage } from '../../../lib/api';
import styles from './notes.module.css';

interface UnsavedHighlightsProps {
  unsaved: { id: string; passage: Passage; error: string | null }[];
  onRetry: (note: string, passage: Passage) => void;
}

export function UnsavedHighlights({
  unsaved,
  onRetry,
}: UnsavedHighlightsProps) {
  if (unsaved.length === 0) return null;
  const reason = unsaved.find(({ error }) => error)?.error;
  return (
    <div className={styles.unsaved} role="alert">
      <p className={styles.unsavedText}>
        {unsaved.length === 1
          ? 'A highlight isn’t saved yet. '
          : `${unsaved.length} highlights aren’t saved yet. `}
        {reason}
      </p>
      <button
        type="button"
        className={ui.button}
        onClick={() =>
          unsaved.forEach(({ id, passage }) => onRetry(id, passage))
        }
      >
        Try again
      </button>
    </div>
  );
}
