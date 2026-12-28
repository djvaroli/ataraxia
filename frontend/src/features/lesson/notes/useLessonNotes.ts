/** A lesson's notes: what the server has, and what the owner made that it has not yet. */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { keys } from '../../../app/queries';
import { useServices } from '../../../app/services';
import type { Note, Passage } from '../../../lib/api';
import {
  EMPTY_DRAFT,
  isEmpty,
  isStored,
  prepare,
  type Draft,
  type Drafts,
} from '../../../lib/drafts';
import { newId } from '../../../lib/ids';
import { notesPollInterval } from '../../../lib/notes';
import { useAttempts, useNoteChange, type Attempt } from './useNoteChange';

export interface LessonNotes {
  lessonId: string;
  /** Oldest first; undefined until they are loaded. */
  stored: readonly Note[] | undefined;
  /** Why they could not be loaded. */
  error: string | null;
  reload: () => void;
  /** What is not stored, by the ID of its note, or of the message it changes. */
  drafts: Drafts;
  /** The drafts of notes that are not stored at all; none until the stored are loaded. */
  begun: readonly (readonly [id: string, draft: Draft])[];
  /** Keep a draft for as long as there is something in it. */
  keep: (key: string, draft: Draft) => void;
  drop: (key: string) => void;
  /** Store a note that only marks a passage. */
  mark: (note: string, passage: Passage) => void;
  /** Store the message in a draft with its note. The draft stays until that is done. */
  send: (note: string, draft: Draft) => void;
  /** How storing each draft went the last time, by the key of the draft. */
  attempts: ReadonlyMap<string, Attempt>;
}

export function useLessonNotes(lessonId: string): LessonNotes {
  const { api, drafts: store, now, pollMs } = useServices();
  const { data, error, refetch } = useQuery({
    queryKey: keys.lessonNotes(lessonId),
    queryFn: ({ signal }) => api.getLessonNotes(lessonId, signal),
    refetchInterval: ({ state }) =>
      notesPollInterval(state.data, now(), pollMs),
    refetchIntervalInBackground: false,
  });
  const { mutate } = useNoteChange(lessonId);
  const attempts = useAttempts(lessonId);

  const kept = useSyncExternalStore(store.subscribe, () => store.of(lessonId));
  const drafts = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(kept).filter(
          ([key, draft]) => !isStored(key, draft, data ?? []),
        ),
      ),
    [kept, data],
  );
  // Whichever response shows that a draft arrived, also one read after a failure. Each is
  // judged as it is now, for there may be more in it than when it was displayed.
  useEffect(() => {
    if (!data) return;
    store.settle(lessonId, (key, draft) => isStored(key, draft, data));
  }, [kept, data, store, lessonId]);

  const begun = useMemo(() => {
    if (!data) return [];
    const known = new Set(
      data.flatMap(({ id, messages }) => [id, ...messages.map((m) => m.id)]),
    );
    return Object.entries(drafts).filter(([id]) => !known.has(id));
  }, [data, drafts]);

  const keep = useCallback(
    (key: string, draft: Draft) => {
      if (isEmpty(draft)) store.drop(lessonId, key);
      else store.save(lessonId, key, draft);
    },
    [store, lessonId],
  );
  const drop = useCallback(
    (key: string) => store.drop(lessonId, key),
    [store, lessonId],
  );
  const mark = useCallback(
    (note: string, passage: Passage) => {
      keep(note, { ...EMPTY_DRAFT, passage, highlight: true });
      mutate({ kind: 'put', note, update: { passage } });
    },
    [keep, mutate],
  );
  const send = useCallback(
    (note: string, draft: Draft) => {
      const sending = prepare(draft, newId);
      keep(note, sending);
      const update = { passage: sending.passage, message: sending.sent };
      mutate({ kind: 'put', note, update });
    },
    [keep, mutate],
  );
  const reload = useCallback(() => void refetch(), [refetch]);

  return {
    lessonId,
    stored: data,
    error: data ? null : (error?.message ?? null),
    reload,
    drafts,
    begun,
    keep,
    drop,
    mark,
    send,
    attempts,
  };
}
