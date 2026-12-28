/** Marked passages of a lesson. A tap opens the note the passage belongs to. */
import {
  Fragment,
  useContext,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { lostAt, segments, type TextMark } from '../lib/marks';
import styles from './Mark.module.css';
import { NoteMarksContext } from './noteMarks';

interface MarkProps {
  /** The notes the text belongs to, the shortest passage first. */
  notes: string[];
  /** The notes whose passage ends here. */
  ends: string[];
  /** The passage is gone; this stands at the end of its paragraph. */
  lost?: boolean;
  children?: ReactNode;
}

export function Mark({ notes, ends, lost = false, children }: MarkProps) {
  const context = useContext(NoteMarksContext);
  // Attributes for the style sheet: present or left out.
  const when = (state: boolean | undefined) => state || undefined;
  const open = () => context?.open(notes[0]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open();
  }

  return (
    <mark
      className={styles.mark}
      data-notes={notes.join(' ')}
      data-ends={ends.join(' ') || undefined}
      data-lost={when(lost)}
      data-active={when(notes.some((note) => note === context?.active))}
      data-written={when(notes.some((note) => context?.written.has(note)))}
      data-draft={when(notes.every((note) => context?.drafts.has(note)))}
      data-unread={when(ends.some((note) => context?.unread.has(note)))}
      role="button"
      aria-label={lost ? 'Note on words that are gone' : undefined}
      // One stop for the keyboard, however many pieces the passage is in.
      tabIndex={ends.length > 0 ? 0 : undefined}
      onClick={() => {
        // The end of a selection that began in the passage is not a tap.
        if (document.getSelection()?.isCollapsed !== false) open();
      }}
      onKeyDown={onKeyDown}
    >
      {children}
    </mark>
  );
}

interface MarkedTextProps {
  text: string;
  /** Where the text starts in its part of the lesson. */
  start: number;
  marks: readonly TextMark[];
}

/** Plain lesson text with its marks, as `InertMarkdown` draws them in Markdown. */
export function MarkedText({ text, start, marks }: MarkedTextProps) {
  const end = start + text.length;
  return (
    <>
      {segments({ start, end }, marks).map((part) => {
        const words = text.slice(part.start - start, part.end - start);
        return part.notes.length > 0 ? (
          <Mark key={part.start} notes={part.notes} ends={part.ends}>
            {words}
          </Mark>
        ) : (
          <Fragment key={part.start}>{words}</Fragment>
        );
      })}
      {lostAt(end, marks).map((note) => (
        <Mark key={note} notes={[note]} ends={[note]} lost />
      ))}
    </>
  );
}
