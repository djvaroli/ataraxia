/** The notes on a lesson, in the order of its text. */
import { NoteSummary } from '../../../components/NoteSummary';
import ui from '../../../components/ui.module.css';
import type { Place } from '../../../lib/passages';
import styles from './notes.module.css';
import type { LessonNotes } from './useLessonNotes';

interface NoteListProps {
  notes: LessonNotes;
  places: ReadonlyMap<string, Place>;
  onOpen: (note: string) => void;
  onWrite: () => void;
}

export function NoteList({ notes, places, onOpen, onWrite }: NoteListProps) {
  const { stored = [], begun } = notes;
  const unsaved = begun.map(([id, { passage, text }]) => ({
    id,
    passage,
    unsaved: text,
  }));
  // Notes on the whole lesson come first.
  const at = (id: string) => places.get(id)?.start ?? -1;
  const all = [...stored, ...unsaved].sort((a, b) => at(a.id) - at(b.id));

  return (
    <div className={styles.section}>
      {all.length > 0 ? (
        <ul className={styles.list}>
          {all.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                className={styles.row}
                onClick={() => onOpen(note.id)}
              >
                <NoteSummary note={note} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>
          {notes.stored
            ? 'Select any words in the lesson to mark them, write a note, or ask Claude.'
            : (notes.error ?? 'Opening the notes…')}
        </p>
      )}
      <button type="button" className={ui.button} onClick={onWrite}>
        Note on the whole lesson
      </button>
    </div>
  );
}
