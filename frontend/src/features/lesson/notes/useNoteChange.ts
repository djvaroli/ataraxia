/** Changes to a lesson's notes, sent one at a time in the order they were made. */
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { keys } from '../../../app/queries';
import { useServices } from '../../../app/services';
import type { ApiClient, Note, NoteUpdate } from '../../../lib/api';
import { isStored } from '../../../lib/drafts';

export type NoteChange = { note: string } & (
  | { kind: 'put'; update: NoteUpdate }
  | { kind: 'edit'; message: string; text: string }
  | { kind: 'ask-again'; message: string }
  | { kind: 'seen'; through: string }
  | { kind: 'delete-message'; message: string }
  | { kind: 'delete' }
);

/** Send a change; what is left of the note is null once it is gone. */
function send(
  api: ApiClient,
  lessonId: string,
  change: NoteChange,
): Promise<Note | null> {
  switch (change.kind) {
    case 'put':
      return api.putNote(lessonId, change.note, change.update);
    case 'edit':
      return api.putMessage(change.note, change.message, {
        text: change.text,
        ask: false,
      });
    case 'ask-again':
      return api.retryQuestion(change.note, change.message);
    case 'seen':
      return api.markNoteSeen(change.note, change.through);
    case 'delete-message':
      return api.deleteMessage(change.note, change.message);
    case 'delete':
      return api.deleteNote(change.note);
  }
}

const changesTo = (lessonId: string) => ['note-changes', lessonId] as const;

export function useNoteChange(lessonId: string) {
  const { api, drafts } = useServices();
  const client = useQueryClient();
  const key = keys.lessonNotes(lessonId);
  return useMutation({
    mutationKey: changesTo(lessonId),
    scope: { id: `notes-${lessonId}` },
    mutationFn: (change: NoteChange) => send(api, lessonId, change),
    onMutate: async (change) => {
      const deleted = deletedBy(change, client.getQueryData<Note[]>(key));
      const typed = drafts.of(lessonId)[change.note];
      // Notes read before the change must not replace what it leaves.
      await client.cancelQueries({ queryKey: key });
      return { deleted, typed };
    },
    onSuccess: (left, change, { deleted, typed }) => {
      // The reader may show something else by now.
      drafts.settle(
        lessonId,
        (id, draft) =>
          deleted.includes(id) ||
          // What the owner typed after deleting the note begins it again.
          (change.kind === 'delete' && draft === typed) ||
          isStored(id, draft, left ? [left] : []),
      );
      client.setQueryData<Note[]>(
        key,
        (notes) => notes && withNote(notes, change.note, left),
      );
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: keys.notesAll });
      // It shows a note too.
      void client.invalidateQueries({ queryKey: keys.today });
    },
  });
}

/** The IDs of the messages that a change deletes. */
function deletedBy(change: NoteChange, notes: readonly Note[] = []): string[] {
  if (change.kind === 'delete-message') return [change.message];
  if (change.kind !== 'delete') return [];
  const note = notes.find(({ id }) => id === change.note);
  return note?.messages.map(({ id }) => id) ?? [];
}

function withNote(notes: Note[], id: string, left: Note | null): Note[] {
  if (!left) return notes.filter((note) => note.id !== id);
  return notes.some((note) => note.id === id)
    ? notes.map((note) => (note.id === id ? left : note))
    : [...notes, left];
}

/** How an attempt to store something went. */
export interface Attempt {
  pending: boolean;
  /** It carries a message, and not only the mark. */
  message: boolean;
  error: string | null;
}

/** The last attempt to store each draft, by its key, wherever in the reader it was made. */
export function useAttempts(lessonId: string): ReadonlyMap<string, Attempt> {
  const changes = useMutationState({
    filters: { mutationKey: changesTo(lessonId) },
    select: ({ state }) => ({
      change: state.variables as NoteChange | undefined,
      pending: state.status === 'pending',
      error: state.error?.message ?? null,
    }),
  });
  return useMemo(
    () =>
      new Map(
        changes.flatMap(({ change, ...attempt }) => {
          if (change?.kind === 'edit') {
            return [[change.message, { ...attempt, message: true }]];
          }
          if (change?.kind !== 'put') return [];
          const message = Boolean(change.update.message);
          return [[change.note, { ...attempt, message }]];
        }),
      ),
    [changes],
  );
}
