/**
 * The notes beside the lesson: a column on a wide screen, a sheet over the lower part of
 * a small one. The lesson stays there to be read and marked.
 */
import { type RefObject, useEffect, useRef } from 'react';
import { Icon } from '../../../components/Icon';
import ui from '../../../components/ui.module.css';
import type { Passage, SubjectId } from '../../../lib/api';
import type { Place } from '../../../lib/passages';
import { NoteList } from './NoteList';
import styles from './notes.module.css';
import type { OpenNotes } from './openNotes';
import { Thread } from './Thread';
import type { LessonNotes } from './useLessonNotes';

interface NotesPanelProps {
  subject: SubjectId;
  notes: LessonNotes;
  open: OpenNotes;
  places: ReadonlyMap<string, Place>;
  onOpen: (open: OpenNotes) => void;
  /** Begin a note on the lesson as a whole. */
  onWrite: () => void;
  /** Something is typed in the open note, which is about this passage. */
  onBegin: (passage: Passage | null) => void;
  onClose: () => void;
  onGoDeeper: (question: string) => void;
}

export function NotesPanel({
  subject,
  notes,
  open,
  places,
  onOpen,
  onWrite,
  onBegin,
  onClose,
  onGoDeeper,
}: NotesPanelProps) {
  const ref = useRef<HTMLElement>(null);
  useAboveKeyboard(ref);
  const note = open.view === 'note' ? open.id : null;
  const writes = open.view === 'note' && open.writing !== undefined;
  useEffect(() => {
    // A note opened to write in has its text box focused instead.
    if (!writes) ref.current?.focus({ preventScroll: true });
  }, [note, writes]);

  return (
    <aside
      ref={ref}
      className={styles.panel}
      data-subject={subject}
      aria-label="Notes"
      tabIndex={-1}
    >
      <header className={styles.head}>
        {open.view === 'note' ? (
          <button
            type="button"
            className={ui.quiet}
            onClick={() => onOpen({ view: 'list' })}
          >
            <Icon name="back" size={18} />
            All notes
          </button>
        ) : (
          <h2 className={styles.heading}>Notes</h2>
        )}
        <button
          type="button"
          className={ui.iconButton}
          aria-label="Close"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      {open.view === 'note' ? (
        <Thread
          key={open.id}
          notes={notes}
          open={open}
          lost={places.get(open.id)?.lost ?? false}
          onBegin={onBegin}
          onClose={onClose}
          onGoDeeper={onGoDeeper}
        />
      ) : (
        <NoteList
          notes={notes}
          places={places}
          onOpen={(id) => onOpen({ view: 'note', id, fromText: false })}
          onWrite={onWrite}
        />
      )}
    </aside>
  );
}

/**
 * A phone's keyboard covers what is fixed to the bottom of the page. This sets
 * `--keyboard` on the element to the height that is covered.
 */
function useAboveKeyboard(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const below = window.innerHeight - viewport.height - viewport.offsetTop;
      // Zooming in makes the viewport smaller too.
      const covered = viewport.scale > 1.01 ? 0 : Math.max(0, below);
      ref.current?.style.setProperty('--keyboard', `${covered}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [ref]);
}
