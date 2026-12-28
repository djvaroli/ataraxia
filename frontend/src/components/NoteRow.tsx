/** A note in a list outside its lesson. It opens the lesson at the note's passage. */
import { Link } from 'react-router';
import { useTimeZone } from '../app/queries';
import type { ListedNote } from '../lib/api';
import { formatDate } from '../lib/format';
import styles from './NoteRow.module.css';
import { NoteSummary } from './NoteSummary';
import { SubjectLabel } from './SubjectLabel';

interface NoteRowProps {
  note: ListedNote;
  /** Name the lesson, where nothing around the row does. */
  showLesson?: boolean;
}

export function NoteRow({ note, showLesson = false }: NoteRowProps) {
  const timeZone = useTimeZone();
  return (
    <li className={styles.row} data-subject={note.subject}>
      <Link
        to={`/lessons/${note.lesson_id}?note=${note.id}`}
        className={styles.link}
      >
        {showLesson && (
          <span className={styles.lesson}>
            <SubjectLabel subject={note.subject} />
            <span>{note.lesson_title}</span>
          </span>
        )}
        <NoteSummary note={note} date={formatDate(note.updated_at, timeZone)} />
      </Link>
    </li>
  );
}
