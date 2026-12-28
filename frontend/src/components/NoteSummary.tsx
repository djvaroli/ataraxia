/** A note in a list: its passage, what Claude called it, and what the owner wrote. */
import type { Note, Passage } from '../lib/api';
import { EXPLAIN } from '../lib/notes';
import styles from './NoteSummary.module.css';
import { Quote } from './Quote';
import ui from './ui.module.css';

interface NoteSummaryProps {
  note:
    | Note
    /** Typed or marked, and not stored yet. */
    | { passage: Passage | null; unsaved: string };
}

export function NoteSummary({ note }: NoteSummaryProps) {
  const { passage } = note;
  const stored = 'messages' in note ? note : null;
  const words =
    'messages' in note
      ? note.messages.map(({ text }) => text).filter((text) => text !== EXPLAIN)
      : [note.unsaved];
  const waiting = stored?.messages.some(
    ({ question }) =>
      question?.status === 'queued' || question?.status === 'running',
  );
  return (
    <span className={styles.summary}>
      {passage && (
        <span className={styles.quote}>
          <Quote text={passage.quote} />
        </span>
      )}
      {stored?.title && <span className={styles.title}>{stored.title}</span>}
      {words[0] && <span className={styles.words}>{words[0]}</span>}
      {(stored?.unread_at || waiting || !stored) && (
        <span className={`${ui.meta} ${styles.state}`}>
          {stored?.unread_at && <span className={styles.unread}>Unread</span>}
          {waiting && 'Claude is answering'}
          {!stored && 'Not saved yet'}
        </span>
      )}
    </span>
  );
}
