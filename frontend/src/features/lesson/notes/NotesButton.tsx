/** Opens the lesson's notes, and says how many there are and whether one is unread. */
import { Icon } from '../../../components/Icon';
import ui from '../../../components/ui.module.css';
import styles from './notes.module.css';
import type { LessonNotes } from './useLessonNotes';

interface NotesButtonProps {
  notes: LessonNotes;
  expanded: boolean;
  onClick: () => void;
}

export function NotesButton({ notes, expanded, onClick }: NotesButtonProps) {
  const { stored = [], begun } = notes;
  const count = stored.length + begun.length;
  const unread = stored.filter((note) => note.unread_at).length;
  let label = 'Notes';
  if (count > 0) label += `: ${count}`;
  if (unread > 0) label += `, ${unread} unread`;
  return (
    <button
      type="button"
      className={`${ui.iconButton} ${styles.notesButton}`}
      aria-label={label}
      aria-expanded={expanded}
      data-unread={unread > 0 || undefined}
      onClick={onClick}
    >
      <Icon name="note" />
      {count > 0 && (
        <span className={styles.count} aria-hidden="true">
          {count}
        </span>
      )}
    </button>
  );
}
