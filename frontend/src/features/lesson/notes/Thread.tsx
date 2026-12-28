/** One note: its passage, what was written and answered, and room for more. */
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Quote } from '../../../components/Quote';
import ui from '../../../components/ui.module.css';
import type { Note, Passage } from '../../../lib/api';
import { Composer } from './Composer';
import { Confirm } from './Confirm';
import { Message } from './Message';
import styles from './notes.module.css';
import type { OpenNote } from './openNotes';
import type { LessonNotes } from './useLessonNotes';
import { useNoteChange } from './useNoteChange';

interface ThreadProps {
  notes: LessonNotes;
  open: OpenNote;
  /** The passage is no longer in the lesson. */
  lost: boolean;
  /** Something is typed in the note, which is about this passage. */
  onBegin: (passage: Passage | null) => void;
  onClose: () => void;
  onGoDeeper: (question: string) => void;
}

export function Thread({
  notes,
  open,
  lost,
  onBegin,
  onClose,
  onGoDeeper,
}: ThreadProps) {
  const { id, writing } = open;
  const note = notes.stored?.find((item) => item.id === id);
  const draft = notes.drafts[id];
  const newestIn = useNewest(note);
  useSeen(notes.lessonId, note);
  useCloseOnceGone(note !== undefined, draft !== undefined, onClose);

  if (!note && !draft && !writing) {
    if (notes.error) {
      return (
        <div className={styles.section}>
          <p className={ui.notice} role="alert">
            {notes.error}
          </p>
          <button type="button" className={ui.button} onClick={notes.reload}>
            Try again
          </button>
        </div>
      );
    }
    return (
      <p className={styles.empty}>
        {notes.stored ? 'This note no longer exists.' : 'Opening the note…'}
      </p>
    );
  }

  const { passage } = note ?? draft ?? writing ?? { passage: null };
  return (
    <div className={styles.section}>
      {passage ? (
        <blockquote className={styles.quote}>
          <Quote text={passage.quote} />
        </blockquote>
      ) : (
        <p className={styles.about}>On the whole lesson</p>
      )}
      {lost && (
        <p className={ui.notice}>
          These words are no longer in the lesson. The note stays by the
          paragraph they were in.
        </p>
      )}
      {note?.title && <h3 className={styles.title}>{note.title}</h3>}
      {note && note.messages.length > 0 && (
        <ol ref={newestIn} className={styles.entries}>
          {note.messages.map((message) => (
            <Message
              key={`${message.id} ${message.edited_at ?? ''}`}
              notes={notes}
              note={note}
              message={message}
              onGoDeeper={onGoDeeper}
            />
          ))}
        </ol>
      )}
      <Composer
        key={writing?.key ?? id}
        notes={notes}
        id={id}
        note={note}
        passage={passage}
        writing={writing}
        onBegin={() => onBegin(passage)}
      />
      {note ? (
        <Remove
          notes={notes}
          note={note}
          written={note.messages.length > 0 || Boolean(draft?.text.trim())}
        />
      ) : (
        draft && (
          <button
            type="button"
            className={styles.small}
            // What is on its way would be stored all the same.
            disabled={notes.attempts.get(id)?.pending}
            onClick={() => {
              notes.drop(id);
              onClose();
            }}
          >
            {draft.text.trim() ? 'Discard' : 'Remove highlight'}
          </button>
        )
      )}
    </div>
  );
}

interface RemoveProps {
  notes: LessonNotes;
  note: Note;
  /** There is more to it than its mark, so the owner is asked first. */
  written: boolean;
}

function Remove({ notes, note, written }: RemoveProps) {
  const change = useNoteChange(notes.lessonId);
  const [asking, setAsking] = useState(false);
  const remove = () => change.mutate({ kind: 'delete', note: note.id });
  return (
    <div>
      {asking ? (
        <Confirm
          question="Delete this note and everything in it?"
          confirm="Delete it all"
          pending={change.isPending}
          onConfirm={remove}
          onCancel={() => setAsking(false)}
        />
      ) : (
        <button
          type="button"
          className={styles.small}
          disabled={change.isPending}
          onClick={() => (written ? setAsking(true) : remove())}
        >
          {written ? 'Delete note' : 'Remove highlight'}
        </button>
      )}
      {change.error && (
        <p className={ui.error} role="alert">
          {change.error.message}
        </p>
      )}
    </div>
  );
}

/**
 * Brings what is new to the top of the panel: when the note is opened, the first answer
 * that was not read, and from then on each message that is added.
 */
function useNewest(note: Note | undefined): RefObject<HTMLOListElement | null> {
  const ref = useRef<HTMLOListElement>(null);
  const shown = useRef<number | null>(null);
  useEffect(() => {
    if (!note) return;
    const { messages } = note;
    let newest = -1;
    if (shown.current === null) {
      newest = messages.findIndex(({ question }) => question?.unread);
    } else if (messages.length > shown.current) {
      newest = messages.length - 1;
    }
    shown.current = messages.length;
    ref.current?.children.item(newest)?.scrollIntoView({ block: 'start' });
  }, [note]);
  return ref;
}

/** A note that is deleted while it is open closes, unless there is still text in its box. */
function useCloseOnceGone(
  stored: boolean,
  typed: boolean,
  onClose: () => void,
): void {
  const wasStored = useRef(stored);
  useLayoutEffect(() => {
    if (wasStored.current && !stored && !typed) onClose();
    wasStored.current = stored;
  }, [stored, typed, onClose]);
}

/** What is on the screen counts as read, up to the last answer that is shown. */
function useSeen(lessonId: string, note: Note | undefined): void {
  const { mutate } = useNoteChange(lessonId);
  const visible = useSyncExternalStore(
    onVisibility,
    () => document.visibilityState === 'visible',
  );
  const id = note?.id;
  const through = note?.unread_at;
  useEffect(() => {
    if (id && through && visible) mutate({ kind: 'seen', note: id, through });
  }, [id, through, visible, mutate]);
}

function onVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}
