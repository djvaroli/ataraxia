/** What marked passages need to know about their notes; the reader provides it. */
import { createContext } from 'react';

export interface NoteMarks {
  /** The note that is open beside the text. */
  active: string | null;
  /** Notes with something written in them; the others only mark a passage. */
  written: ReadonlySet<string>;
  /** Notes with an answer or a failure that has not been read. */
  unread: ReadonlySet<string>;
  /** Notes that are not stored yet. */
  drafts: ReadonlySet<string>;
  open: (note: string) => void;
}

export const NoteMarksContext = createContext<NoteMarks | null>(null);
