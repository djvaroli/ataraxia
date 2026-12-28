/** Notes in the reader: which are drawn in the text, which is open, and making new ones. */
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useSearchParams } from 'react-router';
import type { NoteMarks } from '../../../components/noteMarks';
import type { Lesson, Passage } from '../../../lib/api';
import { choose, EMPTY_DRAFT } from '../../../lib/drafts';
import { newId } from '../../../lib/ids';
import { partMarks, type PartMarks } from '../../../lib/marks';
import { prefersStillness } from '../../../lib/media';
import { EXPLAIN, openQuestion } from '../../../lib/notes';
import { findPassages } from '../../../lib/passages';
import type { Span } from '../../../lib/readingText';
import type { OpenNotes } from './openNotes';
import type { SelectionAction } from './SelectionBar';
import { useLessonNotes } from './useLessonNotes';
import { usePageText } from './usePageText';
import { useSelected } from './useSelected';

const NO_MARKS: PartMarks = {};

export function useReaderNotes(
  lesson: Lesson,
  articleRef: RefObject<HTMLElement | null>,
) {
  const linked = useSearchParams()[0].get('note');
  const [open, setOpen] = useState<OpenNotes | null>(
    linked ? { view: 'note', id: linked, fromText: false } : null,
  );
  const opener = useRef<Element | null>(null);
  const notes = useLessonNotes(lesson.id);
  const [selected, clearSelection] = useSelected(articleRef);
  const { stored, drafts, attempts } = notes;

  // Apart, so that typing does not look for the passage of every note again.
  const page = usePageText(articleRef, lesson);
  const storedPlaces = useMemo(
    () =>
      findPassages(
        (stored ?? []).map(({ id, passage }) => [id, passage]),
        page,
      ),
    [stored, page],
  );
  const newPlaces = useMemo(() => {
    const passages = Object.entries(drafts).map(
      ([id, { passage }]) => [id, passage] as const,
    );
    // A passage is marked from the moment a note on it is begun.
    const begun = open?.view === 'note' ? open : null;
    return findPassages(
      begun ? [...passages, [begun.id, begun.writing?.passage]] : passages,
      page,
    );
  }, [drafts, open, page]);
  const places = useMemo(
    () => new Map([...newPlaces, ...storedPlaces]),
    [newPlaces, storedPlaces],
  );
  const marks = useMemo(
    () => (page ? partMarks(places, page.parts) : NO_MARKS),
    [places, page],
  );

  const show = useCallback((next: OpenNotes) => {
    opener.current ??= document.activeElement;
    setOpen(next);
  }, []);
  const close = useCallback(() => {
    setOpen(null);
    if (opener.current instanceof HTMLElement && opener.current.isConnected) {
      opener.current.focus({ preventScroll: true });
    }
    opener.current = null;
  }, []);
  const write = useCallback(
    (passage: Passage | null, ask: boolean, id = newId()) => {
      const writing = { key: newId(), passage, ask };
      show({ view: 'note', id, fromText: true, writing });
    },
    [show],
  );
  /** Something is typed in the open note, which stays open then, also when it is cleared. */
  const begin = useCallback((passage: Passage | null) => {
    setOpen((now) =>
      now?.view === 'note' && !now.writing
        ? { ...now, writing: { key: now.id, passage, ask: null } }
        : now,
    );
  }, []);
  /** Begin a note on the lesson as a whole, or go on with one. */
  function writeOnLesson() {
    const begun = notes.begun.find(([, { passage }]) => !passage);
    write(null, false, begun?.[0]);
  }

  const openId = open?.view === 'note' ? open.id : null;
  const noteMarks = useMemo<NoteMarks>(() => {
    const typed = Object.entries(drafts).filter(([, { text }]) => text.trim());
    const written = (stored ?? []).filter((note) => note.messages.length > 0);
    const unread = (stored ?? []).filter((note) => note.unread_at);
    return {
      active: openId,
      written: new Set(written.map((note) => note.id)),
      unread: new Set(unread.map((note) => note.id)),
      drafts: new Set(typed.map(([id]) => id)),
      open: (id) => {
        // What is being written in a note that is open goes on.
        if (id !== openId) show({ view: 'note', id, fromText: true });
      },
    };
  }, [stored, drafts, openId, show]);

  // Bring the passage of a note into view, once it is marked.
  const drawn = openId !== null && places.has(openId);
  const fromText = open?.view === 'note' && open.fromText;
  useEffect(() => {
    if (!drawn) return;
    const mark = Array.from(
      articleRef.current?.querySelectorAll('mark') ?? [],
    ).find((item) => item.dataset.notes?.split(' ').includes(openId));
    // From the text it is near: the page only makes room for the panel.
    if (!fromText) mark?.scrollIntoView({ block: 'center' });
    else {
      const behavior = prefersStillness() ? 'auto' : 'smooth';
      mark?.scrollIntoView({ block: 'nearest', behavior });
    }
  }, [articleRef, drawn, openId, fromText]);

  /** The note on exactly these words. */
  const noteOn = ({ start, end }: Span) =>
    [...places].find(
      ([, place]) => !place.lost && place.start === start && place.end === end,
    )?.[0];

  function act(action: SelectionAction) {
    if (!selected?.passage) return;
    clearSelection();
    const id = noteOn(selected.span) ?? newId();
    const note = stored?.find((item) => item.id === id);
    const draft = drafts[id];
    const passage = (note ?? draft)?.passage ?? selected.passage;
    if (action === 'note' || action === 'ask') {
      const ask = action === 'ask';
      if (draft) notes.keep(id, choose(draft, ask));
      write(passage, ask, id);
    } else if (action === 'highlight' && !note && !draft) {
      notes.mark(id, passage);
    } else {
      // What is typed there, or still being answered, goes first.
      const busy = draft?.text || (note && openQuestion(note));
      if (action === 'explain' && !busy) {
        const begun = draft ?? EMPTY_DRAFT;
        notes.send(id, { ...begun, passage, text: EXPLAIN, ask: true });
      }
      show({ view: 'note', id, fromText: true });
    }
  }

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    // What is over the page closes first, and a word being composed is not done.
    const above = document.querySelector('dialog[open], [role="menu"]');
    if (event.key !== 'Escape' || event.isComposing || above) return;
    if (selected) clearSelection();
    else if (open) close();
  });
  useEffect(() => {
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, []);

  /** Highlights that could not be stored. */
  const unsaved = stored
    ? Object.entries(drafts).flatMap(([id, { passage, highlight, text }]) =>
        highlight && passage && !text.trim() && !attempts.get(id)?.pending
          ? [{ id, passage, error: attempts.get(id)?.error ?? null }]
          : [],
      )
    : [];

  return {
    notes,
    marks,
    places,
    noteMarks,
    open,
    show,
    writeOnLesson,
    begin,
    close,
    selected,
    act,
    unsaved,
  };
}
