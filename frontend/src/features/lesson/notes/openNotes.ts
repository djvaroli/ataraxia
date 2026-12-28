/** What the notes panel shows. */
import type { Passage } from '../../../lib/api';

export type OpenNotes = { view: 'list' } | OpenNote;

export interface OpenNote {
  view: 'note';
  id: string;
  /** Whether it was reached from its passage, which is then on the screen. */
  fromText: boolean;
  writing?: Writing;
}

/** The owner writes something, in a new note or an open one, which stays open for it. */
export interface Writing {
  /** Different each time it is chosen; the note's ID when typing simply began. */
  key: string;
  passage: Passage | null;
  /** Whether it was chosen to ask Claude; null when it was not chosen at all. */
  ask: boolean | null;
}
