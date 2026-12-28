/** Every note, to find one again: a row opens the lesson at the note's passage. */
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { keys, subjectWith, useMe, useNotesStatus } from '../../app/queries';
import { useApi } from '../../app/services';
import {
  FilterChips,
  ListControls,
  SearchField,
} from '../../components/ListControls';
import { NoteRow } from '../../components/NoteRow';
import { PagedList } from '../../components/PagedList';
import { PageHeader } from '../../components/PageHeader';
import { SubjectLabel } from '../../components/SubjectLabel';
import ui from '../../components/ui.module.css';
import type { NoteFilters } from '../../lib/api';
import { runs } from '../../lib/runs';
import styles from './notes.module.css';
import { SHOWN, useNoteFilters } from './useNoteFilters';

const PAGE_SIZE = 20;

export function NotesPage() {
  const api = useApi();
  const me = useMe();
  const { shown, setShown, subject, setSubject, search, setSearch, q } =
    useNoteFilters();
  useNewAnswers();

  const filters: NoteFilters = {
    ...(shown === 'unread' ? { unread: true } : {}),
    ...(shown !== 'all' && shown !== 'unread' ? { kind: shown } : {}),
    ...(subject ? { subject } : {}),
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
  };
  const notes = useInfiniteQuery({
    queryKey: keys.notes(filters),
    queryFn: ({ pageParam, signal }) =>
      api.listNotes({ ...filters, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    placeholderData: keepPreviousData,
    // An answer may have arrived while another page was open.
    staleTime: 0,
  });

  return (
    <>
      <PageHeader title="Notes" />
      <ListControls>
        <div className={styles.search}>
          <SearchField
            label="Search the notes"
            placeholder="Search"
            value={search}
            onChange={setSearch}
          />
          <label>
            <span className="visually-hidden">Subject</span>
            <select
              className={ui.select}
              value={subject ?? ''}
              onChange={(event) => setSubject(subjectWith(event.target.value))}
            >
              <option value="">All subjects</option>
              {me.data?.catalog.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <FilterChips options={SHOWN} value={shown} onChange={setShown} />
      </ListControls>
      <PagedList
        query={notes}
        opening="Opening the notes…"
        empty={
          q
            ? `Nothing matches “${q}”.`
            : shown === 'all' && !subject
              ? 'No notes yet. Select any words in a lesson to mark them, write a note, or ask Claude.'
              : 'Nothing here yet.'
        }
      >
        {(items) =>
          runs(items, (note) => note.lesson_id).map((group) => (
            <section
              key={group[0].id}
              className={styles.lesson}
              data-subject={group[0].subject}
            >
              <SubjectLabel subject={group[0].subject} />
              <h2 className={styles.title}>
                <Link to={`/lessons/${group[0].lesson_id}`}>
                  {group[0].lesson_title}
                </Link>
              </h2>
              <ul className={styles.list}>
                {group.map((note) => (
                  <NoteRow key={note.id} note={note} />
                ))}
              </ul>
            </section>
          ))
        }
      </PagedList>
    </>
  );
}

/** Load the list again once an answer has arrived, or was read elsewhere. */
function useNewAnswers() {
  const client = useQueryClient();
  const status = useNotesStatus().data;
  const counts = status && `${status.unread} ${status.waiting}`;
  const last = useRef(counts);
  useEffect(() => {
    if (last.current !== undefined && last.current !== counts) {
      void client.invalidateQueries({ queryKey: keys.notesLists });
    }
    last.current = counts;
  }, [client, counts]);
}
