/** Query keys and the shared queries several screens read. */
import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { LessonFilters, NoteFilters, SubjectId } from '../lib/api';
import { todayPollInterval } from '../lib/jobs';
import { useServices } from './services';

export const keys = {
  me: ['me'] as const,
  today: ['today'] as const,
  progress: ['progress'] as const,
  lessons: (filters: LessonFilters = {}) => ['lessons', filters] as const,
  lessonsAll: ['lessons'] as const,
  lesson: (id: string) => ['lesson', id] as const,
  job: (id: string) => ['job', id] as const,
  /** Everything about notes, which any change to one may touch. */
  notesAll: ['notes'] as const,
  notes: (filters: NoteFilters) => ['notes', 'list', filters] as const,
  notesLists: ['notes', 'list'] as const,
  lessonNotes: (lessonId: string) => ['notes', 'lesson', lessonId] as const,
  notesStatus: ['notes', 'status'] as const,
};

export function useMe() {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.me,
    queryFn: ({ signal }) => api.getMe(signal),
    staleTime: 5 * 60_000,
  });
}

/** The owner's time zone, or undefined, which means the browser's, while it loads. */
export function useTimeZone(): string | undefined {
  return useMe().data?.preferences.time_zone;
}

/** Today, refreshed every few seconds while something is being prepared and the tab is visible. */
export function useToday() {
  const { api, pollMs, now } = useServices();
  return useQuery({
    queryKey: keys.today,
    queryFn: ({ signal }) => api.getToday(signal),
    refetchInterval: (query) =>
      todayPollInterval(query.state.data, now(), pollMs),
    refetchIntervalInBackground: false,
  });
}

/** Which answers have arrived and which are on their way, checked while any are. */
export function useNotesStatus() {
  const { api, pollMs } = useServices();
  return useQuery({
    queryKey: keys.notesStatus,
    queryFn: ({ signal }) => api.getNotesStatus(signal),
    staleTime: 0,
    refetchInterval: ({ state }) => (state.data?.waiting ? pollMs : false),
    refetchIntervalInBackground: false,
  });
}

export function useProgress() {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.progress,
    queryFn: ({ signal }) => api.getProgress(signal),
  });
}

const SHORT_LABELS: Record<SubjectId, string> = {
  art: 'Art',
  history: 'History',
  film: 'Film',
  words: 'Words',
  geography: 'Geography',
  science: 'Science',
  math: 'Mathematics',
  computing: 'Computer science',
  philosophy: 'Philosophy',
  literature: 'Literature',
  music: 'Music',
};

/** The subject with this ID; null when there is none, as for a changed address. */
export function subjectWith(id: string | null): SubjectId | null {
  const known = Object.keys(SHORT_LABELS) as SubjectId[];
  return known.find((subject) => subject === id) ?? null;
}

/** Subject labels from the catalog, with a built-in fallback while it loads. */
export function useSubjectLabel(): (id: SubjectId) => string {
  const me = useMe();
  const catalog = me.data?.catalog;
  return useCallback(
    (id: SubjectId) =>
      catalog?.find((subject) => subject.id === id)?.label ?? SHORT_LABELS[id],
    [catalog],
  );
}
