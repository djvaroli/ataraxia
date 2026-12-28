/** What the Notes page shows. The address keeps it, so it is still there after Back. */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { subjectWith } from '../../app/queries';
import { useSearchText } from '../../components/useSearchText';
import type { NoteKind } from '../../lib/api';

export type Shown = 'all' | NoteKind | 'unread';

export const SHOWN: { value: Shown; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'highlight', label: 'Highlights' },
  { value: 'note', label: 'Notes' },
  { value: 'question', label: 'Questions' },
  { value: 'unread', label: 'Unread' },
];

export function useNoteFilters() {
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState<Shown>(
    () =>
      SHOWN.find(({ value }) => value === params.get('show'))?.value ?? 'all',
  );
  const [subject, setSubject] = useState(() =>
    subjectWith(params.get('subject')),
  );
  const [search, setSearch] = useState(() => params.get('q') ?? '');
  const q = useSearchText(search);

  const address = new URLSearchParams({
    ...(shown === 'all' ? {} : { show: shown }),
    ...(subject ? { subject } : {}),
    ...(q ? { q } : {}),
  }).toString();
  useEffect(() => {
    if (params.toString() !== address) setParams(address, { replace: true });
  }, [address, params, setParams]);

  return { shown, setShown, subject, setSubject, search, setSearch, q };
}
